import { describe, expect, it } from 'vitest';
import { BRAND } from '../src/lib/brand';
import {
  bankHalf, canLockIn, clampStake, feesFor, finishPrices, finishUsd, lockInPrice, maxFloorUsd, minStake, outMove, paceFor, paceLeverage,
  planCall, pnlAt, priceForPnl, quickStakes, returnPercent, roomLeft, sizeFor, stakeOf, whatIf,
} from '../src/lib/perps-app/sizing';
import {
  ago, brag, callLine, cashOutLine, closedToast, finishLine, finishProblem, money, openedToast, paceRoom, percent, price, roomLine, sharePost, signedMoney,
  signedPercent, tone, whatIfLabel, worstWhen,
} from '../src/lib/perps-app/words';
import { callPath, readCallLink, refFromLink } from '../src/lib/perps-app/share';

describe('perps app · pace', () => {
  it('maps pace words to leverage, capped by the market', () => {
    expect(paceLeverage('easy', 50)).toBe(2);
    expect(paceLeverage('steady', 50)).toBe(5);
    expect(paceLeverage('bold', 50)).toBe(10);
    expect(paceLeverage('bold', 3)).toBe(3);
    expect(paceLeverage('steady', 0)).toBe(1);
  });
  it('names a leverage made elsewhere', () => {
    expect(paceFor(1).name).toBe('Easy');
    expect(paceFor(5).name).toBe('Steady');
    expect(paceFor(7).name).toBe('Steady');
    expect(paceFor(25).name).toBe('Bold');
  });
  it('needs enough stake for the $10 minimum', () => {
    expect(minStake(5)).toBe(2.2);
    expect(minStake(1)).toBe(11);
    expect(minStake(10)).toBe(1.1);
  });
});

describe('perps app · a call', () => {
  const plan = planCall({ entry: 100, isLong: true, stake: 50, leverage: 5, maxLeverage: 50, goalUsd: 25, floorUsd: 10 });
  it('sizes the trade from the stake and pace', () => {
    expect(plan.notional).toBe(250);
    expect(plan.size).toBeCloseTo(2.5);
    expect(plan.perPercent).toBeCloseTo(2.5);
    expect(plan.tooSmall).toBe(false);
  });
  it('turns dollar finish lines into prices', () => {
    expect(plan.goalPx).toBeCloseTo(110);
    expect(plan.floorPx).toBeCloseTo(96);
    expect(plan.floorClamped).toBe(false);
  });
  it('finds where the trade ends on its own, on the losing side', () => {
    expect(plan.outPx).toBeLessThan(100);
    expect(plan.outMove).toBeGreaterThan(0.18);
    expect(plan.outMove).toBeLessThan(0.2);
    const down = planCall({ entry: 100, isLong: false, stake: 50, leverage: 5, maxLeverage: 50 });
    expect(down.outPx).toBeGreaterThan(100);
    expect(down.size).toBeLessThan(0);
    expect(down.goalPx).toBeNull();
    expect(down.floorPx).toBeNull();
  });
  it('keeps the floor before the end point', () => {
    const tight = planCall({ entry: 100, isLong: true, stake: 50, leverage: 10, maxLeverage: 20, floorUsd: 50 });
    expect(tight.floorClamped).toBe(true);
    expect(tight.floorUsd).toBe(tight.maxFloor);
    expect(tight.floorPx!).toBeGreaterThan(tight.outPx);
    expect(maxFloorUsd(50, 500, 0.075)).toBe(35);
    expect(maxFloorUsd(10, 10, 0)).toBe(0);
  });
  it('flags trades under the exchange minimum', () => {
    expect(planCall({ entry: 100, isLong: true, stake: 4, leverage: 2, maxLeverage: 50 }).tooSmall).toBe(true);
  });
  it('what-if never loses more than the stake', () => {
    expect(whatIf(plan)).toEqual({ win: 12.5, lose: 12.5 });
    expect(whatIf({ notional: 1000, stake: 10 }, 0.05)).toEqual({ win: 50, lose: 10 });
  });
  it('outMove is zero without a price', () => {
    expect(outMove(0, 5, 50, true)).toBe(0);
  });
});

describe('perps app · maths helpers', () => {
  it('pnl and price for pnl are inverses', () => {
    const size = sizeFor(250, 100, false);
    expect(size).toBeCloseTo(-2.5);
    expect(pnlAt(100, size, 90)).toBeCloseTo(25);
    expect(priceForPnl(100, size, 25)).toBeCloseTo(90);
    expect(priceForPnl(100, 0, 25)).toBe(100);
    expect(sizeFor(100, 0, true)).toBe(0);
  });
  it('fees: exchange plus PicoSwap, free volume first', () => {
    const fees = feesFor(1000, 0.0002);
    expect(fees.exchange).toBeCloseTo(0.45);
    expect(fees.arcto).toBeCloseTo(0.2);
    expect(fees.total).toBeCloseTo(0.65);
    expect(feesFor(1000, 0.0002, 600).arcto).toBeCloseTo(0.08);
    expect(feesFor(1000, 0.0002, 5000).arcto).toBe(0);
  });
  it('stake input stays in range', () => {
    expect(clampStake(5, 2.2, 100)).toBe(5);
    expect(clampStake(1, 2.2, 100)).toBe(2.2);
    expect(clampStake(500, 2.2, 100)).toBe(100);
    expect(clampStake(Number.NaN, 2.2, 100)).toBe(2.2);
    expect(clampStake(5, 2.2, 1.5)).toBe(1.5);
  });
  it('quick picks fit the balance', () => {
    expect(quickStakes(60, 2.2)).toEqual([10, 25, 50]);
    expect(quickStakes(5, 2.2)).toEqual([]);
  });
});

describe('perps app · open trades', () => {
  const trade = { size: 2, entryPx: 100, leverage: 5, liquidationPx: 81, pnlUsd: 10, marginUsd: 40 };
  it('reads the stake and return', () => {
    expect(stakeOf(trade)).toBe(40);
    expect(stakeOf({ ...trade, marginUsd: undefined })).toBe(40);
    expect(returnPercent(10, 40)).toBe(25);
    expect(returnPercent(10, 0)).toBe(0);
  });
  it('room left before the end point', () => {
    expect(roomLeft(90, 81, true)).toBeCloseTo(0.1);
    expect(roomLeft(80, 81, true)).toBe(0);
    expect(roomLeft(90, null, true)).toBeNull();
  });
  it('bank half needs $10 each side', () => {
    expect(bankHalf(2, 100)).toEqual({ usd: 100, ok: true });
    expect(bankHalf(-0.1, 100).ok).toBe(false);
  });
  it('lock in sits just past the start, covering fees', () => {
    expect(lockInPrice(100, true, 0.0005)).toBeCloseTo(100.1);
    expect(lockInPrice(100, false, 0.0005)).toBeCloseTo(99.9);
    expect(canLockIn(105, 100, true, 0.0005)).toBe(true);
    expect(canLockIn(100.2, 100, true, 0.0005)).toBe(false);
    expect(canLockIn(95, 100, false, 0.0005)).toBe(true);
    expect(canLockIn(0, 100, false, 0.0005)).toBe(false);
  });
  it('finish lines from dollars, floor kept before the end point', () => {
    const lines = finishPrices(trade, 105, 20, 10);
    expect(lines.goalPx).toBeCloseTo(110);
    expect(lines.floorPx).toBeCloseTo(95);
    expect(lines.goalOk && lines.floorOk).toBe(true);
    const deep = finishPrices(trade, 105, 0, 100);
    expect(deep.goalPx).toBeNull();
    expect(deep.floorPx).toBeCloseTo(81.81);
    // A goal already passed is flagged.
    expect(finishPrices(trade, 112, 20, 0).goalOk).toBe(false);
    expect(finishUsd(trade, 110)).toBe(20);
  });
});

describe('perps app · words', () => {
  it('money and percents', () => {
    expect(money(12.5)).toBe('$12.50');
    expect(money(12_345.6)).toBe('$12,346');
    expect(signedMoney(12.4)).toBe('+$12.40');
    expect(signedMoney(-3)).toBe('−$3.00');
    expect(signedMoney(0.001)).toBe('$0.00');
    expect(percent(0.193)).toBe('19%');
    expect(percent(0.045)).toBe('4.5%');
    expect(percent(0.004)).toBe('0.4%');
    expect(signedPercent(24.81)).toBe('+24.8%');
    expect(signedPercent(-3)).toBe('−3.0%');
    expect(signedPercent(150)).toBe('+150%');
    expect(price(97420.4)).toBe('97,420.4');
    expect(price(0)).toBe('—');
  });
  it('plain sentences', () => {
    expect(callLine('BTC', true)).toBe('BTC goes up');
    expect(whatIfLabel('BTC', true, 0.05, true)).toBe('BTC rises 5%');
    expect(whatIfLabel('BTC', false, 0.05, false)).toBe('BTC rises 5%');
    expect(worstWhen('ETH', true, 0.19)).toBe('if ETH falls 19%');
    expect(paceRoom('SOL', false, 0.09)).toBe('SOL can rise 9%');
    expect(roomLine('BTC', true, 0.17)).toBe('BTC can fall 17% more before it ends');
    expect(roomLine('BTC', true, 0.002)).toMatch(/edge/);
    expect(roomLine('BTC', true, null)).toBe('');
    expect(finishLine(25, 10)).toBe('Target profit +$25.00 · Stop loss −$10.00');
    expect(finishLine(null, null)).toBe('No target or stop');
    expect(cashOutLine(50, 12.4)).toBe('You get back about $62.40');
    expect(cashOutLine(50, -80)).toBe('You get back about $0.00');
    expect(openedToast('BTC', false, 50)).toBe('You’re in · BTC Down · $50.00');
    expect(closedToast(-2)).toBe('Cashed out · −$2.00');
    expect(tone(1)).toBe('up');
    expect(tone(-1)).toBe('down');
    expect(tone(0)).toBe('flat');
  });
  it('share text', () => {
    expect(brag('BTC', true)).toBe('I went Up on BTC');
    const post = sharePost({ coin: 'BTC', isLong: true, pnl: 12.4, pct: 24.8, open: true });
    expect(post).toContain(`I went Up on BTC with @${BRAND.social.x}: +$12.40 (+24.8%) and counting`);
    expect(post.length).toBeLessThan(200);
  });
  it('finish line problems in plain words', () => {
    expect(finishProblem('goal', 110, true, 105, 81)).toBeNull();
    expect(finishProblem('goal', 100, true, 105, 81)).toMatch(/Target profit already passed/);
    expect(finishProblem('floor', 106, true, 105, 81)).toMatch(/Stop loss already passed/);
    expect(finishProblem('floor', 80, true, 105, 81)).toMatch(/before the trade ends/);
    expect(finishProblem('floor', 110, false, 105, 120)).toBeNull();
    expect(finishProblem('floor', 0, false, 105, 120)).toBe('Enter an amount');
  });
  it('time ago', () => {
    const now = Date.UTC(2026, 11, 4, 12);
    expect(ago(now - 20_000, now)).toBe('Just now');
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago(now - 3 * 3600_000, now)).toBe('3 h ago');
    expect(ago(now - 30 * 3600_000, now)).toBe('Yesterday');
  });
});

describe('perps app · share links', () => {
  it('builds and reads a call link', () => {
    const path = callPath('xyz:TSLA', false, 'gabe');
    expect(path).toBe('/trade?market=xyz%3ATSLA&call=down&ref=gabe');
    expect(readCallLink(path.split('?')[1])).toEqual({ market: 'xyz:TSLA', isLong: false });
    expect(readCallLink('market=BTC')).toEqual({ market: 'BTC', isLong: null });
    expect(readCallLink('market=<script>&call=up')).toEqual({ market: null, isLong: true });
    expect(callPath('BTC', true, 'bad code!')).toBe('/trade?market=BTC&call=up');
  });
  it('takes the invite code from a referral link', () => {
    expect(refFromLink('https://picoswap.xyz/swap?ref=gabe')).toBe('gabe');
    expect(refFromLink('nope')).toBeNull();
    expect(refFromLink(null)).toBeNull();
  });
});
