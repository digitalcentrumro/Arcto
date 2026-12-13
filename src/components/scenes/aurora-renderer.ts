// Aurora Night: a calm, real-time aurora over a quiet star field and a dark ridge.
// Pass 1 renders the aurora curtains into a reduced-resolution target (they are soft; this keeps the GPU cost low).
// Pass 2 draws the night sky, stars, the upscaled aurora, a faint horizon glow and the ridge at full resolution.

import { bindTexture, createProgram, createQuad, createTarget, type GL, type Target } from './gl';
import type { FrameInfo, RendererFactory, SceneRenderer } from './scene-runner';

/** Aurora target size relative to the canvas. */
const AURORA_SCALE = 0.5;

const AURORA_FS = `
uniform vec2 uRes;
uniform float uTime;
uniform float uPulse;
uniform float uPulseAge;

vec3 tint(float h) {
  vec3 green = vec3(0.369, 0.878, 0.659);   // #5ee0a8 (--aurora-1)
  vec3 cyan = vec3(0.227, 0.659, 0.878);    // #3aa8e0 (--aurora-2)
  vec3 blue = vec3(0.184, 0.420, 1.0);      // #2f6bff (--aurora-3, Electric Blue)
  vec3 c = mix(green, cyan, smoothstep(0.12, 0.55, h));
  return mix(c, blue, smoothstep(0.5, 1.0, h));
}

// One curtain. p.x is in screen heights from the centre, p.y runs 0 (bottom) to 1 (top).
// dir: +1 when the curtain recedes to the left (thinner, finer, dimmer there), -1 when it recedes to the right.
vec3 curtain(vec2 p, float t, float seed, float base, float slope, float bow, float height, float gain, float foldAmp, float dir) {
  float x = p.x;
  float near = smoothstep(-1.2, 0.9, x * dir);
  float sc = mix(2.2, 1.0, near);
  float xs = x * sc;
  // the lower edge folds slowly: a domain-warped S-bend plus soft fbm folds and small kinks
  float w = fbm3(vec2(xs * 0.7 + seed, t * 0.007 + seed * 1.7));
  float fold = 0.62 * vnoise(vec2(xs * 0.95 + w * 2.4 + seed * 3.1, t * 0.011 + seed))
             + 0.38 * vnoise(vec2(xs * 2.1 + w * 1.6 - seed, t * 0.016 - seed));
  float bend = sin(xs * 1.9 + w * 4.5 + t * 0.012 + seed * 2.0);
  float kink = vnoise(vec2(xs * 6.0 + w * 3.0 - t * 0.02, seed * 2.3));
  float edge = base + slope * x - bow * x * x
    + ((fold - 0.5) * 2.0 * foldAmp + bend * foldAmp * 0.55 + (kink - 0.5) * 0.014) * mix(0.5, 1.0, near);
  float h = p.y - edge;
  // rays: fine vertical striations, bent with the fold, drifting slowly along the curtain
  float xr = xs + (fold - 0.5) * 1.3 + bend * 0.12 + w * 0.4;
  float r1 = vnoise(vec2(xr * 30.0 + t * 0.018, h * 1.2 + seed));
  float r2 = vnoise(vec2(xr * 85.0 - t * 0.03, h * 2.6 + seed * 2.0));
  float r3 = vnoise(vec2(xr * 210.0 + t * 0.045, h * 5.0 + seed * 4.0));
  float rays = 0.5 * r1 + 0.32 * r2 + 0.18 * r3;
  // each bundle of rays reaches its own height
  float tall = 0.45 + 1.25 * pow(vnoise(vec2(xr * 11.0 - t * 0.01, seed * 5.0)), 1.6);
  float H = height * mix(0.4, 1.0, near) * (0.55 + 0.8 * vnoise(vec2(xs * 1.2 + seed * 5.0, t * 0.016))) * tall;
  float prof = h < 0.0
    ? exp(h * mix(260.0, 110.0, near))
    : exp(-h / H) * (0.45 + 0.55 * exp(-h / (H * 0.16)));
  float rr = pow(rays, 2.2) * 3.2;
  float rayMix = 0.62 + 0.33 * smoothstep(0.0, H * 0.7, h);   // the lower edge is striated too
  float b = prof * mix(1.0, rr, rayMix);
  b += 0.035 * (h < 0.0 ? exp(h * 40.0) : exp(-h / (height * 0.9)));
  // bright segments with dark gaps along the arc
  float patchv = smoothstep(0.34, 0.64, fbm3(vec2(xs * 1.1 - seed * 2.0, t * 0.009 + seed)));
  b *= (0.1 + 0.9 * patchv) * gain * mix(0.35, 1.0, near);
  // pulse: a soft surge travelling along the arc
  float front = -1.1 + uPulseAge * 0.9;
  float ripple = exp(-pow((x - front) / 0.35, 2.0));
  b *= 1.0 + uPulse * (0.35 + 0.85 * ripple);
  return tint(clamp(h / (H * 2.2), 0.0, 1.0)) * b;
}

void main() {
  float aspect = uRes.x / uRes.y;
  float portrait = 1.0 - smoothstep(0.65, 1.15, aspect);
  // phones: the arc sits lower, under the headline
  vec2 p = vec2((vUv.x - 0.5) * aspect, vUv.y + portrait * 0.13);
  float t = uTime;
  vec3 c = curtain(p, t, 1.3, 0.44, 0.17, 0.16, 0.20, 1.3, 0.17, 1.0);
  c += curtain(p, t, 7.9, 0.66, -0.13, 0.10, 0.20, 0.55, 0.14, -1.0);
  c += curtain(p, t, 4.2, 0.30, 0.05, 0.12, 0.07, 0.18, 0.08, 1.0);
  // keep the headline calm: top left on wide screens, the whole upper part on phones
  // wide screens: the text column on the left (top to below the middle) stays dark
  float colDist = length(vec2((p.x + 0.62 * aspect / 1.6) / 0.55, max(abs(p.y - 0.62) - 0.24, 0.0) / 0.22));
  float calmWide = mix(0.22, 1.0, smoothstep(0.45, 1.2, colDist));
  float calmTall = 1.0 - 0.9 * smoothstep(0.40, 0.60, vUv.y);
  c *= mix(calmWide, calmTall, portrait);
  c = 1.0 - exp(-c * 1.9);
  gl_FragColor = vec4(c, 1.0);
}`;

const RIDGE_FS = `
uniform vec2 uRes;   // canvas size
float ridge(float x, float seed, float base, float amp) {
  // ridged big shapes (sharp summits, rounded cols) plus detail that grows with altitude
  float n0 = vnoise(vec2(x * 1.1 + seed, seed));
  float big = 0.6 * (1.0 - abs(n0 * 2.0 - 1.0)) + 0.4 * vnoise(vec2(x * 0.45 + seed, seed + 3.0));
  float s = 0.0; float a = 0.5; float f = 3.3; float wgt = big;
  for (int i = 0; i < 6; i++) {
    float n = vnoise(vec2(x * f + seed, seed * 1.3 + float(i) * 7.1));
    n = 1.0 - abs(n * 2.0 - 1.0);
    n *= n * wgt;
    wgt = clamp(n * 1.8, 0.25, 1.0);
    s += a * n;
    f *= 2.07; a *= 0.5;
  }
  return base + amp * (0.6 * big * big + 0.6 * s);
}
vec2 pack(float v) {
  v = clamp(v / 0.5, 0.0, 0.99998);
  return vec2(floor(v * 255.0) / 255.0, fract(v * 255.0));
}
void main() {
  float x = (vUv.x - 0.5) * uRes.x / uRes.y;
  gl_FragColor = vec4(pack(ridge(x * 1.5, 3.0, 0.07, 0.22)), pack(ridge(x * 1.1 + 4.0, 9.0, 0.0, 0.15)));
}`;

const COMPOSITE_FS = `
uniform sampler2D uAurora;
uniform sampler2D uRidges;   // per column: far ridge (rg), near ridge (ba), 16-bit each
uniform vec2 uRes;
uniform float uScale;
uniform float uTime;
uniform float uIntensity;

float star(vec2 px, float cell, float density, float seed, float t) {
  vec2 g = px / cell;
  vec2 id = floor(g);
  vec2 f = fract(g);
  float h = hash12(id + seed);
  if (h > density) return 0.0;
  vec2 pos = 0.15 + 0.7 * hash22(id + seed + 3.1);
  float d = length((f - pos) * cell);
  float mag = pow(hash12(id + seed + 7.7), 5.0);
  float size = 0.55 + 1.1 * mag;
  float tw = 0.78 + 0.22 * sin(t * (0.25 + 0.5 * hash12(id + 1.7)) + h * 60.0);
  return exp(-d * d / (size * size)) * (0.18 + 1.6 * mag) * tw;
}

void main() {
  vec2 frag = vUv * uRes;
  vec2 css = frag / uScale;
  float y = vUv.y;
  float x = (vUv.x - 0.5) * uRes.x / uRes.y;

  // charcoal night sky (the page is Charcoal #1E1E1C): darkest at the zenith, a little warmer toward the horizon
  vec3 zenith = vec3(0.092, 0.092, 0.086);
  vec3 mid = vec3(0.118, 0.118, 0.110);
  vec3 horizon = vec3(0.152, 0.148, 0.133);
  vec3 col = mix(horizon, mid, smoothstep(0.0, 0.5, y));
  col = mix(col, zenith, smoothstep(0.5, 1.0, y));

  // stars, fewer and fainter toward the horizon
  float s = star(css, 9.0, 0.045, 0.0, uTime) * 0.5
          + star(css, 23.0, 0.20, 11.0, uTime) * 0.9
          + star(css, 71.0, 0.38, 23.0, uTime) * 1.4;
  s *= smoothstep(0.08, 0.5, y);
  // the header is transparent over the scene: no stars or aurora in its band (top ~80 CSS px), so nothing reads as a
  // notification dot beside the nav items
  float topCss = (uRes.y - frag.y) / uScale;
  float underHeader = smoothstep(36.0, 100.0, topCss);
  s *= underHeader;
  vec3 starTint = mix(vec3(0.78, 0.86, 1.0), vec3(1.0, 0.95, 0.88), hash12(floor(css / 19.0) + 4.0));
  col += starTint * s * 0.85;

  vec3 aur = texture2D(uAurora, vUv).rgb * uIntensity * underHeader;
  col = col * (1.0 - aur * 0.25) + aur;

  // the aurora lights the haze near the horizon
  vec3 glow = texture2D(uAurora, vec2(vUv.x, 0.42)).rgb + texture2D(uAurora, vec2(vUv.x, 0.52)).rgb;
  col += glow * 0.12 * exp(-y * 4.0) * uIntensity;

  // ridges: a far one against the horizon glow, a near one almost black; crests catch a little aurora light
  vec4 rq = texture2D(uRidges, vec2(vUv.x, 0.5));
  float far = (rq.r + rq.g / 255.0) * 0.5;
  float nearR = (rq.b + rq.a / 255.0) * 0.5;
  float aa = 1.2 / uRes.y;
  float farMask = 1.0 - smoothstep(far - aa, far + aa, y);
  float nearMask = 1.0 - smoothstep(nearR - aa, nearR + aa, y);
  vec3 farCol = mix(vec3(0.100, 0.100, 0.094), vec3(0.140, 0.137, 0.124), smoothstep(far - 0.09, far, y));
  farCol += (glow * 0.5 + vec3(0.03, 0.03, 0.028)) * exp(-max(far - y, 0.0) * uRes.y / 3.0) * 0.5;
  col = mix(col, farCol, farMask);
  vec3 nearCol = vec3(0.062, 0.062, 0.058) + glow * 0.25 * exp(-max(nearR - y, 0.0) * uRes.y / 2.0);
  col = mix(col, nearCol, nearMask);

  // dither against 8-bit banding in the dark gradients
  col += (hash12(frag + fract(uTime) * 97.0) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

export interface AuroraParams {
  intensity: number;
  /** performance.now() of the last pulse, or null. */
  pulseAt: number | null;
  pulseEnvelope: (ageSeconds: number) => number;
}

const AURORA_UNIFORMS = ['uRes', 'uTime', 'uPulse', 'uPulseAge'] as const;
const COMPOSITE_UNIFORMS = ['uAurora', 'uRidges', 'uRes', 'uScale', 'uTime', 'uIntensity'] as const;
const RIDGE_UNIFORMS = ['uRes'] as const;

export function auroraRenderer(params: { current: AuroraParams }): RendererFactory {
  return (gl: GL): SceneRenderer => {
    const quad = createQuad(gl);
    const aurora = createProgram(gl, AURORA_FS);
    const composite = createProgram(gl, COMPOSITE_FS);
    const ridgeProgram = createProgram(gl, RIDGE_FS);
    let ua: Record<(typeof AURORA_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
    let uc: Record<(typeof COMPOSITE_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
    let ur: Record<(typeof RIDGE_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
    let target: Target | null = null;
    let ridges: Target | null = null;
    let width = 1;
    let height = 1;
    let scale = 1;

    return {
      usesScroll: false,
      prepare() {
        if (!aurora.settled() || !composite.settled() || !ridgeProgram.settled()) return false;
        aurora.check(); composite.check(); ridgeProgram.check();
        ua = aurora.locate(AURORA_UNIFORMS);
        uc = composite.locate(COMPOSITE_UNIFORMS);
        ur = ridgeProgram.locate(RIDGE_UNIFORMS);
        return true;
      },
      resize(w, h, s) {
        width = w; height = h; scale = s;
        target?.dispose();
        ridges?.dispose();
        target = createTarget(gl, Math.max(1, Math.round(w * AURORA_SCALE)), Math.max(1, Math.round(h * AURORA_SCALE)));
        // the two ridge silhouettes only change with the size: compute them once per column
        ridges = createTarget(gl, w, 1, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, ridges.framebuffer);
        gl.viewport(0, 0, w, 1);
        gl.useProgram(ridgeProgram.program);
        gl.uniform2f(ur!.uRes, w, h);
        quad.draw();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      },
      render(frame: FrameInfo) {
        if (!target || !ridges || !ua || !uc) return;
        const { intensity, pulseAt, pulseEnvelope } = params.current;
        const age = pulseAt === null || frame.still ? -1 : (performance.now() - pulseAt) / 1000;
        const pulse = age >= 0 ? pulseEnvelope(age) : 0;

        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, target.width, target.height);
        gl.useProgram(aurora.program);
        gl.uniform2f(ua.uRes, target.width, target.height);
        gl.uniform1f(ua.uTime, frame.time);
        gl.uniform1f(ua.uPulse, pulse);
        gl.uniform1f(ua.uPulseAge, Math.max(age, 0));
        quad.draw();

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.useProgram(composite.program);
        bindTexture(gl, 0, target.texture, uc.uAurora);
        bindTexture(gl, 1, ridges.texture, uc.uRidges);
        gl.uniform2f(uc.uRes, width, height);
        gl.uniform1f(uc.uScale, scale);
        gl.uniform1f(uc.uTime, frame.time);
        gl.uniform1f(uc.uIntensity, intensity);
        quad.draw();
      },
      dispose() {
        target?.dispose();
        ridges?.dispose();
        aurora.dispose();
        composite.dispose();
        ridgeProgram.dispose();
        quad.dispose();
      },
    };
  };
}
