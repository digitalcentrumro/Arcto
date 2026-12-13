#!/usr/bin/env node
/**
 * Read-only Hyperliquid API check for the perps newcomer tools (docs/perps-newcomer-plan-2026-11-30.md, step 0).
 * Confirms the response shapes and limits the plan relies on and saves trimmed samples to tests/fixtures/hl/.
 * Usage: node scripts/hl-api-check.mjs [0xaddress …]   (defaults to three active leaderboard traders)
 * Costs nothing: only public `info` reads, a few hundred weight in total.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INFO = 'https://api.hyperliquid.xyz/info';
const OUT = join(process.cwd(), 'tests', 'fixtures', 'hl');
const DAY = 86_400_000;
const DEFAULTS = [
  '0x7fdafde5cfb5465924316eced2d3715494c517d1',
  '0x15a4f009bb324a3fb9e36137136b201e3fe0dfdb',
  '0x04889bbfa46fcf754ba06b1ca6d3e83265dcd87d',
];
const users = process.argv.slice(2).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a)).map((a) => a.toLowerCase());
const addresses = users.length ? users : DEFAULTS;

async function info(body) {
  const response = await fetch(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${body.type} → ${response.status}`);
  return response.json();
}
const save = (name, value) => { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, name), JSON.stringify(value, null, 1)); };
const report = [];
const note = (line) => { report.push(line); console.log(line); };

for (const [i, user] of addresses.entries()) {
  note(`\n## ${user}`);
  const fills = await info({ type: 'userFills', user, aggregateByTime: true });
  note(`userFills(aggregate): ${fills.length} fills`);
  if (fills[0]) note(`  fields: ${Object.keys(fills[0]).sort().join(', ')}`);
  const withBuilder = fills.find((f) => f.builderFee && Number(f.builderFee) > 0);
  if (withBuilder) {
    const notional = Number(withBuilder.px) * Number(withBuilder.sz);
    note(`  builder fill: fee ${withBuilder.fee} builderFee ${withBuilder.builderFee} notional ${notional.toFixed(2)} → fee rate ${(Number(withBuilder.fee) / notional * 100).toFixed(4)}%, builder rate ${(Number(withBuilder.builderFee) / notional * 100).toFixed(4)}%`);
  } else note('  no fills with builderFee');
  note(`  HIP-3 coins: ${[...new Set(fills.map((f) => f.coin).filter((c) => c.includes(':')))].slice(0, 5).join(', ') || 'none'}`);
  note(`  dirs: ${[...new Set(fills.map((f) => f.dir))].join(' | ')}`);
  note(`  twap fills: ${fills.filter((f) => f.twapId != null).length}`);

  const since = Date.now() - 30 * DAY;
  const forward = await info({ type: 'userFillsByTime', user, startTime: since, aggregateByTime: true });
  const backward = await info({ type: 'userFillsByTime', user, startTime: since, aggregateByTime: true, reversed: true }).catch((e) => ({ error: String(e) }));
  note(`userFillsByTime(30d, aggregate): ${forward.length} fills, first ${new Date(forward[0]?.time ?? 0).toISOString()}, last ${new Date(forward.at(-1)?.time ?? 0).toISOString()}`);
  if (Array.isArray(backward)) note(`  reversed: ${backward.length} fills, first ${new Date(backward[0]?.time ?? 0).toISOString()}, last ${new Date(backward.at(-1)?.time ?? 0).toISOString()}`);
  else note(`  reversed: ${backward.error}`);

  const orders = await info({ type: 'historicalOrders', user });
  note(`historicalOrders: ${orders.length}; types: ${[...new Set(orders.map((o) => o.order?.orderType))].join(' | ')}; statuses: ${[...new Set(orders.map((o) => o.status))].join(' | ')}`);
  if (orders[0]) note(`  order fields: ${Object.keys(orders[0].order).sort().join(', ')}; top: ${Object.keys(orders[0]).sort().join(', ')}`);

  const funding = await info({ type: 'userFunding', user, startTime: Date.now() - 7 * DAY });
  note(`userFunding(7d): ${funding.length}; sample delta: ${JSON.stringify(funding[0]?.delta ?? null)}`);

  const twaps = await info({ type: 'twapHistory', user }).catch((e) => ({ error: String(e) }));
  note(`twapHistory: ${Array.isArray(twaps) ? `${twaps.length}; statuses ${[...new Set(twaps.map((t) => JSON.stringify(t.status?.status ?? t.status)))].join(' | ')}; sample ${JSON.stringify(twaps[0] ?? null).slice(0, 300)}` : twaps.error}`);

  const state = await info({ type: 'clearinghouseState', user });
  note(`clearinghouseState: ${state.assetPositions.length} positions; leverage sample ${JSON.stringify(state.assetPositions[0]?.position?.leverage ?? null)}`);

  save(`fills-${i}.json`, fills.slice(0, 400));
  save(`orders-${i}.json`, orders.slice(0, 200));
  save(`funding-${i}.json`, funding.slice(0, 200));
}

// Candle availability and the Weather spread across the top markets.
const [meta, ctxs] = await info({ type: 'metaAndAssetCtxs' });
const top = meta.universe.map((asset, i) => ({ name: asset.name, vol: Number(ctxs[i]?.dayNtlVlm || 0), delisted: asset.isDelisted }))
  .filter((m) => !m.delisted).sort((a, b) => b.vol - a.vol).slice(0, 50);
const minute = await info({ type: 'candleSnapshot', req: { coin: 'BTC', interval: '1m', startTime: Date.now() - 10 * DAY, endTime: Date.now() } });
note(`\n1m candles for BTC over 10 days: ${minute.length}, oldest ${new Date(minute[0]?.t ?? 0).toISOString()}`);
const swings = [];
for (const m of top) {
  const candles = await info({ type: 'candleSnapshot', req: { coin: m.name, interval: '1d', startTime: Date.now() - 16 * DAY, endTime: Date.now() } });
  const ranges = candles.slice(-15, -1).map((c) => (Number(c.h) - Number(c.l)) / Number(c.o)).filter(Number.isFinite).sort((a, b) => a - b);
  if (ranges.length >= 5) swings.push({ name: m.name, swing: ranges[Math.floor(ranges.length / 2)] });
}
swings.sort((a, b) => a.swing - b.swing);
const q = (p) => swings[Math.floor(p * (swings.length - 1))]?.swing;
note(`daily swing over top ${swings.length}: p25 ${(q(0.25) * 100).toFixed(2)}%, median ${(q(0.5) * 100).toFixed(2)}%, p75 ${(q(0.75) * 100).toFixed(2)}%`);
note(`  lowest: ${swings.slice(0, 5).map((s) => `${s.name} ${(s.swing * 100).toFixed(1)}%`).join(', ')}`);
note(`  highest: ${swings.slice(-5).map((s) => `${s.name} ${(s.swing * 100).toFixed(1)}%`).join(', ')}`);
save('swings.json', swings);
writeFileSync(join(OUT, 'REPORT.md'), `# Hyperliquid API check\n\nRun ${new Date().toISOString()}\n\n${report.join('\n')}\n`);
