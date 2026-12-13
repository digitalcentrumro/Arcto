import { muxMp4, type Mp4Sample } from './mp4';
import { drawFrame, VIDEO_FONTS } from './render';
import { VIDEO_FPS, VIDEO_FRAMES, VIDEO_SECONDS, type VideoFormat, type VideoScene } from './scene';

/**
 * Makes a Clips video in the browser. First choice: WebCodecs (VideoEncoder, H.264) → MP4 (mp4.ts), faster than real
 * time and the same file everywhere. Fallback where WebCodecs or H.264 is missing: MediaRecorder on the canvas
 * (WebM, or MP4 where the browser records it), in real time (7 s). Nothing leaves the browser.
 */

export type VideoOutput = { blob: Blob; mime: string; ext: 'mp4' | 'webm' };
export type EncodeOptions = { onProgress?: (fraction: number) => void; signal?: AbortSignal };

/** H.264 profiles to try, best first (level 4.0 covers 1920×1080 and 1080×1080 at 30 fps). */
const H264_CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'];
const RECORDER_TYPES = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const KEY_EVERY = VIDEO_FPS * 2;

const bitrateFor = (format: VideoFormat) => Math.round(format.width * format.height * VIDEO_FPS * 0.13);

export async function h264Config(format: VideoFormat): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  for (const codec of H264_CODECS) {
    const config: VideoEncoderConfig = {
      codec, width: format.width, height: format.height, bitrate: bitrateFor(format), framerate: VIDEO_FPS,
      avc: { format: 'avc' }, hardwareAcceleration: 'no-preference',
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return { ...config, ...(support.config ?? {}), avc: { format: 'avc' } };
    } catch { /* try the next profile */ }
  }
  return null;
}

export function recorderType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return null;
  return RECORDER_TYPES.find((type) => { try { return MediaRecorder.isTypeSupported(type); } catch { return false; } }) ?? null;
}

/** What this browser can make: 'mp4' (WebCodecs), the recorder's type, or null. */
export async function videoSupport(format: VideoFormat): Promise<'mp4' | 'webm' | null> {
  if (await h264Config(format)) return 'mp4';
  const type = recorderType();
  return type ? (type.startsWith('video/mp4') ? 'mp4' : 'webm') : null;
}

/** Waits for the frame fonts (the canvas draws fallbacks otherwise). Never throws. */
export async function loadVideoFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  await Promise.all(VIDEO_FONTS.map((spec) => document.fonts.load(spec).catch(() => []))).catch(() => undefined);
}

const aborted = () => new DOMException('Stopped.', 'AbortError');
const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function canvasFor(format: VideoFormat) {
  const canvas = document.createElement('canvas');
  canvas.width = format.width;
  canvas.height = format.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas unavailable.');
  return { canvas, ctx };
}

async function encodeWebCodecs(scene: VideoScene, format: VideoFormat, config: VideoEncoderConfig, options: EncodeOptions): Promise<VideoOutput> {
  const { canvas, ctx } = canvasFor(format);
  const samples: Mp4Sample[] = [];
  let avcC: Uint8Array | null = null;
  let failure: Error | null = null;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, timestamp: chunk.timestamp, duration: chunk.duration ?? Math.round(1e6 / VIDEO_FPS), key: chunk.type === 'key' });
      const description = metadata?.decoderConfig?.description;
      if (description && !avcC) {
        avcC = ArrayBuffer.isView(description)
          ? new Uint8Array(description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength) as ArrayBuffer)
          : new Uint8Array((description as ArrayBuffer).slice(0));
      }
    },
    error(error) { failure = error instanceof Error ? error : new Error('Encoder error.'); },
  });
  try {
    encoder.configure(config);
    const frameUs = Math.round(1e6 / VIDEO_FPS);
    for (let i = 0; i < VIDEO_FRAMES; i++) {
      if (options.signal?.aborted) throw aborted();
      if (failure) throw failure;
      drawFrame(ctx, scene, format, i / VIDEO_FPS);
      const frame = new VideoFrame(canvas, { timestamp: i * frameUs, duration: frameUs });
      encoder.encode(frame, { keyFrame: i % KEY_EVERY === 0 });
      frame.close();
      // Keep the queue short (memory) and the page responsive.
      while (encoder.encodeQueueSize > 6) await new Promise<void>((resolve) => setTimeout(resolve, 4));
      if (i % 6 === 5) { options.onProgress?.((i + 1) / VIDEO_FRAMES * 0.96); await nextTick(); }
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (!avcC) throw new Error('No H.264 description.');
  const ordered = samples;
  const file = muxMp4({ width: format.width, height: format.height, avcC, samples: ordered });
  options.onProgress?.(1);
  return { blob: new Blob([file as BlobPart], { type: 'video/mp4' }), mime: 'video/mp4', ext: 'mp4' };
}

async function encodeRecorder(scene: VideoScene, format: VideoFormat, type: string, options: EncodeOptions): Promise<VideoOutput> {
  const { canvas, ctx } = canvasFor(format);
  drawFrame(ctx, scene, format, 0);
  const stream = (canvas as HTMLCanvasElement & { captureStream(fps?: number): MediaStream }).captureStream(VIDEO_FPS);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: bitrateFor(format) });
  const parts: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('Recording failed.'));
  });
  try {
    recorder.start(500);
    const started = performance.now();
    // Real time: the recorder takes frames as they are painted. setTimeout keeps going in a background tab.
    for (;;) {
      if (options.signal?.aborted) throw aborted();
      const t = (performance.now() - started) / 1000;
      drawFrame(ctx, scene, format, Math.min(t, VIDEO_SECONDS));
      options.onProgress?.(Math.min(0.99, t / VIDEO_SECONDS));
      if (t >= VIDEO_SECONDS) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 1000 / VIDEO_FPS / 2));
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
  } finally {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
  }
  await stopped;
  const mime = type.split(';')[0];
  options.onProgress?.(1);
  return { blob: new Blob(parts, { type: mime }), mime, ext: mime === 'video/mp4' ? 'mp4' : 'webm' };
}

/** The clip as a file. Throws when this browser can make neither (or on abort: AbortError). */
export async function encodeVideo(scene: VideoScene, format: VideoFormat, options: EncodeOptions = {}): Promise<VideoOutput> {
  await loadVideoFonts();
  const config = await h264Config(format);
  if (config) {
    try {
      return await encodeWebCodecs(scene, format, config, options);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      // Fall through to the recorder.
    }
  }
  const type = recorderType();
  if (!type) throw new Error('This browser can’t make videos.');
  return encodeRecorder(scene, format, type, options);
}
