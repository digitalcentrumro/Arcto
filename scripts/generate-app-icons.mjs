// Generates the installable-app icons in public/icons from the Arcto v4 mark (run: node scripts/generate-app-icons.mjs).
// Geometry and colours mirror src/components/brand/logo-paths.ts (MARK, LOGO_COLORS): a summit "A" in white on an
// Electric Blue tile. "any" icons have rounded corners; "maskable" icons fill the square and keep the mark inside the
// 80% safe zone. Also writes the 400px logo images (night and day) used by README / press.
import { mkdirSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const BLUE = '#2F6BFF';
const peak = (scale = 1) => {
  const offset = 50 - 50 * scale;
  return `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#FFFFFF" stroke-linecap="round" stroke-linejoin="round">`
    + '<path d="M23 75L50 23L77 75" stroke-width="12.5"/>'
    + '<path d="M43.5 61L50 54.5L56.5 61" stroke-width="7" opacity=".55"/></g>';
};
const any = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="27" fill="${BLUE}"/>${peak()}</svg>`;
// Full-bleed square, the summit scaled into the safe zone.
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${BLUE}"/>${peak(0.72)}</svg>`;
// The logo images: the tile on the theme's ground.
const onGround = (ground) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${ground}"/>`
  + `<g transform="translate(14 14) scale(.72)"><rect width="100" height="100" rx="27" fill="${BLUE}"/>${peak()}</g></svg>`;

mkdirSync('public/icons', { recursive: true });
const render = (svg, size, file) => writeFileSync(`public/icons/${file}`, new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());
render(any, 192, 'icon-192.png');
render(any, 512, 'icon-512.png');
render(maskable, 512, 'icon-maskable-512.png');
render(maskable, 180, 'apple-touch-icon.png');
render(onGround('#1E1E1C'), 400, 'logo-400.png');
render(onGround('#F3EEE3'), 400, 'logo-400-day.png');
console.log('Icons written to public/icons');
