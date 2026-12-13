import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRoute } from '../src/lib/site';

/**
 * Docs are what Arcto Assistant answers from (docs/ASSISTANT-PLAN.md), so their links must land where they say: a docs
 * link names a page that exists, and an app link is an address the app serves as is (no redirect, no 404).
 */
const ROOT = join(process.cwd(), 'src/content/docs');
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : name.endsWith('.md') ? [path] : [];
});
const docs = files(ROOT).map((path) => ({ id: relative(ROOT, path).replace(/\\/g, '/').replace(/\.md$/, '').replace(/\/index$/, ''), text: readFileSync(path, 'utf8') }));
const ids = new Set(docs.map((doc) => doc.id));
const links = (pattern: RegExp) => docs.flatMap((doc) => [...doc.text.matchAll(pattern)].map((match) => ({ doc: doc.id, href: match[1] })));

describe('docs links', () => {
  it('every docs link names a page that exists', () => {
    const bad = links(/\]\((\/docs\/[^)\s#]*)/g).filter(({ href }) => !ids.has(href.replace(/^\/docs\//, '').replace(/\/$/, '')));
    expect(bad).toEqual([]);
  });

  it('every /docs/… link in the app itself (screens, helper lines, the Assistant) names a page that exists', () => {
    const code = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? code(path) : /\.(tsx?|astro)$/.test(name) ? [path] : [];
    });
    const bad = [join(process.cwd(), 'src/components'), join(process.cwd(), 'src/lib'), join(process.cwd(), 'src/pages')].flatMap(code)
      .flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/['"`(]\/docs\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)\/?[#'"`)?]/g)]
        .map((match) => ({ file: relative(process.cwd(), path).replace(/\\/g, '/'), page: match[1] })))
      .filter(({ page }) => !ids.has(page));
    expect(bad).toEqual([]);
  });

  it('every app link is served as is', () => {
    const bad = links(/\]\((https:\/\/app\.arcto\.markets[^)\s]*)\)/g).filter(({ href }) => {
      const url = new URL(href);
      if (url.pathname === '/' || /^\/p\/[^/]+$/.test(url.pathname) || url.pathname === '/p/<name>') return false;
      const target = resolveRoute(url.pathname, url.search);
      return !target || target.site !== 'app' || target.path !== url.pathname || target.search !== url.search;
    });
    expect(bad).toEqual([]);
  });
});
