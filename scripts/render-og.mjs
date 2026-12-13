// Renders the static link-preview images in public/og/ with the same frame, logo, colours and fonts as the live
// previews (src/server/og-image.ts: satori → resvg, Inter + JetBrains Mono from assets/og-fonts). Vite loads the
// TypeScript modules, so the copy and brand come from the app itself (BRAND, invite perk).
// Run after changing the brand or this copy: `node scripts/render-og.mjs` from the repo root. Not part of the build.
//   default.png   1200×630  every page's og:image, the fallback for share links
//   referral.png  1200×630  invite links whose code isn't known (pages/og/ref/[code].png.ts falls back to it)
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const root = process.cwd();
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const { colors: C, frame, h, renderPng, OG_W, OG_H } = await vite.ssrLoadModule('/src/server/og-image.ts');
  const { BRAND } = await vite.ssrLoadModule('/src/lib/brand.ts');
  const { INVITE_PERK_SHORT } = await vite.ssrLoadModule('/src/lib/invite-copy.ts');

  /** Kicker, headline (two lines, the second in the accent), and the body: a sentence, or lines set by hand. */
  const message = ({ kicker, title, accent, body, size = 84 }) => h('div', { flexDirection: 'column', gap: 18 },
    h('div', { fontSize: 30, color: C.accent, fontWeight: 700 }, kicker),
    h('div', { flexDirection: 'column', fontSize: size, fontWeight: 700, letterSpacing: -size * 0.03, lineHeight: 1.04 },
      h('div', {}, title),
      h('div', { color: C.accent }, accent),
    ),
    h('div', { marginTop: 6, flexDirection: 'column', fontSize: 32, color: C.text2, maxWidth: 1040, lineHeight: 1.35 },
      ...[body].flat().map((line) => h('div', {}, line))),
  );

  const footer = `${BRAND.domain} · ${BRAND.tagline}`;
  const cards = [
    {
      file: 'default.png',
      tree: frame(message({
        kicker: 'Perps on Hyperliquid',
        title: 'Trade any coin,',
        accent: 'in plain dollars.',
        body: ['Coins, baskets and ready-made ways to trade.', 'Your account’s wallet is yours alone.'],
      }), footer),
    },
    {
      file: 'referral.png',
      tree: frame(message({
        kicker: 'You’re invited',
        title: 'Trade with me',
        accent: `on ${BRAND.name}.`,
        body: `${INVITE_PERK_SHORT}. Perps on Hyperliquid.`,
      }), `${BRAND.domain} · non-custodial`),
    },
  ];

  for (const card of cards) {
    const png = await renderPng(card.tree, card.size ?? { width: OG_W, height: OG_H });
    await writeFile(resolve(root, 'public/og', card.file), png);
    console.log(`public/og/${card.file} ${png.length} bytes`);
  }
} finally {
  await vite.close();
}
