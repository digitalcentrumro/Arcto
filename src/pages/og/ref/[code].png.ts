import type { APIRoute } from 'astro';
import { database, ensureDatabaseSchema } from '../../../server/db';
import { cached } from '../../../server/redis';
import { colors as C, frame, h, pngResponse, renderPng } from '../../../server/og-image';
import { INVITE_PERK_SHORT } from '../../../lib/invite-copy';
import { inviteCodeVariants, isInviteCode } from '../../../lib/invite-code';
import { BRAND } from '../../../lib/brand';

export const prerender = false;

/**
 * Personal invite preview for /…?ref=ARCTO-XXXXXXXXXX links (old PICO- codes too: the same invite, any prefix).
 * Unknown codes fall back to the generic invite card.
 */
export const GET: APIRoute = async ({ params, redirect }) => {
  const code = String(params.code || '').toUpperCase();
  if (!isInviteCode(code)) return redirect('/og/referral.png', 302);
  const db = database();
  if (!db) return redirect('/og/referral.png', 302);
  try {
    await ensureDatabaseSchema();
    // The stored code keeps the prefix it was made with: look up every spelling.
    const known = await cached(`og-ref-known:${code}`, 3600, async () => (await db.query('SELECT 1 FROM arcto_referral_profiles WHERE referral_id = ANY($1)', [inviteCodeVariants(code)])).rowCount! > 0);
    if (!known) return redirect('/og/referral.png', 302);
    const base64 = await cached(`og-ref:v10:${code}`, 24 * 3600, async () => {
      const tree = frame(
        h('div', { flexDirection: 'column', gap: 18 },
          h('div', { fontSize: 30, color: C.accent, fontWeight: 700 }, 'You’re invited'),
          h('div', { fontSize: 74, fontWeight: 700, letterSpacing: -3, lineHeight: 1.02, maxWidth: 980 }, `Trade with me on ${BRAND.name}`),
          h('div', { fontSize: 34, color: C.text2, maxWidth: 960 }, `${INVITE_PERK_SHORT}. Perps on Hyperliquid.`),
          h('div', { marginTop: 8, alignSelf: 'flex-start', padding: '10px 22px', border: `1px solid ${C.accent}`, color: C.accent, fontFamily: 'JetBrains Mono', fontSize: 28 }, code),
        ),
        `${BRAND.domain} · non-custodial`,
      );
      return (await renderPng(tree)).toString('base64');
    });
    return pngResponse(Buffer.from(base64, 'base64'), 3600);
  } catch {
    return redirect('/og/referral.png', 302);
  }
};
