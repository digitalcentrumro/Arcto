/**
 * A small MP4 (ISO BMFF) muxer for one H.264 video track: the WebCodecs encoder's chunks (AVCC, length-prefixed NAL
 * units, `avc: { format: 'avc' }`) and its avcC description in, a progressive "fast start" file out (ftyp, moov, mdat:
 * the index comes before the data, so players start at once). No audio. Handles B-frames (out-of-order timestamps)
 * with a ctts table and an edit list. Pure: no DOM; tests parse the output back.
 */

export type Mp4Sample = {
  data: Uint8Array;
  /** Presentation time, microseconds (WebCodecs EncodedVideoChunk.timestamp). */
  timestamp: number;
  /** Microseconds. */
  duration: number;
  key: boolean;
};

export type Mp4Input = {
  width: number;
  height: number;
  /** The avcC record (VideoDecoderConfig.description). */
  avcC: Uint8Array;
  /** In decode order (the encoder's output order). */
  samples: readonly Mp4Sample[];
};

/** Track units per second (90 kHz, the video convention). */
export const TRACK_TIMESCALE = 90_000;
const MOVIE_TIMESCALE = 1_000;

const ascii = (text: string) => Uint8Array.from(text, (ch) => ch.charCodeAt(0));
const u8 = (n: number) => Uint8Array.of(n & 255);
const u16 = (n: number) => Uint8Array.of((n >>> 8) & 255, n & 255);
const u32 = (n: number) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const i32 = (n: number) => u32(n >>> 0);
const zeros = (n: number) => new Uint8Array(n);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(parts);
  return concat([u32(body.length + 8), ascii(type), body]);
}
const fullBox = (type: string, version: number, flags: number, ...parts: Uint8Array[]) =>
  box(type, u8(version), Uint8Array.of((flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255), ...parts);

/** The unity matrix (16.16 / 2.30 fixed point). */
const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

const toTrack = (us: number) => Math.round((us * TRACK_TIMESCALE) / 1_000_000);

type Timing = { deltas: number[]; offsets: number[]; shift: number; duration: number };

/**
 * Decode times: the presentation times in sorted order (so an in-order stream has every offset exactly 0, whatever the
 * µs → 90 kHz rounding); each sample's offset is its own presentation time minus its decode time. When the encoder
 * reorders frames, every offset is lifted by `shift` so none is negative, and an edit list starts playback `shift` later.
 */
function timing(samples: readonly Mp4Sample[]): Timing {
  const pts = samples.map((sample) => toTrack(sample.timestamp));
  const first = Math.min(...pts);
  const rel = pts.map((value) => value - first);
  const dts = [...rel].sort((a, b) => a - b);
  const deltas = dts.map((value, i) => Math.max(1, i + 1 < dts.length ? dts[i + 1] - value : toTrack(samples[samples.length - 1].duration)));
  let shift = 0;
  rel.forEach((value, i) => { shift = Math.max(shift, dts[i] - value); });
  const offsets = rel.map((value, i) => value - dts[i] + shift);
  const last = dts[dts.length - 1] + deltas[deltas.length - 1];
  return { deltas, offsets, shift, duration: last };
}

/** Run-length pairs [count, value]. */
function runs(values: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const value of values) {
    const last = out[out.length - 1];
    if (last && last[1] === value) last[0] += 1;
    else out.push([1, value]);
  }
  return out;
}

function moov(input: Mp4Input, t: Timing, dataOffset: number): Uint8Array {
  const { width, height, samples } = input;
  const movieDuration = Math.round((t.duration * MOVIE_TIMESCALE) / TRACK_TIMESCALE);
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(movieDuration), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2));
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieDuration), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16));
  const edts = t.shift > 0
    ? box('edts', fullBox('elst', 0, 0, u32(1), u32(movieDuration), i32(t.shift), u16(1), u16(0)))
    : new Uint8Array(0);
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TRACK_TIMESCALE), u32(t.duration), u16(0x55c4) /* "und" */, u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii('vide'), zeros(12), ascii('VideoHandler\0'));
  const vmhd = fullBox('vmhd', 0, 1, u16(0), zeros(6));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const avc1 = box('avc1',
    zeros(6), u16(1), // reserved, data_reference_index
    u16(0), u16(0), zeros(12), // pre_defined, reserved, pre_defined
    u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), // 72 dpi
    u32(0), u16(1), // reserved, frame_count
    zeros(32), // compressor name
    u16(0x0018), u16(0xffff), // depth, pre_defined = -1
    box('avcC', input.avcC));
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const sttsRuns = runs(t.deltas);
  const stts = fullBox('stts', 0, 0, u32(sttsRuns.length), ...sttsRuns.flatMap(([count, delta]) => [u32(count), u32(delta)]));
  const reordered = t.offsets.some((offset) => offset !== 0);
  const cttsRuns = runs(t.offsets);
  const ctts = reordered ? fullBox('ctts', 0, 0, u32(cttsRuns.length), ...cttsRuns.flatMap(([count, offset]) => [u32(count), u32(offset)])) : new Uint8Array(0);
  const keys = samples.flatMap((sample, i) => (sample.key ? [i + 1] : []));
  const stss = keys.length === samples.length ? new Uint8Array(0) : fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((sample) => u32(sample.data.length)));
  const stco = fullBox('stco', 0, 0, u32(1), u32(dataOffset));
  const stbl = box('stbl', stsd, stts, ctts, stss, stsc, stsz, stco);
  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, edts, mdia);
  return box('moov', mvhd, trak);
}

/** The MP4 file. Throws on an empty or oversized input. */
export function muxMp4(input: Mp4Input): Uint8Array {
  if (!input.samples.length) throw new Error('No video frames.');
  if (!input.avcC.length) throw new Error('No H.264 description.');
  if (!input.samples[0].key) throw new Error('The first frame must be a key frame.');
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));
  const t = timing(input.samples);
  const dataSize = input.samples.reduce((sum, sample) => sum + sample.data.length, 0);
  if (dataSize + 8 > 0xffffffff) throw new Error('Video too large.');
  // The index's size doesn't depend on the offset it holds (stco is 32-bit): measure, then write the real offset.
  const moovSize = moov(input, t, 0).length;
  const dataOffset = ftyp.length + moovSize + 8;
  const head = moov(input, t, dataOffset);
  return concat([ftyp, head, u32(dataSize + 8), ascii('mdat'), ...input.samples.map((sample) => sample.data)]);
}
