import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Play, RotateCcw, Share2 } from 'lucide-react';
import { Button, Segmented } from '../../../../ui';
import { BRAND } from '../../../../../lib/brand';
import { loadCandlesRange } from '../../../../../lib/hyperliquid';
import { trackMode } from '../../../../../lib/markets/analytics';
import { downloadImage } from '../../../../../lib/share-card';
import { cardFor, cardSummary, type ClipTheme, type ClosedCall } from '../model';
import { encodeVideo, loadVideoFonts, type VideoOutput } from './encode';
import { drawFrame } from './render';
import {
  STILL_SECONDS, VIDEO_FORMATS, VIDEO_SECONDS, candleWindow, pickInterval, videoFileName, videoScene, type PathCandle, type VideoFormatId, type VideoScene,
} from './scene';

/**
 * The Clips video (P2): the same call as the card, as a 7 s clip (16:9 or square), drawn and encoded in the browser.
 * Real prices only: candles strictly inside the call between the entry and exit fills; if they can't be loaded, no
 * line is drawn ("Price data unavailable"). The scene holds the card, so hidden dollars are never in it.
 */
type Props = {
  call: ClosedCall; network: 'mainnet' | 'testnet'; theme: ClipTheme; showUsd: boolean;
  /** The made card's link, only when it matches this look and dollar choice. */
  link: string | null;
};

const candleCache = new Map<string, Promise<PathCandle[]>>();
const videoCache = new Map<string, VideoOutput>();
const reducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

function candlesFor(call: ClosedCall) {
  const interval = pickInterval(call.openedAt, call.closedAt, Date.now());
  const key = `${call.coin}:${call.id}:${interval}`;
  let hit = candleCache.get(key);
  if (!hit) {
    const w = candleWindow(call.openedAt, call.closedAt, interval);
    hit = loadCandlesRange(call.coin, interval, w.startTime, w.endTime).then((rows) => rows.map((r) => ({ t: r.t, c: r.c })));
    hit.catch(() => candleCache.delete(key));
    candleCache.set(key, hit);
  }
  return hit.then((candles) => ({ candles, interval }));
}

export default function ClipVideo({ call, network, theme, showUsd, link }: Props) {
  const [formatId, setFormatId] = useState<VideoFormatId>('wide');
  const [scene, setScene] = useState<VideoScene | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [canShare, setCanShare] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const raf = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const format = VIDEO_FORMATS[formatId];
  const cacheKey = `${call.id}:${formatId}:${theme}:${showUsd}`;

  useEffect(() => {
    let live = true;
    setScene(null); setFailed(false);
    const card = cardFor(call, { id: 'video', network, theme, showUsd });
    Promise.all([candlesFor(call), loadVideoFonts().catch(() => undefined)])
      .then(([{ candles, interval }]) => { if (live) setScene(videoScene(call, card, candles, interval)); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [call, network, theme, showUsd, attempt]);

  const draw = useCallback((t: number) => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx || !scene) return;
    ctx.setTransform(el.width / format.width, 0, 0, el.height / format.height, 0, 0);
    drawFrame(ctx, scene, format, t);
  }, [scene, format]);

  const play = useCallback(() => {
    cancelAnimationFrame(raf.current);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(VIDEO_SECONDS, (now - start) / 1000);
      draw(t);
      if (t < VIDEO_SECONDS) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [draw]);

  useEffect(() => {
    if (!scene) return;
    if (reducedMotion()) draw(STILL_SECONDS); else play();
    return () => cancelAnimationFrame(raf.current);
  }, [scene, draw, play]);

  useEffect(() => () => abort.current?.abort(), []);

  const encode = async (): Promise<VideoOutput | null> => {
    if (!scene) return null;
    const hit = videoCache.get(cacheKey);
    if (hit) return hit;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setProgress(0);
    try {
      const out = await encodeVideo(scene, format, { signal: controller.signal, onProgress: (f) => setProgress(f) });
      videoCache.set(cacheKey, out);
      return out;
    } catch {
      return null;
    } finally {
      if (abort.current === controller) setProgress(null);
    }
  };

  const fileOf = (out: VideoOutput) => new File([out.blob], videoFileName(BRAND.name, scene!.card, format, out.ext), { type: out.mime });

  useEffect(() => {
    // Share appears only where the browser can share a video file.
    try {
      const probe = new File([new Blob([''], { type: 'video/mp4' })], 'x.mp4', { type: 'video/mp4' });
      setCanShare(typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [probe] }));
    } catch { setCanShare(false); }
  }, []);

  const save = async () => {
    const out = await encode();
    if (!out || !scene) return;
    downloadImage(out.blob, fileOf(out).name);
    trackMode('clips', 'share_card_shared', { channel: 'video' });
  };
  const share = async () => {
    const out = await encode();
    if (!out || !scene) return;
    const file = fileOf(out);
    try {
      await navigator.share({ files: [file], text: cardSummary(scene.card), ...(link ? { url: link } : {}) });
      trackMode('clips', 'share_card_shared', { channel: 'video-share' });
    } catch { /* cancelled */ }
  };

  const busy = progress !== null;
  return (
    <div className="mx-cl-video">
      <figure className={`mx-cl-card is-video is-${formatId}`} data-theme={theme}>
        {failed ? (
          <span className="mx-cl-card-off" role="status">Price data unavailable <Button variant="quiet" size="sm" icon={RotateCcw} onClick={() => setAttempt((n) => n + 1)}>Retry</Button></span>
        ) : (
          <canvas ref={canvas} width={format.width / 2} height={format.height / 2} aria-label={scene ? cardSummary(scene.card) : 'Loading video'} />
        )}
      </figure>
      <div className="mx-cl-video-row">
        <Segmented label="Format" size="sm" disabled={busy} value={formatId} onValueChange={setFormatId}
          options={[{ value: 'wide', label: '16:9' }, { value: 'square', label: 'Square' }]} />
        <Button variant="quiet" size="sm" icon={reducedMotion() ? Play : RotateCcw} disabled={!scene} onClick={play}>{reducedMotion() ? 'Play' : 'Replay'}</Button>
        <Button variant="secondary" size="sm" icon={Download} disabled={!scene || busy} onClick={() => { void save(); }}>Save</Button>
        {canShare && <Button variant="secondary" size="sm" icon={Share2} disabled={!scene || busy} onClick={() => { void share(); }}>Share</Button>}
        <span className="mx-cl-video-progress num" aria-live="polite">{busy ? `Making video ${Math.round((progress ?? 0) * 100)}%` : ''}</span>
      </div>
    </div>
  );
}
