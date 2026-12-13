// Seeded ridgelines for the Arctic Day mountains. Pure functions (no DOM), so the range is identical on every load.

/** mulberry32: small, fast, good enough for terrain. Returns floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 1D value-noise lattice with smooth (quintic) interpolation, from the RNG. */
function lattice(rng: () => number, size: number): (x: number) => number {
  const values = Float32Array.from({ length: size }, () => rng());
  return (x: number) => {
    const i = Math.floor(x);
    const f = x - i;
    const a = values[((i % size) + size) % size];
    const b = values[(((i + 1) % size) + size) % size];
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    return a + (b - a) * u;
  };
}

export interface RidgeSpec {
  seed: number;
  /** Horizontal frequency of the big shapes, per screen height. */
  frequency: number;
  /** 0..1: how jagged the small scales are. */
  roughness: number;
  /** Massifs: [centre u, height 0..1, width] — the range's dominant summits. */
  massifs?: Array<[number, number, number]>;
}

/**
 * Heights in [0, 1] sampled at `count` points over u ∈ [-span, span] (u in screen heights from the centre).
 * Smooth fbm for the big shapes, ridged multifractal octaves for the crest (sharp peaks, rounded cols,
 * detail growing with altitude), plus a few broad massifs so it reads as one real range, not a sine wave.
 */
export function ridgeline(spec: RidgeSpec, count: number, span: number): Float32Array {
  const rng = seededRandom(spec.seed);
  const octaves = Array.from({ length: 8 }, () => ({ noise: lattice(rng, 512), offset: rng() * 512 }));
  const out = new Float32Array(count);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < count; i++) {
    const u = -span + (2 * span * i) / (count - 1);
    const x = u * spec.frequency;
    // big shapes
    let base = 0;
    base += 0.62 * octaves[0].noise(x * 0.55 + octaves[0].offset);
    base += 0.38 * octaves[1].noise(x * 1.2 + octaves[1].offset);
    // ridged crest detail, weighted by the altitude reached so far
    let crest = 0;
    let amp = 0.5;
    let freq = 2.1;
    let weight = 1;
    for (let o = 2; o < 8; o++) {
      const n = octaves[o].noise(x * freq + octaves[o].offset);
      let r = 1 - Math.abs(n * 2 - 1);
      r *= r;
      r *= weight;
      weight = Math.min(Math.max(r * 1.6, 0.25), 1);
      crest += amp * r;
      freq *= 2.03;
      amp *= 0.42 + 0.12 * spec.roughness;
    }
    let massif = 0;
    for (const [c, h, w] of spec.massifs ?? []) massif += h * Math.exp(-Math.abs((u - c) / w) * 1.6) * (0.6 + 0.4 * Math.exp(-(((u - c) / w) ** 2)));
    const v = 0.55 * base + 0.32 * crest + massif;
    out[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min || 1;
  for (let i = 0; i < count; i++) out[i] = (out[i] - min) / range;
  return out;
}

/** Packs rows of [0, 1] heights into RGBA8 as 16-bit values (R high byte, G low byte). */
export function packRows(rows: Float32Array[]): Uint8Array {
  const width = rows[0]?.length ?? 0;
  const data = new Uint8Array(width * rows.length * 4);
  rows.forEach((row, r) => {
    for (let i = 0; i < width; i++) {
      const v = Math.round(Math.min(Math.max(row[i], 0), 1) * 65535);
      const o = (r * width + i) * 4;
      data[o] = v >> 8;
      data[o + 1] = v & 255;
      data[o + 2] = 0;
      data[o + 3] = 255;
    }
  });
  return data;
}

/** A tileable 2-channel fbm texture (size × size, power of two) for drifting fog. */
export function fogNoise(size: number, seed: number): Uint8Array {
  const rng = seededRandom(seed);
  const data = new Uint8Array(size * size * 4);
  const channel = (periodStart: number, octaves: number): Float32Array => {
    const out = new Float32Array(size * size);
    let amp = 0.5;
    let total = 0;
    for (let o = 0; o < octaves; o++) {
      const period = periodStart << o;
      const grid = Float32Array.from({ length: period * period }, () => rng());
      for (let y = 0; y < size; y++) {
        const gy = (y / size) * period;
        const y0 = Math.floor(gy);
        const fy = gy - y0;
        const sy = fy * fy * (3 - 2 * fy);
        const r0 = (y0 % period) * period;
        const r1 = ((y0 + 1) % period) * period;
        for (let x = 0; x < size; x++) {
          const gx = (x / size) * period;
          const x0 = Math.floor(gx);
          const fx = gx - x0;
          const sx = fx * fx * (3 - 2 * fx);
          const c0 = x0 % period;
          const c1 = (x0 + 1) % period;
          const top = grid[r0 + c0] + (grid[r0 + c1] - grid[r0 + c0]) * sx;
          const bottom = grid[r1 + c0] + (grid[r1 + c1] - grid[r1 + c0]) * sx;
          out[y * size + x] += amp * (top + (bottom - top) * sy);
        }
      }
      total += amp;
      amp *= 0.5;
    }
    for (let i = 0; i < out.length; i++) out[i] /= total;
    return out;
  };
  const a = channel(4, 5);
  const b = channel(8, 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round(a[i] * 255);
    data[i * 4 + 1] = Math.round(b[i] * 255);
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 255;
  }
  return data;
}
