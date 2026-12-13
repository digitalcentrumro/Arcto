/**
 * Blend (Markets plan §4, P1b private): the rules a blend must follow, shared by the page and the server
 * (src/server/markets-blends.ts validates every save with the same functions). Pure: no React, no network, no imports.
 *
 * A blend is up to 8 markets, each Up or Down, with whole-number weights in 5% steps that add up to 100. A name is
 * 1–32 characters. An account keeps at most 20 saved blends.
 */

export type BlendSide = 'up' | 'down';
export type BlendLeg = { coin: string; side: BlendSide; weight: number };
export type SavedBlend = { id: string; name: string; legs: BlendLeg[]; createdAt: number; updatedAt: number };

export const BLEND_MAX_LEGS = 8;
export const BLEND_WEIGHT_STEP = 5;
export const BLEND_NAME_MAX = 32;
export const BLEND_MAX_SAVED = 20;

/** A Hyperliquid perp name: "BTC", or a HIP-3 market "xyz:GOLD" (same rule as the position table). */
export const BLEND_COIN_RE = /^(?:[a-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/;

/** Even weights in 5% steps that add up to 100; the first legs take the remainder (3 → 35, 35, 30). */
export function evenWeights(count: number): number[] {
  const n = Math.max(0, Math.min(BLEND_MAX_LEGS, Math.floor(count)));
  if (!n) return [];
  const steps = 100 / BLEND_WEIGHT_STEP;
  const base = Math.floor(steps / n);
  const extra = steps - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i < extra ? 1 : 0)) * BLEND_WEIGHT_STEP);
}

export const weightTotal = (legs: ReadonlyArray<Pick<BlendLeg, 'weight'>>) => legs.reduce((sum, leg) => sum + leg.weight, 0);

/** Most a single leg may take while every other leg keeps its 5%. */
export const maxWeight = (count: number) => 100 - BLEND_WEIGHT_STEP * Math.max(0, count - 1);

/** Adds a market (Up by default) and splits the weights evenly again. Same coin twice or a ninth market: unchanged. */
export function addLeg(legs: readonly BlendLeg[], coin: string, side: BlendSide = 'up'): BlendLeg[] {
  if (legs.length >= BLEND_MAX_LEGS || legs.some((leg) => leg.coin === coin)) return [...legs];
  const next = [...legs.map((leg) => ({ ...leg })), { coin, side, weight: 0 }];
  const weights = evenWeights(next.length);
  return next.map((leg, i) => ({ ...leg, weight: weights[i] }));
}

/** Removes a market and splits the weights evenly again. */
export function removeLeg(legs: readonly BlendLeg[], coin: string): BlendLeg[] {
  const next = legs.filter((leg) => leg.coin !== coin);
  const weights = evenWeights(next.length);
  return next.map((leg, i) => ({ ...leg, weight: weights[i] }));
}

/** Splits the current markets evenly. */
export function evenOut(legs: readonly BlendLeg[]): BlendLeg[] {
  const weights = evenWeights(legs.length);
  return legs.map((leg, i) => ({ ...leg, weight: weights[i] }));
}

/** One stepper tap: ±5 on one leg, kept between 5% and the most it may take. The total may leave 100 (the page says so). */
export function stepWeight(legs: readonly BlendLeg[], coin: string, direction: 1 | -1): BlendLeg[] {
  const top = maxWeight(legs.length);
  return legs.map((leg) => (leg.coin === coin
    ? { ...leg, weight: Math.max(BLEND_WEIGHT_STEP, Math.min(top, leg.weight + direction * BLEND_WEIGHT_STEP)) }
    : { ...leg }));
}

export const flipSide = (legs: readonly BlendLeg[], coin: string): BlendLeg[] =>
  legs.map((leg) => (leg.coin === coin ? { ...leg, side: leg.side === 'up' ? 'down' : 'up' } : { ...leg }));

/** A name as it is saved: spaces trimmed and collapsed, control characters dropped; null when empty or too long. */
export function cleanBlendName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  return name && [...name].length <= BLEND_NAME_MAX ? name : null;
}

export type LegsCheck = { ok: true; legs: BlendLeg[] } | { ok: false; error: string };

/**
 * Checks a blend's legs (garbage in → an error, never a throw): 1–8 markets, no coin twice, sides up/down, weights
 * whole numbers in 5% steps from 5 to 100 that add up to 100. Returns clean copies (no extra fields).
 */
export function checkLegs(raw: unknown): LegsCheck {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'Pick at least one market.' };
  if (raw.length > BLEND_MAX_LEGS) return { ok: false, error: `At most ${BLEND_MAX_LEGS} markets.` };
  const legs: BlendLeg[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: 'Invalid market.' };
    const { coin, side, weight } = item as Record<string, unknown>;
    if (typeof coin !== 'string' || !BLEND_COIN_RE.test(coin)) return { ok: false, error: 'Invalid market.' };
    if (side !== 'up' && side !== 'down') return { ok: false, error: 'Each market is Up or Down.' };
    if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < BLEND_WEIGHT_STEP || weight > 100 || weight % BLEND_WEIGHT_STEP !== 0) {
      return { ok: false, error: 'Weights go in 5% steps.' };
    }
    if (legs.some((leg) => leg.coin === coin)) return { ok: false, error: 'Each market once.' };
    legs.push({ coin, side, weight });
  }
  if (weightTotal(legs) !== 100) return { ok: false, error: 'Weights must add up to 100%.' };
  return { ok: true, legs };
}

export type BlendInput = { ok: true; name: string; legs: BlendLeg[] } | { ok: false; error: string };

/** A whole save request: `{ name, legs }`. */
export function checkBlendInput(body: unknown): BlendInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Invalid request.' };
  const record = body as Record<string, unknown>;
  const name = cleanBlendName(record.name);
  if (!name) return { ok: false, error: `Name: 1–${BLEND_NAME_MAX} characters.` };
  const legs = checkLegs(record.legs);
  return legs.ok ? { ok: true, name, legs: legs.legs } : legs;
}

/** Saved blends as the API answers them, malformed entries dropped (the page never trusts a body it didn't check). */
export function parseSavedBlends(raw: unknown): SavedBlend[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const { id, name, legs, createdAt, updatedAt } = item as Record<string, unknown>;
    const cleanName = cleanBlendName(name);
    const checked = checkLegs(legs);
    if (typeof id !== 'string' || !/^\d{1,18}$/.test(id) || !cleanName || !checked.ok) return [];
    return [{ id, name: cleanName, legs: checked.legs, createdAt: Number(createdAt) || 0, updatedAt: Number(updatedAt) || 0 }];
  });
}
