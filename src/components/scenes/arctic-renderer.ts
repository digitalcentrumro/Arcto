// Arctic Day: layered mountain ridges in cold morning light.
// Each ridge layer is shaded ONCE per size into its own texture (lit and shaded faces, arêtes, couloirs, snow,
// forest on the near slopes, atmospheric perspective). Every frame only composites the layers (with scroll
// parallax), drifting fog bands from a small tileable noise texture, and a few slow snowflakes.

import { bindTexture, createProgram, createQuad, createTarget, createTexture, type GL, type Program, type Target } from './gl';
import { fogNoise, packRows, ridgeline, type RidgeSpec } from './ridges';
import type { FrameInfo, RendererFactory, SceneRenderer } from './scene-runner';

const RIDGE_SAMPLES = 2048;
/** Ridgelines cover u ∈ [-SPAN, SPAN] screen heights: wide enough for 4:1 screens. */
const SPAN = 2.0;
/** Layer textures cover the bottom BAND of the canvas; ridges stay below it. */
const BAND = 0.66;
const FOG_SIZE = 256;

interface Layer {
  ridge: RidgeSpec;
  /** Ridge height range in screen heights from the bottom: base + amplitude × ridgeline. */
  base: number;
  amp: number;
  /** Atmospheric perspective 0 (none) .. 1 (all haze). */
  haze: number;
  /** Surface detail 0..1 (far layers are smooth silhouettes). */
  detail: number;
  /** Snow line (screen heights from bottom). */
  snow: number;
  /** Tree line (screen heights from bottom); below it the near slopes are forested. */
  trees: number;
  /** Valley mist down the slopes and at the foot, 0..1. */
  mist: number;
  /** Rock relief frequency per screen height (far layers: smaller features). */
  relief: number;
  /** Scroll parallax: px the layer sinks per px scrolled. */
  parallax: number;
  /** Fog band in front of this layer: centre (screen heights) and strength. */
  fogAt: number;
  fog: number;
}

const LAYERS: Layer[] = [
  { ridge: { seed: 911, frequency: 1.0, roughness: 0.45, massifs: [[0.62, 0.55, 0.28], [-0.15, 0.22, 0.2], [1.3, 0.35, 0.25]] },
    base: 0.30, relief: 30, mist: 1.0, amp: 0.27, haze: 0.36, detail: 0.9, snow: 0.22, trees: -1, parallax: 0.40, fogAt: 0.31, fog: 0.35 },
  { ridge: { seed: 4242, frequency: 1.25, roughness: 0.5, massifs: [[-0.7, 0.35, 0.22], [0.95, 0.3, 0.2]] },
    base: 0.24, relief: 24, mist: 1.0, amp: 0.20, haze: 0.26, detail: 0.8, snow: 0.45, trees: -1, parallax: 0.31, fogAt: 0.245, fog: 0.32 },
  { ridge: { seed: 77, frequency: 1.15, roughness: 0.5, massifs: [[0.25, 0.3, 0.25], [-1.1, 0.25, 0.25]] },
    base: 0.16, relief: 19, mist: 0.9, amp: 0.17, haze: 0.16, detail: 1.0, snow: 0.66, trees: 0.3, parallax: 0.22, fogAt: 0.165, fog: 0.28 },
  { ridge: { seed: 1337, frequency: 0.95, roughness: 0.45, massifs: [[1.0, 0.3, 0.3], [-0.5, 0.2, 0.3]] },
    base: 0.08, relief: 15, mist: 0.65, amp: 0.13, haze: 0.08, detail: 1.0, snow: 0.97, trees: 0.5, parallax: 0.13, fogAt: 0.085, fog: 0.22 },
  { ridge: { seed: 5150, frequency: 0.8, roughness: 0.4, massifs: [[-0.9, 0.3, 0.3], [0.65, 0.2, 0.25]] },
    base: -0.02, relief: 12, mist: 0.3, amp: 0.11, haze: 0.0, detail: 1.0, snow: 1.1, trees: 0.7, parallax: 0.05, fogAt: 0.0, fog: 0.0 },
];

const LAYER_FS = `
uniform sampler2D uRidges;
uniform vec2 uRes;        // target size in px
uniform vec2 uCanvas;     // canvas size in px
uniform float uRow;       // ridge row (texture v)
uniform float uBase;
uniform float uAmp;
uniform float uHaze;
uniform float uDetail;
uniform float uSnow;
uniform float uTrees;
uniform float uSeed;
uniform float uBand;
uniform float uFreq;      // rock relief frequency (per screen height)
uniform float uMist;      // valley mist strength

const float N = ${RIDGE_SAMPLES.toFixed(1)};
const float SPAN = ${SPAN.toFixed(2)};

float decodeAt(float i) {
  vec4 c = texture2D(uRidges, vec2((clamp(i, 0.0, N - 1.0) + 0.5) / N, uRow));
  return (c.r * 65280.0 + c.g * 255.0) / 65535.0;
}
float ridgeAt(float u) {
  float x = (u + SPAN) / (2.0 * SPAN) * (N - 1.0);
  float i = floor(x);
  return uBase + uAmp * mix(decodeAt(i), decodeAt(i + 1.0), x - i);
}
float slopeAt(float u, float s) { return (ridgeAt(u + s) - ridgeAt(u - s)) / (2.0 * s); }
float ridged(float n) { n = 1.0 - abs(n * 2.0 - 1.0); return n * n; }
float erosion(vec2 q) {
  vec2 w = q + vec2(0.04 * (fbm3(q * vec2(14.0, 6.0)) - 0.5), 0.0);
  return 0.6 * ridged(vnoise(w * vec2(30.0, 17.0))) + 0.4 * ridged(vnoise(w * vec2(80.0, 44.0) + 3.7));
}
// crumpled rock: ridged multifractal, a different orientation per octave
float terrain(vec2 p) {
  float s = 0.0; float a = 0.5; float w = 1.0;
  for (int i = 0; i < 5; i++) {
    float n = ridged(vnoise(p));
    n *= w;
    w = clamp(n * 1.6, 0.25, 1.0);
    s += a * n;
    p = ROT * p * 1.02 + 1.7;
    a *= 0.5;
  }
  return s;
}

void main() {
  float px = uBand / uRes.y;
  float u = (vUv.x - 0.5) * uCanvas.x / uCanvas.y;
  float v = vUv.y * uBand;
  float micro = (vnoise(vec2(u * 380.0, uSeed)) - 0.5) * 0.003 * uDetail
              + (vnoise(vec2(u * 1200.0, uSeed + 2.0)) - 0.5) * 0.001 * uDetail;
  float R = ridgeAt(u) + micro;
  float alpha = 1.0 - smoothstep(R - px * 0.9, R + px * 0.9, v);
  if (alpha <= 0.0) { gl_FragColor = vec4(0.0); return; }
  float d = max(R - v, 0.0);
  vec2 q = vec2(u, v) + uSeed;

  // faces: the crest slope, smoothed more further down (faces broaden) and wandering as it descends (arêtes)
  float dw = min(d, 0.09);
  float wander = ((fbm3(q * vec2(4.0, 6.0)) - 0.5) * (dw * 1.5 + 0.004) + (vnoise(q * vec2(16.0, 22.0)) - 0.5) * dw * 0.35) * (1.0 - uHaze);
  float uw = u + wander;
  float sg = 0.004 + d * 0.28;
  float s = 0.5 * slopeAt(uw, sg) + 0.3 * slopeAt(uw, sg * 2.2) + 0.2 * slopeAt(uw, sg * 5.0);
  s = clamp(s, -2.5, 2.5);

  // rock relief: crumpled ridged terrain (bump) plus faint couloirs along the fall line
  vec2 tp = vec2(uw + s * dw * 0.35, v) * uFreq + uSeed * 4.0;
  float dt = 0.06;
  float t0 = terrain(tp);
  float tx = (terrain(tp + vec2(dt, 0.0)) - terrain(tp - vec2(dt, 0.0))) / (2.0 * dt);
  float ty = (terrain(tp + vec2(0.0, dt)) - t0) / dt;
  vec2 eq = vec2(uw + s * dw * 0.5, v) + uSeed * 1.7;
  float de = 0.002;
  float e0 = erosion(eq);
  float ex = (erosion(eq + vec2(de, 0.0)) - erosion(eq - vec2(de, 0.0))) / (2.0 * de);
  float fade = smoothstep(0.0, 0.015, d);
  float bump = uDetail * fade;
  float relief = 0.42 + 0.35 * (1.0 - smoothstep(0.0, 0.2, uHaze));   // nearer layers: more relief
  float gx = 1.5 * s + (relief * tx + 0.0035 * ex) * bump;
  float gy = relief * ty * bump;
  vec3 n = normalize(vec3(-gx, 0.42 - gy, 1.0));
  vec3 L = normalize(vec3(-0.8, 0.45, 0.4));   // low morning sun, upper left
  float diff = clamp(dot(n, L), 0.0, 1.0);
  float sky = 0.5 + 0.5 * n.y;
  float steep = abs(gx);

  // snow: above a ragged line, reaching lower in couloirs, rock ribs and steep walls left bare
  float snowLine = uBase + uAmp * uSnow;
  float line = snowLine - 0.04 * (1.0 - e0) - 0.035 * (fbm3(q * vec2(10.0, 5.0)) - 0.5);
  float high = smoothstep(snowLine, snowLine + uAmp * 0.5, v);
  // streaky, angular patches along the fall line: rock shows through where the face is steep
  float streak = fbm3(vec2(uw * 34.0, v * 20.0) + uSeed * 3.0) + 0.3 * (ridged(vnoise(vec2(uw * 110.0, v * 45.0))) - 0.5);
  float cover = (v - line) * 14.0 + 0.55 * high - 0.5 * smoothstep(1.2, 2.4, steep) + (streak - 0.5) * 0.8 * uDetail + (n.y - 0.3) * 1.2 * uDetail;
  float snow = smoothstep(-0.05, 0.12, cover);

  vec3 rockShade = vec3(0.120, 0.115, 0.105);   // Charcoal in shadow
  vec3 rockLit = vec3(0.550, 0.520, 0.470);
  vec3 rock = rockShade * (0.6 + 0.4 * sky) + (rockLit - rockShade) * diff;
  rock *= 0.85 + 0.3 * vnoise(q * vec2(320.0, 150.0));
  vec3 snowShade = vec3(0.680, 0.650, 0.600);    // Sand in shade
  vec3 snowLit = vec3(0.985, 0.972, 0.945);
  vec3 snowCol = mix(snowShade * (0.85 + 0.15 * sky), snowLit, pow(smoothstep(0.02, 0.95, diff), 0.75));
  vec3 col = mix(rock, snowCol, snow);

  // conifer forest on the lower slopes of the nearer layers
  if (uTrees > 0.0) {
    float tl = uBase + uAmp * uTrees + 0.03 * (fbm3(q * vec2(6.0, 3.0)) - 0.5);
    float forest = (1.0 - smoothstep(tl - 0.015, tl + 0.01, v)) * (1.0 - smoothstep(1.5, 2.4, steep));
    float crowns = 0.6 * vnoise(vec2(u, v) * vec2(700.0, 330.0)) + 0.4 * vnoise(vec2(u, v) * vec2(1600.0, 700.0));
    float occl = 0.7 + 0.3 * smoothstep(0.15, 0.6, t0);   // darker in gullies
    vec3 trees = mix(vec3(0.080, 0.085, 0.075), vec3(0.260, 0.260, 0.230), smoothstep(0.05, 0.95, diff)) * (0.8 + 0.4 * crowns) * occl;
    trees = mix(trees, vec3(0.86, 0.84, 0.80), 0.10 * smoothstep(0.55, 0.9, crowns) * (1.0 - diff));
    col = mix(col, trees, forest);
  }

  // atmospheric perspective: the layer's haze, thickening down its slopes and at its foot (valley mist)
  vec3 haze = mix(vec3(0.850, 0.820, 0.760), vec3(0.920, 0.900, 0.850), smoothstep(0.0, 0.6, v));
  float valley = 1.0 - smoothstep(0.0, 0.1, v - uBase - 0.05 * (fbm3(vec2(u * 3.0, v * 2.0) + uSeed) - 0.5) - 0.02 * (t0 - 0.4));
  float h = uHaze + (1.0 - uHaze) * uMist * (0.14 * smoothstep(0.03, 0.2, d) + 0.22 * valley);
  col = mix(col, haze, clamp(h, 0.0, 0.97));
  gl_FragColor = vec4(col * alpha, alpha);
}`;

const COMPOSITE_FS = `
uniform sampler2D uL0;
uniform sampler2D uL1;
uniform sampler2D uL2;
uniform sampler2D uL3;
uniform sampler2D uL4;
uniform sampler2D uFog;
uniform vec2 uRes;
uniform float uScale;
uniform float uTime;
uniform float uBand;
uniform float uIntensity;
uniform float uPlain;      // 1: no copy-column veil, no falling snow, no sun (the range alone: the footer)
uniform float uGrow[5];    // per layer, 0..1: how far the ridge has risen from the ground (the footer builds; else 1)
uniform float uDust;       // 0..1: dust over the ground while the range rises (the footer builds; else 0)
uniform float uShift[5];   // parallax: canvas px each layer sinks
uniform float uFogAt[5];
uniform float uFogK[5];

vec4 layer(sampler2D tex, float shift, float grow) {
  // grow < 1: the ridge squeezed down onto the ground, rising as grow reaches 1 (bottom anchored).
  float y = (vUv.y * uRes.y + shift) / (uBand * uRes.y) / max(grow, 0.001);
  if (y > 1.0) return vec4(0.0);
  return texture2D(tex, vec2(vUv.x, y));
}

// How much ridge covers the screen dy (uv) above this pixel: one layer's alpha, as layer() reads it.
float coverAt(sampler2D tex, float shift, float dy) {
  float y = ((vUv.y + dy) * uRes.y + shift) / (uBand * uRes.y);
  if (y > 1.0 || y < 0.0) return 0.0;
  return texture2D(tex, vec2(vUv.x, y)).a;
}
// Where a flake has landed: 0 in the open sky, rising to 1 over a short distance below a ridge line (three samples
// down from just above the pixel), so a flake fades out as it settles on the mountain instead of vanishing at the edge.
float landedFar() {
  float d = 9.0 / uRes.y;
  float c = 0.0;
  for (int s = 0; s < 3; s++) {
    float dy = float(s) * d;
    c += max(max(max(coverAt(uL0, uShift[0], dy), coverAt(uL1, uShift[1], dy)), max(coverAt(uL2, uShift[2], dy), coverAt(uL3, uShift[3], dy))), coverAt(uL4, uShift[4], dy));
  }
  return c / 3.0;
}
float landedNear() {
  float d = 12.0 / uRes.y;
  float c = 0.0;
  for (int s = 0; s < 3; s++) {
    float dy = float(s) * d;
    c += max(coverAt(uL3, uShift[3], dy), coverAt(uL4, uShift[4], dy));
  }
  return c / 3.0;
}

vec3 fogLayer(vec3 col, int k, float shift, float u) {
  float v = (vUv.y * uRes.y + shift) / uRes.y;
  float at = 0.0; float strength = 0.0;
  for (int i = 0; i < 5; i++) { if (i == k) { at = uFogAt[i]; strength = uFogK[i]; } }
  if (strength <= 0.0) return col;
  float fk = float(k);
  float t = uTime;
  float wob = texture2D(uFog, vec2(u * 0.11 + t * 0.0008 + fk * 0.37, fk * 0.29)).r - 0.5;
  float band = exp(-pow((v - at - wob * 0.06) / (0.04 + 0.025 * (wob + 0.5)), 2.0));
  float a = texture2D(uFog, vec2(u * 0.32 + t * (0.0030 + 0.0012 * fk) + fk * 0.31, v * 1.6 + fk * 0.21)).r;
  float b = texture2D(uFog, vec2(u * 0.75 - t * (0.0022 + 0.0008 * fk) + fk * 0.53, v * 3.1 - fk * 0.17)).g;
  float m = smoothstep(0.32, 0.78, a * 0.65 + b * 0.55);
  float alpha = band * m * strength * uIntensity;
  vec3 fogCol = vec3(0.953, 0.933, 0.890);   // Cream
  return mix(col, fogCol, clamp(alpha, 0.0, 0.9));
}

// css.y grows DOWN the screen: the pattern moves with time by sampling it higher up (q.y − t·speed), so each flake falls
// (owner, 9 Dec 2026: it used to rise). A light sideways sway and a slow drift with the wind.
// One flake: a white disc with a soft edge (soft from the middle out, so it reads as snow, not a hard dot).
float flake(vec2 css, float cell, float speed, float size, float density, float seed) {
  float t = uTime;
  vec2 q = css;
  q.y -= t * speed;
  q.x += sin(t * 0.35 + css.y * 0.012 + seed) * 6.0 - t * speed * 0.18;
  vec2 g = q / cell;
  vec2 id = floor(g);
  if (hash12(id + seed) > density) return 0.0;
  vec2 pos = 0.2 + 0.6 * hash22(id + seed * 1.3);
  float d = length((fract(g) - pos) * cell);
  return 1.0 - smoothstep(size * 0.25, size, d);
}

void main() {
  vec2 frag = vUv * uRes;
  vec2 css = vec2(frag.x, uRes.y - frag.y) / uScale;
  float u = (vUv.x - 0.5) * uRes.x / uRes.y;
  float sunShift = uShift[0] / uRes.y;
  float y = vUv.y + sunShift;

  // warm morning sky that melts into the Cream page: Cream at the horizon, a sandy haze toward the zenith
  vec3 zenith = vec3(0.851, 0.827, 0.776);
  vec3 mid = vec3(0.910, 0.886, 0.835);
  vec3 horizon = vec3(0.953, 0.933, 0.890);
  vec3 col = mix(horizon, mid, smoothstep(0.30, 0.70, y));
  col = mix(col, zenith, smoothstep(0.65, 1.15, y));
  // low sun behind the far range, upper left
  vec2 sun = vec2(-0.38 * uRes.x / uRes.y, 0.56);
  vec2 sd = vec2(u, y) - sun;
  float r = length(sd * vec2(0.8, 1.0));
  float sunK = 1.0 - uPlain;   // the footer has no sun (owner, 9 Dec 2026)
  col += vec3(1.0, 0.95, 0.86) * (0.10 * exp(-r * r * 4.0) + 0.16 * exp(-r * r * 40.0)) * sunK;
  col = mix(col, vec3(1.0, 0.985, 0.955), 0.55 * exp(-r * r * 900.0) * sunK);

  vec3 skyCol = col;
  vec4 l;
  l = layer(uL0, uShift[0], uGrow[0]); col = col * (1.0 - l.a) + l.rgb; col = fogLayer(col, 0, uShift[0], u);
  l = layer(uL1, uShift[1], uGrow[1]); col = col * (1.0 - l.a) + l.rgb; col = fogLayer(col, 1, uShift[1], u);
  l = layer(uL2, uShift[2], uGrow[2]); col = col * (1.0 - l.a) + l.rgb; col = fogLayer(col, 2, uShift[2], u);
  l = layer(uL3, uShift[3], uGrow[3]); col = col * (1.0 - l.a) + l.rgb; col = fogLayer(col, 3, uShift[3], u);
  l = layer(uL4, uShift[4], uGrow[4]); col = col * (1.0 - l.a) + l.rgb;
  // wide layouts (copy column on the left): a bank of valley mist veils the range behind the copy, so small
  // --text-3 labels keep AA contrast (the background there is close to the page colour, Cream #F3EEE3)
  float cssW = uRes.x / uScale;
  float mistEdge = 0.05 * (texture2D(uFog, vec2(vUv.y * 0.9 + uTime * 0.0015, 0.37)).r - 0.5);
  float column = 1.0 - smoothstep(0.44, 0.68, vUv.x + mistEdge);
  float rows = smoothstep(0.06, 0.14, vUv.y) * (1.0 - smoothstep(0.8, 0.92, vUv.y));
  float veil = smoothstep(760.0, 960.0, cssW) * 0.96 * column * rows * (1.0 - uPlain);
  col = mix(col, vec3(0.953, 0.933, 0.890), veil);
  // intensity also fades the range (Perps runs it at 0.5 behind a trading screen)
  float k = clamp(uIntensity, 0.0, 1.0);
  col = mix(skyCol, col, 0.25 + 0.75 * pow(k, 1.3));

  // light, slow snow at three depths (owner, 9 Dec 2026: a little more of it, falling, settling on the mountains). The far
  // flakes land on the first ridge they reach, the near ones fall in front of the far range and land on the near ridges.
  float far = landedFar();
  float near = landedNear();
  float f1 = flake(css, 80.0, 9.0, 2.4, 0.46, 1.0) * 0.7 * (1.0 - far);
  float f2 = flake(css, 130.0, 15.0, 3.3, 0.36, 7.0) * 0.9 * (1.0 - mix(far, near, 0.6));
  float f3 = flake(css, 210.0, 24.0, 4.3, 0.24, 13.0) * 0.8 * (1.0 - near);
  float sn = clamp((f1 + f2 + f3) * uIntensity, 0.0, 1.0) * (1.0 - uPlain);
  // Pure white snow with soft edges (owner, 9 Dec 2026: no rim or shadow around the flakes).
  col = mix(col, vec3(1.0), sn);

  // Dust over the ground while the range rises (the footer's build): a warm haze low down, and grains drifting up.
  if (uDust > 0.0) {
    float low = 1.0 - smoothstep(0.0, 0.8, vUv.y);
    float churn = 0.55 + 0.45 * texture2D(uFog, vec2(u * 0.45 + uTime * 0.03, vUv.y * 1.4 - uTime * 0.05)).r;
    col = mix(col, vec3(0.82, 0.77, 0.68), clamp(low * churn * uDust, 0.0, 0.95));
    float grains = flake(vec2(css.x, -css.y), 26.0, 30.0, 1.9, 0.6, 3.0) + flake(vec2(css.x, -css.y), 44.0, 46.0, 2.6, 0.5, 9.0)
                 + flake(vec2(css.x, -css.y), 70.0, 64.0, 3.4, 0.35, 17.0);
    col = mix(col, vec3(0.58, 0.52, 0.43), clamp(grains * low * uDust * 0.85, 0.0, 0.85));
  }

  col += (hash12(frag + fract(uTime) * 61.0) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

export interface ArcticParams {
  intensity: number;
  /** The range alone (owner, 9 Dec 2026, the footer): no veil behind a copy column, no snowflakes, no sun. */
  plain?: boolean;
  /** The range builds itself from the ground on its first frames (the footer): BUILD_SECONDS, far ridges first, out of
   *  a haze of dust. A still frame shows it built. */
  build?: boolean;
}

/** How long the footer's range takes to rise from the ground. */
export const BUILD_SECONDS = 2.6;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** Each ridge's rise at build time t (0..1, far first) and the dust left over the ground. */
export function buildState(t: number): { grow: number[]; dust: number } {
  const grow = Array.from({ length: 5 }, (_, i) => easeOut(Math.min(1, Math.max(0, (t - 0.07 * i) / 0.72))));
  const dust = t >= 1 ? 0 : 1 - Math.min(1, Math.max(0, (t - 0.55) / 0.45));
  return { grow, dust };
}

const LAYER_UNIFORMS = ['uRidges', 'uRes', 'uCanvas', 'uRow', 'uBase', 'uAmp', 'uHaze', 'uDetail', 'uSnow', 'uTrees', 'uSeed', 'uBand', 'uFreq', 'uMist'] as const;
const COMPOSITE_UNIFORMS = ['uL0', 'uL1', 'uL2', 'uL3', 'uL4', 'uFog', 'uRes', 'uScale', 'uTime', 'uBand', 'uIntensity', 'uPlain', 'uGrow[0]', 'uDust', 'uShift[0]', 'uFogAt[0]', 'uFogK[0]'] as const;
const LAYER_SAMPLERS = ['uL0', 'uL1', 'uL2', 'uL3', 'uL4'] as const;
/** Far, hazy layers are soft: bake them at half resolution. */
const HALF_RES_LAYERS = 2;

export function arcticRenderer(params: { current: ArcticParams }): RendererFactory {
  return (gl: GL): SceneRenderer => {
    const quad = createQuad(gl);
    const layerProgram: Program = createProgram(gl, LAYER_FS);
    const composite: Program = createProgram(gl, COMPOSITE_FS);
    let buildFrom: number | null = null;
    let ul: Record<(typeof LAYER_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
    let uc: Record<(typeof COMPOSITE_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;

    const ridges = createTexture(gl, gl.NEAREST, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const rows = LAYERS.map((layer) => ridgeline(layer.ridge, RIDGE_SAMPLES, SPAN));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, RIDGE_SAMPLES, LAYERS.length, 0, gl.RGBA, gl.UNSIGNED_BYTE, packRows(rows));

    const fog = createTexture(gl, gl.LINEAR, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, FOG_SIZE, FOG_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, fogNoise(FOG_SIZE, 2718));

    let targets: Target[] = [];
    let width = 1;
    let height = 1;
    let scale = 1;

    const bake = () => {
      if (!ul) return;
      targets.forEach((t) => t.dispose());
      const bandPx = Math.max(1, Math.round(height * BAND));
      targets = LAYERS.map((_, i) => (i < HALF_RES_LAYERS
        ? createTarget(gl, Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(bandPx / 2)))
        : createTarget(gl, width, bandPx)));
      gl.useProgram(layerProgram.program);
      gl.disable(gl.BLEND);
      bindTexture(gl, 0, ridges, ul.uRidges);
      gl.uniform2f(ul.uCanvas, width, height);
      gl.uniform1f(ul.uBand, BAND);
      LAYERS.forEach((layer, i) => {
        const target = targets[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, target.width, target.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(ul!.uRes, target.width, target.height);
        gl.uniform1f(ul!.uRow, (i + 0.5) / LAYERS.length);
        gl.uniform1f(ul!.uBase, layer.base);
        gl.uniform1f(ul!.uAmp, layer.amp);
        gl.uniform1f(ul!.uHaze, layer.haze);
        gl.uniform1f(ul!.uDetail, layer.detail);
        gl.uniform1f(ul!.uSnow, layer.snow);
        gl.uniform1f(ul!.uTrees, layer.trees);
        gl.uniform1f(ul!.uSeed, i * 3.17 + 0.5);
        gl.uniform1f(ul!.uFreq, layer.relief);
        gl.uniform1f(ul!.uMist, layer.mist);
        quad.draw();
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    };

    const shifts = new Float32Array(LAYERS.length);
    const fogAt = new Float32Array(LAYERS.map((l) => l.fogAt));
    const fogK = new Float32Array(LAYERS.map((l) => l.fog));
    const parallax = LAYERS.map((l) => l.parallax);

    return {
      usesScroll: true,
      prepare() {
        if (!layerProgram.settled() || !composite.settled()) return false;
        layerProgram.check();
        composite.check();
        ul = layerProgram.locate(LAYER_UNIFORMS);
        uc = composite.locate(COMPOSITE_UNIFORMS);
        return true;
      },
      resize(w, h, s) {
        width = w; height = h; scale = s;
        bake();
      },
      render(frame: FrameInfo) {
        if (!targets.length || !uc) return;
        for (let i = 0; i < parallax.length; i++) shifts[i] = frame.scroll * frame.scale * parallax[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.useProgram(composite.program);
        for (let i = 0; i < targets.length; i++) bindTexture(gl, i, targets[i].texture, uc[LAYER_SAMPLERS[i]]);
        bindTexture(gl, LAYERS.length, fog, uc.uFog);
        gl.uniform2f(uc.uRes, width, height);
        gl.uniform1f(uc.uScale, scale);
        gl.uniform1f(uc.uTime, frame.time);
        gl.uniform1f(uc.uBand, BAND);
        gl.uniform1f(uc.uIntensity, params.current.intensity);
        gl.uniform1f(uc.uPlain, params.current.plain ? 1 : 0);
        // The build: timed from the first frame drawn; a still frame (reduced motion, weak device) shows it built.
        let t = 1;
        if (params.current.build && !frame.still) {
          buildFrom ??= frame.time;
          t = Math.min(1, (frame.time - buildFrom) / BUILD_SECONDS);
        }
        const state = buildState(t);
        gl.uniform1fv(uc['uGrow[0]'], state.grow);
        gl.uniform1f(uc.uDust, state.dust);
        gl.uniform1fv(uc['uShift[0]'], shifts);
        gl.uniform1fv(uc['uFogAt[0]'], fogAt);
        gl.uniform1fv(uc['uFogK[0]'], fogK);
        quad.draw();
      },
      dispose() {
        targets.forEach((t) => t.dispose());
        gl.deleteTexture(ridges);
        gl.deleteTexture(fog);
        layerProgram.dispose();
        composite.dispose();
        quad.dispose();
      },
    };
  };
}
