/**
 * Interface sounds. Studio sound effects (generated with ElevenLabs, trimmed and levelled; public/sounds/*.mp3) are
 * decoded once and played through Web Audio. Until a file has loaded, or if it can't, a soft synthesised version of
 * the same cue plays instead, so a sound is never missing.
 * From the header the user can mute them all, set the volume, and turn each sound on or off (desktop: the sound menu;
 * phones: the More sheet's switch). Choices are remembered per browser, for both sites (lib/shared-prefs).
 */
import { readPref, writePref } from './shared-prefs';

export type SoundName =
  | 'success' | 'error' | 'fill' | 'warning'
  | 'profit' | 'loss' | 'deposit'
  | 'connect' | 'disconnect' | 'referral'
  | 'copy' | 'online' | 'offline' | 'tap' | 'tick' | 'margin';

const MUTE_KEY = 'arcto:sound-muted';
const PREFS_KEY = 'arcto:sound-prefs';
const VOLUME_KEY = 'arcto:sound-volume';

export type SoundGroup = 'Trading' | 'Perps' | 'Wallets & invites' | 'Interface';
/** Every sound the app plays, in the words the sound menu uses, grouped as the menu shows them. */
export const SOUND_CATALOG: Array<{ name: SoundName; label: string; detail: string; group: SoundGroup }> = [
  { name: 'fill', group: 'Trading', label: 'Order filled', detail: 'An order filled.' },
  { name: 'warning', group: 'Trading', label: 'Price warnings', detail: 'High price impact, or close to liquidation.' },
  { name: 'success', group: 'Trading', label: 'Confirmations', detail: 'Wallet verified, saved, order placed, message sent.' },
  { name: 'error', group: 'Trading', label: 'Errors', detail: 'Something failed or was cancelled in your wallet.' },
  { name: 'profit', group: 'Perps', label: 'Closed in profit', detail: 'A take-profit hit or a position closed above entry.' },
  { name: 'loss', group: 'Perps', label: 'Closed at a loss', detail: 'A stop-loss hit, a liquidation, or a close below entry.' },
  { name: 'deposit', group: 'Perps', label: 'Deposit arrived', detail: 'Money landed in your perps balance.' },
  { name: 'margin', group: 'Perps', label: 'Trade topped up', detail: 'Money added to an open trade: its room before liquidation grew.' },
  { name: 'referral', group: 'Wallets & invites', label: 'Invite used', detail: 'Someone joined with your link.' },
  { name: 'connect', group: 'Wallets & invites', label: 'Wallet connected', detail: 'A wallet connected or was verified.' },
  { name: 'disconnect', group: 'Wallets & invites', label: 'Wallet disconnected', detail: 'A wallet was disconnected.' },
  { name: 'copy', group: 'Interface', label: 'Copied', detail: 'An address, link or code was copied.' },
  { name: 'offline', group: 'Interface', label: 'Connection lost', detail: 'You went offline; prices are paused.' },
  { name: 'online', group: 'Interface', label: 'Back online', detail: 'Your connection is back.' },
  { name: 'tap', group: 'Interface', label: 'Menu taps', detail: 'Switching pages from the menu.' },
  { name: 'tick', group: 'Interface', label: 'Small switches', detail: 'Chart timeframes and the Simple / Pro view.' },
];
export const SOUND_GROUPS: SoundGroup[] = ['Trading', 'Perps', 'Wallets & invites', 'Interface'];

/** Sound files in public/sounds. A name missing here plays its synthesised fallback. */
const FILES = new Set<SoundName>(['success', 'error', 'fill', 'warning', 'profit', 'loss', 'deposit', 'tap', 'connect', 'disconnect', 'referral', 'copy', 'offline', 'online', 'tick']);
/** Per-sound level against the others (the files are levelled alike; small cues sit lower). */
const TRIM: Partial<Record<SoundName, number>> = { tap: 0.55, tick: 0.45, copy: 0.6, offline: 0.8, online: 0.8 };
/** Overall loudness of the files at volume 100%: quiet UI sounds, never louder than the old chimes. */
const FILE_LEVEL = 0.32;

export const SOUND_EVENT = 'arcto:sound-change';
let context: AudioContext | null = null;

export function isSoundMuted() {
  return readPref(MUTE_KEY) === '1';
}

export function setSoundMuted(muted: boolean) {
  writePref(MUTE_KEY, muted ? '1' : '0');
  window.dispatchEvent(new CustomEvent(SOUND_EVENT, { detail: muted }));
  if (!muted) playSound('success');
}

/** Per-sound switches; a sound not listed is on. */
export function getSoundPrefs(): Partial<Record<SoundName, boolean>> {
  try { return JSON.parse(readPref(PREFS_KEY) || '{}') ?? {}; } catch { return {}; }
}
export function isSoundEnabled(name: SoundName) {
  return getSoundPrefs()[name] !== false;
}
export function setSoundEnabled(name: SoundName, enabled: boolean) {
  const prefs = { ...getSoundPrefs(), [name]: enabled };
  writePref(PREFS_KEY, JSON.stringify(prefs));
  window.dispatchEvent(new CustomEvent(SOUND_EVENT));
}

/** Overall volume, 0–1 (1 = the designed level, the default). */
export function getSoundVolume() {
  const saved = readPref(VOLUME_KEY);
  const value = Number(saved);
  return saved == null || !Number.isFinite(value) ? 1 : Math.min(1, Math.max(0, value));
}
export function setSoundVolume(volume: number) {
  writePref(VOLUME_KEY, String(Math.min(1, Math.max(0, volume))));
  window.dispatchEvent(new CustomEvent(SOUND_EVENT));
}

function audio() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context ??= new Ctor();
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
  return context;
}

// ---------------------------------------------------------------------------------------------------------------
// Sound files: fetched and decoded once (after the first sound or the first tap), then played from memory.
// ---------------------------------------------------------------------------------------------------------------
const buffers = new Map<SoundName, AudioBuffer>();
let loading: Promise<void> | null = null;

function loadFiles() {
  if (loading || typeof window === 'undefined') return loading;
  const ctx = audio();
  if (!ctx) return null;
  loading = Promise.all([...FILES].map(async (name) => {
    try {
      const response = await fetch(`/sounds/${name}.mp3`);
      if (!response.ok) return;
      buffers.set(name, await ctx.decodeAudioData(await response.arrayBuffer()));
    } catch { /* this one keeps its synthesised fallback */ }
  })).then(() => undefined);
  return loading;
}

// Browsers only allow audio after a user gesture: warm the files up on the first tap or key press.
if (typeof window !== 'undefined') {
  const warm = () => { void loadFiles(); window.removeEventListener('pointerdown', warm); window.removeEventListener('keydown', warm); };
  window.addEventListener('pointerdown', warm, { passive: true });
  window.addEventListener('keydown', warm);
}

function playFile(ctx: AudioContext, name: SoundName) {
  const buffer = buffers.get(name);
  if (!buffer) return false;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  gain.gain.value = FILE_LEVEL * level * (TRIM[name] ?? 1);
  source.buffer = buffer;
  source.connect(gain).connect(ctx.destination);
  source.start(ctx.currentTime + 0.005);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Synthesised fallbacks: soft bell-like notes from one small pentatonic family.
// ---------------------------------------------------------------------------------------------------------------
function note(ctx: AudioContext, frequency: number, start: number, duration: number, volume: number, type: OscillatorType = 'sine') {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, volume * level), start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  gain.connect(ctx.destination);
  for (const [multiple, partialLevel] of [[1, 1], [2, 0.22]] as const) {
    const osc = ctx.createOscillator();
    const partial = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency * multiple, start);
    partial.gain.value = partialLevel;
    osc.connect(partial).connect(gain);
    osc.start(start);
    osc.stop(start + duration + 0.05);
  }
}

const G5 = 783.99, A5 = 880, B5 = 987.77, D6 = 1174.66, E6 = 1318.51, A4 = 440, FS4 = 369.99, D4 = 293.66, C5 = 523.25;

const SYNTH: Record<SoundName, (ctx: AudioContext, t: number) => void> = {
  tap: (ctx, t) => note(ctx, A5, t, 0.09, 0.035),
  tick: (ctx, t) => note(ctx, B5, t, 0.06, 0.025),
  copy: (ctx, t) => note(ctx, E6, t, 0.08, 0.03),
  success: (ctx, t) => { note(ctx, G5, t, 0.22, 0.06); note(ctx, D6, t + 0.09, 0.34, 0.06); },
  fill: (ctx, t) => { note(ctx, B5, t, 0.12, 0.06); note(ctx, E6, t + 0.07, 0.45, 0.065); },
  error: (ctx, t) => { note(ctx, FS4, t, 0.2, 0.07, 'triangle'); note(ctx, D4, t + 0.13, 0.36, 0.07, 'triangle'); },
  warning: (ctx, t) => { note(ctx, A4, t, 0.16, 0.06, 'triangle'); note(ctx, A4, t + 0.22, 0.2, 0.06, 'triangle'); },
  profit: (ctx, t) => { note(ctx, G5, t, 0.16, 0.065); note(ctx, B5, t + 0.08, 0.16, 0.065); note(ctx, D6, t + 0.16, 0.18, 0.065); note(ctx, E6 * 1.189, t + 0.24, 0.6, 0.07); },
  loss: (ctx, t) => { note(ctx, A4, t, 0.22, 0.07, 'triangle'); note(ctx, FS4, t + 0.14, 0.24, 0.07, 'triangle'); note(ctx, D4, t + 0.28, 0.5, 0.07, 'triangle'); },
  deposit: (ctx, t) => { note(ctx, E6, t, 0.1, 0.05); note(ctx, B5, t + 0.06, 0.4, 0.05); },
  margin: (ctx, t) => { note(ctx, D4 * 2, t, 0.18, 0.045); note(ctx, A5, t + 0.08, 0.2, 0.05); note(ctx, D6, t + 0.16, 0.22, 0.05); note(ctx, A5 * 2, t + 0.24, 0.7, 0.055); },
  referral: (ctx, t) => { note(ctx, C5 * 2, t, 0.1, 0.05); note(ctx, G5, t + 0.08, 0.4, 0.05); },
  connect: (ctx, t) => { note(ctx, D6, t, 0.06, 0.03); note(ctx, G5, t + 0.05, 0.2, 0.05); note(ctx, D6, t + 0.15, 0.3, 0.05); },
  disconnect: (ctx, t) => { note(ctx, D6, t, 0.2, 0.05); note(ctx, G5, t + 0.12, 0.3, 0.045); },
  offline: (ctx, t) => note(ctx, D4 * 2, t, 0.3, 0.05, 'triangle'),
  online: (ctx, t) => { note(ctx, G5, t, 0.12, 0.045); note(ctx, D6, t + 0.08, 0.2, 0.045); },
};

let quietUntil = 0;
/** The user's volume, applied while a sound is being played. */
let level = 1;

function render(name: SoundName) {
  try {
    const ctx = audio();
    if (!ctx) return;
    level = getSoundVolume();
    if (level <= 0) return;
    void loadFiles();
    if (!playFile(ctx, name)) SYNTH[name](ctx, ctx.currentTime + 0.01);
  } catch { /* sound is a nicety; never break the app for it */ }
}

/** The sound menu's ▶: plays one sound now at the chosen volume, even if that sound or all sounds are off. */
export function previewSound(name: SoundName) {
  render(name);
}

/** Big moments (a fill, a close, money arriving) own the next second: a generic toast sound right after stays silent. */
const LEADS = new Set<SoundName>(['fill', 'profit', 'loss', 'deposit', 'margin']);

export function playSound(name: SoundName) {
  if (isSoundMuted() || !isSoundEnabled(name)) return;
  if (performance.now() < quietUntil) return;
  if (LEADS.has(name)) quietUntil = performance.now() + 900;
  render(name);
}
