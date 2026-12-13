import { describe, expect, it } from 'vitest';
import { cardFor, cardWords, closedCalls, CLIP_COLORS, type ClipFill } from '../src/components/markets/modes/clips/model';
import {
  VIDEO_FORMATS, VIDEO_FRAMES, VIDEO_FPS, partialPath, pickInterval, pricePath, resultWords, videoFileName, videoScene,
} from '../src/components/markets/modes/clips/video/scene';
import { drawFrame, type Ctx } from '../src/components/markets/modes/clips/video/render';
import { muxMp4 } from '../src/components/markets/modes/clips/video/mp4';
import { BRAND } from '../src/lib/brand';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 20, 9);
let tid = 1;
const fill = (over: Partial<ClipFill>): ClipFill => ({
  tid: tid++, oid: tid, coin: 'BTC', time: T0, buy: true, px: 100_000, sz: 0.01, feeUsd: 0, closedPnl: 0, startPosition: 0, liquidation: false, mode: null, ...over,
});
const lossCall = closedCalls([
  fill({ time: T0, buy: true, px: 100, sz: 10, startPosition: 0 }),
  fill({ time: T0 + 3 * H, buy: false, px: 96, sz: 10, startPosition: 10, closedPnl: -40 }),
], [], [{ coin: 'BTC', leverage: 5, firstSeen: T0, lastSeen: T0 + 3 * H }])[0];

describe('scene', () => {
  it('pickInterval: finest interval within the 5,000-candle window and ≤ 360 candles per call', () => {
    expect(pickInterval(T0, T0 + H, T0 + 2 * H)).toBe('1m');
    expect(pickInterval(T0, T0 + 10 * H, T0 + 11 * H)).toBe('5m');
    expect(pickInterval(T0, T0 + H, T0 + 30 * 86_400_000)).not.toBe('1m'); // too old for 1m candles
  });
  it('pricePath: entry first, exit last, only candles closed inside the call, deduped', () => {
    const call = { openedAt: T0 + 30_000, closedAt: T0 + 5 * 60_000, entryPx: 100, exitPx: 104 };
    const candles = [
      { t: T0 - 60_000, c: 90 }, // closes at T0: before the entry
      { t: T0, c: 101 }, { t: T0, c: 101 }, { t: T0 + 60_000, c: 102 },
      { t: T0 + 4 * 60_000, c: 999 }, // closes at the exit time: not strictly inside
      { t: T0 + 2 * 60_000, c: Number.NaN },
    ];
    expect(pricePath(call, candles, '1m')).toEqual([
      { t: T0 + 30_000, px: 100 }, { t: T0 + 60_000, px: 101 }, { t: T0 + 2 * 60_000, px: 102 }, { t: T0 + 5 * 60_000, px: 104 },
    ]);
    expect(pricePath(call, [], '1m')).toHaveLength(2);
  });
  it('partialPath cuts on time', () => {
    const path = [{ t: 0, px: 0 }, { t: 10, px: 10 }, { t: 20, px: 0 }];
    expect(partialPath(path, 0.25)).toEqual([{ t: 0, px: 0 }, { t: 5, px: 5 }]);
    expect(partialPath(path, 1)).toEqual(path);
  });
  it('resultWords end exactly on the card words; a loss counts down', () => {
    const card = cardFor(lossCall, { id: 'v', network: 'mainnet', theme: 'night', showUsd: true });
    expect(resultWords(card, 1)).toEqual(cardWords(card));
    const mid = resultWords(card, 0.5).big;
    expect(mid).toMatch(/^[−-]\$20/);
  });
  it('file names carry no dollars or ids', () => {
    const card = cardFor(lossCall, { id: 'secret', network: 'mainnet', theme: 'night', showUsd: true });
    const name = videoFileName(BRAND.name, card, VIDEO_FORMATS.wide, 'mp4');
    expect(name).toMatch(new RegExp(`^${BRAND.name.toLowerCase()}-btc-`));
    expect(name).not.toMatch(/\$|secret|40/);
  });
});

/** A fake 2D context recording fillText with the fill colour at the time. */
function recordingCtx() {
  const texts: Array<{ text: string; color: string }> = [];
  const state: Record<string, unknown> = { fillStyle: '#000', font: '10px x' };
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key === 'fillText') return (text: string) => texts.push({ text: String(text), color: String(target.fillStyle) });
      if (key === 'measureText') return (text: string) => ({ width: String(text).length * 20, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 });
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => gradient;
      if (key in target) return target[key];
      return () => undefined;
    },
    set(target, key: string, value) { target[key] = value; return true; },
  });
  return { ctx: ctx as unknown as Ctx, texts };
}

describe('drawFrame', () => {
  for (const theme of ['night', 'day'] as const) {
    it(`${theme}: no $ when dollars are hidden; a loss is drawn in down on every frame; brand from BRAND`, () => {
      const card = cardFor(lossCall, { id: 'v', network: 'mainnet', theme, showUsd: false });
      const scene = videoScene(lossCall, card, [{ t: T0, c: 99 }, { t: T0 + H, c: 97 }], '1h');
      const final = cardWords(card).big;
      let sawFinal = false;
      for (let frame = 0; frame < VIDEO_FRAMES; frame += 3) {
        const { ctx, texts } = recordingCtx();
        drawFrame(ctx, scene, VIDEO_FORMATS.wide, frame / VIDEO_FPS);
        expect(texts.some((t) => t.text.includes('$'))).toBe(false);
        for (const t of texts) if (/^[−-]\d.*%$/.test(t.text) && t.text !== '-') expect(t.color.toLowerCase()).toBe(CLIP_COLORS[theme].down.toLowerCase());
        if (texts.some((t) => t.text === final)) sawFinal = true;
        if (frame === VIDEO_FRAMES - 3) expect(texts.map((t) => t.text).join(' ')).not.toMatch(/PicoSwap/);
      }
      expect(sawFinal).toBe(true);
    });
  }
});

/* ---------- MP4 ---------- */

type Box = { type: string; start: number; size: number; body: Uint8Array };
function boxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Box[] = [];
  for (let at = start; at + 8 <= end;) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    out.push({ type, start: at, size, body: bytes.subarray(at + 8, at + size) });
    if (size < 8) break;
    at += size;
  }
  return out;
}
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
function find(bytes: Uint8Array, path: string[]): Box | null {
  let list = boxes(bytes);
  let found: Box | null = null;
  for (const name of path) {
    found = list.find((b) => b.type === name) ?? null;
    if (!found) return null;
    if (CONTAINERS.has(name)) list = boxes(bytes, found.start + 8, found.start + found.size);
  }
  return found;
}
const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at);

describe('muxMp4', () => {
  const avcC = new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 0]);
  const frame = (i: number, key: boolean, ts = i * 33_333) => ({ data: new Uint8Array([i, i, i, i + 1]), timestamp: ts, duration: 33_333, key });

  it('in-order samples: fast start, stco at the first sample, sizes, sync samples, no ctts/elst', () => {
    const samples = Array.from({ length: 210 }, (_, i) => frame(i, i % 30 === 0));
    const mp4 = muxMp4({ width: 1920, height: 1080, avcC, samples });
    const top = boxes(mp4).map((b) => b.type);
    expect(top.slice(0, 3)).toEqual(['ftyp', 'moov', 'mdat']);
    const mdat = boxes(mp4).find((b) => b.type === 'mdat')!;
    const stco = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stco'])!;
    expect(u32(stco.body, 4)).toBe(1);
    expect(u32(stco.body, 8)).toBe(mdat.start + 8);
    expect(mp4[mdat.start + 8]).toBe(0);
    const stsz = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsz'])!;
    expect(u32(stsz.body, 8)).toBe(210);
    expect(u32(stsz.body, 12)).toBe(4);
    const stss = find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stss'])!;
    expect(u32(stss.body, 4)).toBe(7);
    expect(u32(stss.body, 8)).toBe(1);
    const mvhd = find(mp4, ['moov', 'mvhd'])!;
    const durationMs = u32(mvhd.body, 16);
    expect(Math.abs(durationMs - 7_000)).toBeLessThan(10);
    expect(find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'ctts'])).toBeNull();
    expect(find(mp4, ['moov', 'trak', 'edts'])).toBeNull();
  });

  it('reordered timestamps (B-frames) add ctts and an edit list', () => {
    const order = [0, 3, 1, 2, 6, 4, 5];
    const samples = order.map((n, i) => frame(i, i === 0, n * 33_333 + 66_666));
    const mp4 = muxMp4({ width: 1080, height: 1080, avcC, samples });
    expect(find(mp4, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'ctts'])).not.toBeNull();
    expect(find(mp4, ['moov', 'trak', 'edts', 'elst'])).not.toBeNull();
  });
});
