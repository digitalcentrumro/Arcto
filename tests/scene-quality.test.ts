import { describe, expect, it } from 'vitest';
import { decideSceneQuality, isSoftwareRenderer, isWeakDevice, parseSceneOverride, type SceneQualityInput } from '../src/lib/scene-quality';
import { AMBIENT_MAX_PIXELS, canvasSize, MAX_DPR, MAX_PIXELS } from '../src/components/scenes/scene-runner';
import { pulseEnvelope, PULSE_SECONDS } from '../src/components/scenes/pulse';

const strong: SceneQualityInput = { reducedMotion: false, deviceMemory: 8, hardwareConcurrency: 8, saveData: false, webgl: true, search: '' };

describe('hero scene quality (plan §6.10 motion rules)', () => {
  it('a capable device animates', () => {
    expect(decideSceneQuality(strong)).toBe('full');
  });

  it('reduced motion renders one still frame', () => {
    expect(decideSceneQuality({ ...strong, reducedMotion: true })).toBe('still');
  });

  it('weak devices and Data Saver get the still frame', () => {
    expect(decideSceneQuality({ ...strong, deviceMemory: 2 })).toBe('still');
    expect(decideSceneQuality({ ...strong, deviceMemory: 3.9 })).toBe('still');
    expect(decideSceneQuality({ ...strong, deviceMemory: 4 })).toBe('full');
    expect(decideSceneQuality({ ...strong, hardwareConcurrency: 2 })).toBe('still');
    expect(decideSceneQuality({ ...strong, hardwareConcurrency: 4 })).toBe('full');
    expect(decideSceneQuality({ ...strong, saveData: true })).toBe('still');
  });

  it('unknown device figures (Safari/Firefox) do not count as weak', () => {
    expect(decideSceneQuality({ reducedMotion: false, webgl: true })).toBe('full');
    expect(isWeakDevice({ deviceMemory: undefined, hardwareConcurrency: Number.NaN })).toBe(false);
    expect(isWeakDevice({ deviceMemory: 0, hardwareConcurrency: 0 })).toBe(false);
  });

  it('no WebGL is always still, even with ?scene=full', () => {
    expect(decideSceneQuality({ ...strong, webgl: false })).toBe('still');
    expect(decideSceneQuality({ ...strong, webgl: false, search: '?scene=full' })).toBe('still');
  });

  it('the ?scene= override wins over reduced motion and device hints (testing)', () => {
    expect(decideSceneQuality({ ...strong, search: '?scene=still' })).toBe('still');
    expect(decideSceneQuality({ ...strong, reducedMotion: true, deviceMemory: 1, search: '?a=1&scene=FULL' })).toBe('full');
    expect(decideSceneQuality({ ...strong, reducedMotion: true, search: '?scene=fast' })).toBe('still');
  });

  it('parses the override from a search string', () => {
    expect(parseSceneOverride('?scene=still')).toBe('still');
    expect(parseSceneOverride('scene=full')).toBe('full');
    expect(parseSceneOverride('?scene= Still ')).toBe('still');
    expect(parseSceneOverride('?scene=')).toBeNull();
    expect(parseSceneOverride('?other=1')).toBeNull();
    expect(parseSceneOverride('')).toBeNull();
    expect(parseSceneOverride(undefined)).toBeNull();
  });

  it('software WebGL (SwiftShader, llvmpipe, Basic Render) gets the still frame', () => {
    expect(decideSceneQuality({ ...strong, hardwareGL: false })).toBe('still');
    expect(decideSceneQuality({ ...strong, hardwareGL: true })).toBe('full');
    expect(decideSceneQuality({ ...strong, hardwareGL: undefined })).toBe('full');
    expect(decideSceneQuality({ ...strong, hardwareGL: false, search: '?scene=full' })).toBe('full');
    expect(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')).toBe(true);
    expect(isSoftwareRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)')).toBe(true);
    expect(isSoftwareRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false);
    expect(isSoftwareRenderer('Apple M2')).toBe(false);
    expect(isSoftwareRenderer('')).toBe(false);
  });
});

describe('scene canvas size', () => {
  it('caps the pixel ratio at 1.5', () => {
    expect(canvasSize(800, 400, 3)).toEqual({ width: 1200, height: 600, scale: MAX_DPR });
    expect(canvasSize(800, 400, 1)).toEqual({ width: 800, height: 400, scale: 1 });
  });
  it('falls back to 1 for a missing pixel ratio', () => {
    expect(canvasSize(100, 50, Number.NaN).scale).toBe(1);
    expect(canvasSize(100, 50, 0).scale).toBe(1);
  });
  it('keeps big screens inside the pixel budget', () => {
    const size = canvasSize(2560, 1440, 2);
    expect(size.width * size.height).toBeLessThanOrEqual(MAX_PIXELS * 1.001);
    expect(size.scale).toBeLessThan(1);
  });
  it('the ambient sky keeps to its smaller budget (owner, 7 Dec 2026: lighter on performance)', () => {
    expect(AMBIENT_MAX_PIXELS).toBeLessThan(MAX_PIXELS / 2);
    const size = canvasSize(2560, 1215, 1, Infinity, AMBIENT_MAX_PIXELS);
    expect(size.width * size.height).toBeLessThanOrEqual(AMBIENT_MAX_PIXELS * 1.001);
    expect(size.width / size.height).toBeCloseTo(2560 / 1215, 2);
    // A small window already under the budget is drawn at its own size.
    expect(canvasSize(1000, 700, 1, Infinity, AMBIENT_MAX_PIXELS)).toEqual({ width: 1000, height: 700, scale: 1 });
  });
  it('never exceeds the GPU side limit', () => {
    const size = canvasSize(3000, 200, 1.5, 2048);
    expect(size.width).toBeLessThanOrEqual(2048);
    expect(size.height).toBeLessThanOrEqual(2048);
  });
  it('is at least 1×1', () => {
    expect(canvasSize(0, 0, 1)).toMatchObject({ width: 1, height: 1 });
  });
});

describe('aurora pulse envelope', () => {
  it('is 0 outside the pulse and peaks at 1 after the soft rise', () => {
    expect(pulseEnvelope(-1)).toBe(0);
    expect(pulseEnvelope(Number.NaN)).toBe(0);
    expect(pulseEnvelope(0)).toBe(0);
    expect(pulseEnvelope(0.45)).toBeCloseTo(1, 5);
    expect(pulseEnvelope(PULSE_SECONDS)).toBe(0);
    expect(pulseEnvelope(10)).toBe(0);
  });
  it('rises then falls smoothly', () => {
    expect(pulseEnvelope(0.2)).toBeGreaterThan(0);
    expect(pulseEnvelope(0.2)).toBeLessThan(1);
    expect(pulseEnvelope(1.5)).toBeLessThan(pulseEnvelope(0.8));
    expect(pulseEnvelope(2.9)).toBeLessThan(0.05);
  });
});

describe('phones', () => {
  it('phones get one still frame; desktop animates; ?scene=full still wins', () => {
    const base = { reducedMotion: false, webgl: true, hardwareGL: true, deviceMemory: 8, hardwareConcurrency: 8 };
    expect(decideSceneQuality({ ...base, viewportWidth: 390 })).toBe('still');
    expect(decideSceneQuality({ ...base, viewportWidth: 1440 })).toBe('full');
    expect(decideSceneQuality({ ...base, viewportWidth: 390, search: '?scene=full' })).toBe('full');
  });
});
