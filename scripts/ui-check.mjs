// Browser check: every page x 6 desktop sizes x 2 themes. Usage: node scripts/ui-check.mjs [outDir] [site/path,site/path]
// Flags pages with sideways overflow, text under the fixed header, console errors or HTTP >= 429 (429s from Hyperliquid under
// this load are expected). Needs the dev server on :4400. WAIT=ms env sets the settle time (default 3500).
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = 'http://localhost:4400';
const OUT = process.argv[2] || join(tmpdir(), 'arcto-ui-check');
const only = process.argv[3]; // optional filter
mkdirSync(OUT, { recursive: true });
const SIZES = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1440], [1080, 1920], [1440, 2560]];
const THEMES = ['dark', 'light'];
const PAGES = [
  ['main', '/'], ['main', '/docs'], ['main', '/about'], ['main', '/uptime'],
  ['app', '/'], ['app', '/calls'], ['app', '/packs'], ['app', '/rivals'], ['app', '/steps'], ['app', '/debut'], ['app', '/cruise'], ['app', '/account'], ['app', '/blend'], ['app', '/ping'], ['app', '/clips'], ['app', '/mirror'], ['app', '/shield'], ['app', '/harvest'], ['app', '/logbook'], ['app', '/tax-pack'], ['app', '/treat'], ['app', '/on-air'], ['app', '/crews'], ['app', '/showdown'], ['app', '/climb', '/lifeline', '/moments', '/autopilot'],
].filter(([s, p]) => !only || only.split(',').some((o) => `${s}${p}` === o));

const ignore = /auth\.privy\.io|privy|frame-ancestors|403 \(\)|status of 403/i;
const browser = await chromium.launch();
const report = [];
const jobs = [];
for (const theme of THEMES) for (const [w, h] of SIZES) for (const [site, path] of PAGES) jobs.push({ theme, w, h, site, path });

async function run(job) {
  const ctx = await browser.newContext({ viewport: { width: job.w, height: job.h } });
  await ctx.addCookies([{ name: 'arcto_theme', value: job.theme, url: BASE }, { name: 'arcto_site', value: job.site, url: BASE }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !ignore.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('response', (r) => { if (r.status() >= 429) errors.push('HTTP ' + r.status() + ' ' + r.url().replace(BASE, '').slice(0, 90)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 200)));
  const url = `${BASE}${job.path}${job.path.includes('?') ? '&' : '?'}site=${job.site}`;
  let status = 0;
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    status = res?.status() ?? 0;
    await page.waitForTimeout(Number(process.env.WAIT || 3500));
  } catch (e) { errors.push('NAV ' + e.message.slice(0, 120)); }
  const facts = await page.evaluate(() => {
    const de = document.documentElement;
    const header = document.querySelector('header');
    const hb = header ? header.getBoundingClientRect().bottom : 0;
    // visible elements whose top sits under the fixed header at scroll 0 (overlap)
    const under = [];
    if (header && getComputedStyle(header).position === 'fixed') {
      for (const el of document.querySelectorAll('main *')) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.width > 0 && r.top >= 0 && r.top < hb - 2 && el.children.length === 0 && (el.textContent || '').trim()) {
          const cs = getComputedStyle(el);
          if (cs.visibility !== 'hidden' && cs.opacity !== '0') under.push((el.className || el.tagName).toString().slice(0, 40) + ':' + (el.textContent || '').trim().slice(0, 20));
        }
      }
    }
    return { overflowX: de.scrollWidth - de.clientWidth, theme: de.dataset.theme, under: under.slice(0, 5) };
  }).catch((e) => ({ err: e.message }));
  const name = `${job.theme}-${job.w}x${job.h}-${job.site}${job.path.replace(/\//g, '_') || '_'}.png`;
  await page.screenshot({ path: `${OUT}/${name}` }).catch(() => {});
  report.push({ ...job, status, ...facts, errors: [...new Set(errors)] });
  await ctx.close();
}

const N = 4;
let i = 0;
await Promise.all(Array.from({ length: N }, async () => { while (i < jobs.length) await run(jobs[i++]); }));
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
const bad = report.filter((r) => r.status !== 200 || r.overflowX > 0 || r.errors.length || (r.under && r.under.length) || r.theme !== r.theme);
console.log(`jobs ${report.length}, flagged ${bad.length}`);
for (const r of bad) console.log(r.theme, `${r.w}x${r.h}`, r.site, r.path, 'status', r.status, 'ovx', r.overflowX, 'under', JSON.stringify(r.under), r.errors.slice(0, 2).join(' | '));
