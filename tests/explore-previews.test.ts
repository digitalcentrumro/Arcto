import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLACES } from '../src/lib/markets/places';
import { SOCIAL_EXAMPLES } from '../src/components/social/SocialIntro';

/**
 * Explore Arcto stays light (owner, 9 Dec 2026: "it weighs a lot on our app … it's just a preview"): the Markets page
 * carries none of the products' code. Each place's previews are their own download, loaded on demand; a preview runs
 * only while the card is on screen, and never refreshes on a timer.
 */
const dir = join(__dirname, '../src/components/markets/explore');
const read = (file: string) => readFileSync(join(dir, file), 'utf8');
const staticImports = (source: string) => [...source.matchAll(/^import [^;]*? from '([^']+)';/gm)].map((match) => match[1]);

describe('Explore Arcto previews load on demand', () => {
  it('the Explorer and the preview loader import no product code (no modes, no preview files) up front', () => {
    for (const file of ['Explorer.tsx', 'product-previews.tsx', 'parts.tsx', 'FitStage.tsx', 'shared.tsx']) {
      for (const source of staticImports(read(file))) {
        expect(source, `${file} imports ${source}`).not.toMatch(/\/modes\/|\/previews\/|\/positions\/|\/perps-app\/|\/social\/|\/trade\//);
      }
    }
  });
  it('every place has its own previews file, loaded with a dynamic import', () => {
    const loader = read('product-previews.tsx');
    const files = readdirSync(join(dir, 'previews'));
    for (const place of PLACES) {
      expect(files, place.id).toContain(`${place.id}.tsx`);
      expect(loader, place.id).toContain(`${place.id}: () => import('./previews/${place.id}')`);
    }
  });
  it('a preview runs only on screen, after the page settles, and its own market lists never poll', () => {
    const explorer = read('Explorer.tsx');
    expect(explorer).toMatch(/IntersectionObserver/);
    expect(explorer).toMatch(/onScreen && ready\s*\n?\s*\? <FitStage/);
    expect(read('previews/common.tsx')).not.toMatch(/refetchInterval/);
  });
});

describe('Explore Arcto examples read well (owner, 9 Dec 2026)', () => {
  it('example people in Crews, Duels and League are written with a capital (handles keep their @)', () => {
    for (const [tab, example] of Object.entries(SOCIAL_EXAMPLES)) {
      for (const person of example.people) {
        if (person.name.startsWith('@')) continue;
        expect(person.name[0], `${tab}: ${person.name}`).toBe(person.name[0].toUpperCase());
      }
    }
  });
  it('previews hide what is not needed: Harvest’s price-gap note, a leader’s own vault note (an example line instead)', () => {
    const harvest = readFileSync(join(__dirname, '../src/components/markets/modes/harvest/index.tsx'), 'utf8');
    expect(harvest).toContain('{problem && !inPreview && <TicketNote');
    const mirror = readFileSync(join(__dirname, '../src/components/markets/modes/mirror/MirrorView.tsx'), 'utf8');
    expect(mirror).toMatch(/inPreview && !\/hyperliquidity provider\/i\.test\(detail\.name\)/);
  });
});
