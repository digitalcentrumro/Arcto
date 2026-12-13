// Renders the Branding Kit's logo files into public/brand/ (docs: /docs/brand/branding-kit), from the same geometry as
// the app's logo (src/components/brand/logo-paths.ts, loaded through Vite). Transparent backgrounds; SVG for print and
// design tools, PNG for everything else. Run after a logo change: `node scripts/render-brand-kit.mjs` from the repo root.
//   arcto-logo-{dark,light}      the lockup (mark + wordmark): "dark" is for dark backgrounds (Cream letters),
//                                "light" for light backgrounds (Ink letters). The mark is Electric Blue in both.
//   arcto-wordmark-{dark,light}  the letters alone
//   arcto-mark                   the app icon (summit tile), the same on any background
// The older file names (arcto-icon-day/night, arcto-wordmark-day/night) are rewritten too, so links to them stay valid.
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { Resvg } from '@resvg/resvg-js';

const root = process.cwd();
const out = (name) => resolve(root, 'public/brand', name);
const vite = await createServer({
  root, configFile: false, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const { lockupSvg, wordmarkSvg, iconSvg } = await vite.ssrLoadModule('/src/components/brand/logo-paths.ts');
  // logo-paths names themes by the logo's look: 'night' = Cream letters (for dark backgrounds), 'day' = Ink letters.
  const look = { dark: 'night', light: 'day' };
  const png = (svg, width) => new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: 'rgba(0,0,0,0)' }).render().asPng();
  const files = [];
  const save = async (name, svg, pngWidth) => {
    await writeFile(out(`${name}.svg`), `${svg}\n`);
    if (pngWidth) await writeFile(out(`${name}.png`), png(svg, pngWidth));
    files.push(name);
  };

  for (const [bg, theme] of Object.entries(look)) {
    await save(`arcto-logo-${bg}`, lockupSvg(theme, 120), 1600);
    await save(`arcto-wordmark-${bg}`, wordmarkSvg(theme, 80), 1200);
  }
  await save('arcto-mark', iconSvg('night', 512), 1024);
  // Older names, kept working (night = for dark backgrounds, day = for light ones).
  await save('arcto-wordmark-night', wordmarkSvg('night', 80));
  await save('arcto-wordmark-day', wordmarkSvg('day', 80));
  await save('arcto-icon-night', iconSvg('night', 512));
  await save('arcto-icon-day', iconSvg('day', 512));
  console.log(`public/brand: ${files.join(', ')}`);
} finally {
  await vite.close();
}
