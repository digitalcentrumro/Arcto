import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Log } from 'viem';
import { ESCROW_ABI, type OnChainGift } from '../src/lib/treat/client';
import { memoryTreatStore, myGifts, pgTreatStore, quoteGift, type TreatDeps } from '../src/server/markets-treat';
import {
  findGifts, relayClaim, relayCreate, relayMove, relayReturn, returnExpiredGifts, sponsorTransferGas, SPONSOR_MAX_HYPE, SPONSOR_PER_ACCOUNT_DAY, type Who,
} from '../src/server/markets-treat-relay';
import { RelayRefused, type EscrowCall, type TreatRelay } from '../src/server/treat-relayer';

/** Gifts without HYPE: what the server relays for a signed-in user (fake relayer; the contract itself: treat-escrow). */
const WALLET = '0x00000000000000000000000000000000000000aa';
const ACCOUNT = '0x00000000000000000000000000000000000000ac';
const ME: Who = { wallet: WALLET, account: ACCOUNT };
const FRIEND: Who = { wallet: '0x00000000000000000000000000000000000000bb', account: '0x00000000000000000000000000000000000000bc' };
const KEY_ADDR = `0x${'cd'.repeat(20)}`;
const SIG = `0x${'11'.repeat(65)}` as const;
const SIG2 = `0x${'22'.repeat(65)}` as const;
const NOW = 1_800_000_000_000;

function createdLog(id: bigint, giver: string, claimKey: string, amount: bigint): Log {
  const topics = encodeEventTopics({ abi: ESCROW_ABI, eventName: 'GiftCreated', args: { id, giver: giver as `0x${string}`, claimKey: claimKey as `0x${string}` } });
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint64' }], [amount, BigInt(Math.floor(NOW / 1000) + 7 * 86_400)]);
  return { address: '0x1111111111111111111111111111111111111111', topics, data } as unknown as Log;
}

type Refuse = (call: EscrowCall) => RelayRefused | null;
/** `refuse` decides per call; `applyThenFail`: the call takes effect on-chain but the relayer reports a broadcast failure. */
function setup(opts: {
  refuse?: Refuse; applyThenFail?: (call: EscrowCall) => boolean; coreHype?: number; gasHype?: number; evmUnits?: bigint; tradingUsd?: number; code?: boolean; allow?: boolean;
  /** Hyperliquid's answer on whether an address exists (default: yes); 'error' = unreadable. `canOpen`: the relayer can pay the fee. */
  exists?: boolean | 'error'; canOpen?: boolean; network?: 'testnet' | 'mainnet';
  /** Testnet: whether Hyperliquid MAINNET knows the address (Circle's testnet deposit needs it). Default yes. */
  onMainnet?: boolean;
} = {}) {
  const opened: string[] = [];
  const sent: EscrowCall[] = [];
  const hype: Array<{ to: string; amount: number }> = [];
  const gifts = new Map<bigint, OnChainGift>();
  const claimedBy = new Map<bigint, string>();
  let nextId = 1n;
  let now = NOW;
  const apply = (call: EscrowCall) => {
    if (call.functionName === 'createWithAuthorization') {
      const [giver, amount, claimKey] = call.args;
      const id = nextId++;
      gifts.set(id, { id, giver: giver.toLowerCase() as `0x${string}`, amount, claimKey: claimKey.toLowerCase() as `0x${string}`, expiresAt: now + 7 * 86_400_000, state: 'open' });
      return [createdLog(id, giver, claimKey, amount)];
    }
    if (call.functionName === 'claim') { gifts.get(call.args[0])!.state = 'claimed'; claimedBy.set(call.args[0], call.args[1].toLowerCase()); }
    if (call.functionName === 'takeBack') gifts.get(call.args[0])!.state = 'returned';
    return [];
  };
  const relay: TreatRelay = {
    address: '0x4000000000000000000000000000000000000004',
    async simulate(call) { const why = opts.refuse?.(call); if (why && !why.broadcast) throw why; },
    async send(call) {
      const why = opts.refuse?.(call);
      if (why) throw why;
      sent.push(call);
      const logs = apply(call);
      if (opts.applyThenFail?.(call)) throw new RelayRefused('replaced', true);
      return { hash: '0xab', logs };
    },
    async transferGasHype() { return opts.gasHype ?? 0.00002; },
    async coreHype() { return opts.coreHype ?? 0; },
    async tradingUsdc() { return opts.tradingUsd ?? 1_000; },
    async evmUsdc() { return opts.evmUnits ?? 0n; },
    async hasCode() { return opts.code ?? false; },
    async sendCoreHype(to, amount) { hype.push({ to, amount }); },
    async coreExists(user) {
      if (opts.exists === 'error') throw new Error('unreadable');
      return opts.exists ?? true ? true : opened.includes(user.toLowerCase());
    },
    async mainnetExists() { return opts.onMainnet ?? true; },
    async activateCore(user) {
      if (!(opts.canOpen ?? true)) throw new Error('no USDC');
      opened.push(user.toLowerCase());
    },
  };
  const store = memoryTreatStore();
  const deps: TreatDeps = {
    store, network: opts.network ?? 'testnet', now: () => now,
    gift: async (id) => (gifts.has(id) ? { ...gifts.get(id)! } : { id, giver: `0x${'0'.repeat(40)}`, amount: 0n, claimKey: `0x${'0'.repeat(40)}`, expiresAt: 0, state: 'none' }),
    claimedBy: async (id) => claimedBy.get(id) ?? null,
    relay, allow: async () => opts.allow ?? true,
    findGift: async (giver, claimKey) => [...gifts.values()].find((g) => g.giver === giver.toLowerCase() && g.claimKey === claimKey.toLowerCase())?.id ?? null,
  };
  const window = { validAfter: '0', validBefore: String(Math.floor(NOW / 1000) + 1_800) };
  const create = (who: Who, usd: number, key = KEY_ADDR) => relayCreate(who, { amount: String(usd * 1_000_000), claimKey: key, signature: SIG, ...window }, deps);
  return { deps, sent, hype, gifts, store, window, create, opened, setNow: (t: number) => { now = t; } };
}
const refuseWith = (fn: EscrowCall['functionName'], reason: string, broadcast = false, when: (call: EscrowCall) => boolean = () => true): Refuse =>
  (call) => (call.functionName === fn && when(call) ? new RelayRefused(reason, broadcast) : null);

describe('free gas for the move to HyperEVM', () => {
  it('only for a real gift about to be made: after a quote, USDC short on HyperEVM, present on HyperCore', async () => {
    const s = setup({ coreHype: 1 });
    await expect(sponsorTransferGas(ME, s.deps)).rejects.toMatchObject({ status: 409 });
    await quoteGift(ACCOUNT, 10, s.deps);
    expect(await sponsorTransferGas(ME, s.deps)).toEqual({ sent: 0 }); // already has HYPE
    const onEvm = setup({ evmUnits: 10_000_000n });
    await quoteGift(ACCOUNT, 10, onEvm.deps);
    expect(await sponsorTransferGas(ME, onEvm.deps)).toEqual({ sent: 0 }); // nothing to move
    const poor = setup({ tradingUsd: 3 });
    await quoteGift(ACCOUNT, 10, poor.deps);
    await expect(sponsorTransferGas(ME, poor.deps)).rejects.toMatchObject({ status: 409 });
    expect([...s.hype, ...onEvm.hype, ...poor.hype]).toEqual([]);
  });
  it('one capped top-up per quote, to the session wallet', async () => {
    const s = setup({ coreHype: 0, gasHype: 0.0002 });
    await quoteGift(ACCOUNT, 10, s.deps);
    const answer = await sponsorTransferGas(ME, s.deps);
    expect(answer.sent).toBeCloseTo(0.0006);
    expect(answer.sent).toBeLessThanOrEqual(SPONSOR_MAX_HYPE);
    expect(s.hype).toEqual([{ to: WALLET, amount: answer.sent }]);
    await expect(sponsorTransferGas(ME, s.deps)).rejects.toMatchObject({ status: 409 });
    expect(s.hype).toHaveLength(1);
  });
  it('the daily allowance is counted in the database; fee spikes refused; nothing without a relayer', async () => {
    const s = setup();
    for (let i = 0; i < SPONSOR_PER_ACCOUNT_DAY; i += 1) {
      await quoteGift(ACCOUNT, 5, s.deps);
      await sponsorTransferGas(ME, s.deps);
      await s.create(ME, 5, `0x${'c'.repeat(39)}${i}`); // each top-up paid for with a real gift
    }
    await quoteGift(ACCOUNT, 5, s.deps);
    await expect(sponsorTransferGas(ME, s.deps)).rejects.toMatchObject({ status: 429 });
    expect(s.hype).toHaveLength(SPONSOR_PER_ACCOUNT_DAY);
    const spiky = setup({ gasHype: 0.01 });
    await quoteGift(ACCOUNT, 10, spiky.deps);
    await expect(sponsorTransferGas(ME, spiky.deps)).rejects.toMatchObject({ status: 503 });
    const none = setup();
    await expect(sponsorTransferGas(ME, { ...none.deps, relay: null })).rejects.toMatchObject({ status: 503 });
  });
  it('no second top-up until the first one was followed by a gift (quotes are free: no HYPE farming)', async () => {
    const s = setup();
    await quoteGift(ACCOUNT, 10, s.deps);
    expect((await sponsorTransferGas(ME, s.deps)).sent).toBeGreaterThan(0);
    // Never made that gift: a fresh quote gets nothing.
    await quoteGift(ACCOUNT, 10, s.deps);
    await expect(sponsorTransferGas(ME, s.deps)).rejects.toMatchObject({ status: 409 });
    expect(s.hype).toHaveLength(1);
    // The gift is made (it uses the sponsored quote first): the next quote may get a top-up again.
    await s.create(ME, 10);
    expect(s.store.reservations.find((r) => r.sponsored)?.giftId).toBe('1');
    await quoteGift(ACCOUNT, 10, s.deps);
    expect((await sponsorTransferGas(ME, s.deps)).sent).toBeGreaterThan(0);
    expect(s.hype).toHaveLength(2);
  });
  it('Postgres: everyone\'s daily count is read under one shared lock, after the account\'s own (no race across accounts)', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const answer = (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: 0 }], rowCount: 1 };
      if (/^UPDATE/.test(sql.trim())) return { rows: [{ id: 1 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    };
    const db = { query: async (sql: string, params?: unknown[]) => answer(sql, params), connect: async () => ({ query: async (sql: string, params?: unknown[]) => answer(sql, params), release() {} }) };
    const store = pgTreatStore(db as never);
    expect(await store.sponsorTake({ account: ACCOUNT, network: 'testnet', now: NOW, perAccount: 5, all: 500 })).toBe('ok');
    const locks = queries.filter((q) => /pg_advisory_xact_lock/.test(q.sql)).map((q) => q.params[0]);
    expect(locks).toEqual([`treat-cap:testnet:${ACCOUNT}`, 'treat-sponsor:testnet']);
    const index = (re: RegExp) => queries.findIndex((q) => re.test(q.sql) || re.test(String(q.params[0])));
    expect(index(/treat-sponsor/)).toBeLessThan(index(/WHERE network=\$1 AND sponsored AND created_at/));
    expect(index(/g\.gift_id > 0/)).toBeGreaterThan(-1); // the "last top-up has a gift" check runs too
  });
});

describe('create', () => {
  it('sends the giver\'s signed create as the session wallet and records the gift with its key address', async () => {
    const s = setup();
    await quoteGift(ACCOUNT, 20, s.deps);
    expect(await s.create(ME, 20)).toMatchObject({ id: '1', recorded: true });
    expect(s.sent).toEqual([{ functionName: 'createWithAuthorization', args: [WALLET, 20_000_000n, KEY_ADDR, 0n, BigInt(s.window.validBefore), SIG] }]);
    expect(s.store.rows.get('testnet:1')).toMatchObject({ giver: WALLET, claimKey: KEY_ADDR, state: 'open' });
    expect(s.store.reservations.filter((r) => r.giftId === '1')).toHaveLength(1);
    expect((await myGifts(WALLET, s.deps))[0]).toMatchObject({ id: '1', usd: 20, claimKey: KEY_ADDR });
  });
  it('parallel creates cannot share one quote: the cap holds', async () => {
    const s = setup();
    await quoteGift(ACCOUNT, 50, s.deps);
    const keys = ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', '0x3333333333333333333333333333333333333333'];
    const results = await Promise.allSettled(keys.map((key) => s.create(ME, 50, key)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.status)).toEqual([429]);
    expect(s.sent).toHaveLength(2);
  });
  it('a refusal before sending frees its reservation; nothing recorded', async () => {
    const s = setup({ refuse: refuseWith('createWithAuthorization', 'TransferFailed') });
    await expect(s.create(ME, 50)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('HyperEVM') });
    await expect(s.create(ME, 50, '0x1111111111111111111111111111111111111111')).rejects.toMatchObject({ status: 409 });
    await expect(s.create(ME, 50, '0x2222222222222222222222222222222222222222')).rejects.toMatchObject({ status: 409 }); // still 409, not 429
    expect(s.store.rows.size).toBe(0);
  });
  it('sent, then unsure (replaced / timed out): the gift is found on-chain and recorded, never "nothing moved"', async () => {
    const s = setup({ applyThenFail: (call) => call.functionName === 'createWithAuthorization' });
    expect(await s.create(ME, 20)).toMatchObject({ id: '1', recorded: true });
    expect(s.store.rows.get('testnet:1')?.state).toBe('open');
    const lost = setup({ refuse: refuseWith('createWithAuthorization', 'reverted', true) });
    await expect(lost.create(ME, 20)).rejects.toMatchObject({ status: 503, message: expect.stringContaining('Still checking') });
  });
  it('a contract wallet cannot give; bad input refused before anything is sent', async () => {
    const code = setup({ code: true });
    await expect(code.create(ME, 20)).rejects.toMatchObject({ status: 403 });
    const s = setup();
    const base = { amount: '20000000', claimKey: KEY_ADDR, signature: SIG, ...s.window };
    for (const bad of [
      { amount: '4990000' }, { amount: '50010000' }, { amount: '12345678' }, { amount: '-1' }, { amount: 20 },
      { claimKey: 'nope' }, { claimKey: `0x${'0'.repeat(40)}` }, { signature: '0x12' },
      { validBefore: String(Math.floor(NOW / 1000)) }, { validBefore: String(Math.floor(NOW / 1000) + 90_000) }, { validAfter: 'x' },
    ]) {
      await expect(relayCreate(ME, { ...base, ...bad }, s.deps), JSON.stringify(bad)).rejects.toMatchObject({ status: 400 });
    }
    expect([...code.sent, ...s.sent]).toEqual([]);
  });
});

describe('find (a gift whose answer got lost)', () => {
  it('finds and records this wallet\'s gifts by claim key address only', async () => {
    const s = setup();
    await s.create(ME, 20);
    s.store.rows.clear();
    expect(await findGifts(ME, { claimKeys: [KEY_ADDR, '0x9999999999999999999999999999999999999999'] }, s.deps)).toEqual({ found: [{ claimKey: KEY_ADDR, id: '1' }] });
    expect(s.store.rows.get('testnet:1')?.giver).toBe(WALLET);
    expect(await findGifts(FRIEND, { claimKeys: [KEY_ADDR] }, s.deps)).toEqual({ found: [] });
    await expect(findGifts(ME, { claimKeys: [] }, s.deps)).rejects.toMatchObject({ status: 400 });
    await expect(findGifts(ME, { claimKeys: ['nope'] }, s.deps)).rejects.toMatchObject({ status: 400 });
    await expect(findGifts(ME, { claimKeys: Array.from({ length: 21 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`) }, s.deps)).rejects.toMatchObject({ status: 400 });
  });
});

describe('claim', () => {
  async function made(s: ReturnType<typeof setup>) {
    await s.create(ME, 20);
    s.sent.length = 0;
  }

  it('pays the signed-in wallet, into trading; the row follows the chain', async () => {
    const s = setup();
    await made(s);
    expect(await relayClaim(FRIEND, { id: '1', signature: SIG, fallback: SIG2 }, s.deps)).toEqual({ amount: '20000000', toTrading: true });
    expect(s.sent).toEqual([{ functionName: 'claim', args: [1n, FRIEND.wallet, true, SIG] }]);
    expect(s.store.rows.get('testnet:1')).toMatchObject({ state: 'claimed', claimedBy: FRIEND.wallet });
  });
  it('when the deposit is refused or costs too much gas, the HyperEVM fallback signature is used', async () => {
    for (const reason of ['DepositFailed', 'gas']) {
      const s = setup({ refuse: refuseWith('claim', reason, false, (call) => call.args[2] === true) });
      await made(s);
      expect(await relayClaim(FRIEND, { id: '1', signature: SIG, fallback: SIG2 }, s.deps), reason).toEqual({ amount: '20000000', toTrading: false });
      expect(s.sent).toEqual([{ functionName: 'claim', args: [1n, FRIEND.wallet, false, SIG2] }]);
    }
  });
  it('sent but unsure, and the chain says it was paid to this wallet: done', async () => {
    const s = setup({ applyThenFail: (call) => call.functionName === 'claim' });
    await made(s);
    expect(await relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).toMatchObject({ amount: '20000000' });
    expect(s.store.rows.get('testnet:1')?.state).toBe('claimed');
  });
  it('a wrong link, a done or expired gift: one plain line, nothing sent', async () => {
    const s = setup({ refuse: refuseWith('claim', 'BadSignature') });
    await made(s);
    await expect(relayClaim(FRIEND, { id: '1', signature: SIG, fallback: SIG2 }, s.deps)).rejects.toMatchObject({ status: 409, message: 'This link doesn’t match the gift.' });
    await expect(relayClaim(FRIEND, { id: '9', signature: SIG }, s.deps)).rejects.toMatchObject({ status: 404 });
    await expect(relayClaim(FRIEND, { id: 'x', signature: SIG }, s.deps)).rejects.toMatchObject({ status: 400 });
    s.setNow(NOW + 8 * 86_400_000);
    await expect(relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).rejects.toMatchObject({ status: 409, message: 'This gift expired.' });
    expect(s.sent).toEqual([]);
  });
  it('the giver sees when it was claimed and by whom (their public name only)', async () => {
    const s = setup();
    await made(s);
    s.setNow(NOW + 60_000);
    await relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps);
    const names = async () => new Map([[FRIEND.wallet, { name: 'bright_orca23', path: '/p/bright_orca23' }]]);
    expect((await myGifts(WALLET, s.deps, names))[0]).toMatchObject({ claimed: true, claimedAt: NOW + 60_000, claimedBy: { name: 'bright_orca23' } });
    const none = await myGifts(WALLET, s.deps, async () => new Map());
    expect(none[0].claimedAt).toBe(NOW + 60_000);
    expect(none[0].claimedBy).toBeUndefined();
    expect(JSON.stringify(none)).not.toContain(FRIEND.wallet.slice(2));
  });
});

describe('a friend new to Hyperliquid', () => {
  async function made(s: ReturnType<typeof setup>) {
    await s.create(ME, 20);
    s.sent.length = 0;
  }
  it('mainnet: the relayer opens their account first (paying the fee), then the gift goes into trading', async () => {
    const s = setup({ exists: false, network: 'mainnet' });
    await made(s);
    expect(await relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).toEqual({ amount: '20000000', toTrading: true });
    expect(s.opened).toEqual([FRIEND.wallet]);
  });
  it('mainnet goes ahead (Circle credits new accounts), unreadable or not openable', async () => {
    for (const exists of [false, 'error'] as const) {
      const s = setup({ exists, canOpen: false, network: 'mainnet' });
      await made(s);
      expect(await relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).toMatchObject({ toTrading: true });
    }
  });
  it('a wrong link never opens an account (the relayer pays 1 USDC for each)', async () => {
    const s = setup({ exists: false, network: 'mainnet', refuse: refuseWith('claim', 'BadSignature') });
    await made(s);
    await expect(relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).rejects.toMatchObject({ status: 409 });
    expect(s.opened).toEqual([]);
  });
});

describe('testnet: Circle only pays accounts that exist on mainnet (gifts 1 and 2 were lost to it)', () => {
  async function made(s: ReturnType<typeof setup>) {
    await s.create(ME, 20);
    s.sent.length = 0;
  }
  it('a friend without a mainnet account gets the gift in their HyperEVM wallet; no account is opened', async () => {
    const s = setup({ onMainnet: false });
    await made(s);
    expect(await relayClaim(FRIEND, { id: '1', signature: SIG, fallback: SIG2 }, s.deps)).toEqual({ amount: '20000000', toTrading: false });
    expect(s.sent).toEqual([{ functionName: 'claim', args: [1n, FRIEND.wallet, false, SIG2] }]);
    expect(s.opened).toEqual([]);
  });
  it('without the fallback signature nothing moves (the gift waits)', async () => {
    const s = setup({ onMainnet: false });
    await made(s);
    await expect(relayClaim(FRIEND, { id: '1', signature: SIG }, s.deps)).rejects.toMatchObject({ status: 503 });
    expect(s.sent).toEqual([]);
  });
  it('Move to trading balance and returns wait too (the money stays where it is)', async () => {
    const s = setup({ onMainnet: false });
    await expect(relayMove(ME, { amount: '5000000', salt: `0x${'ab'.repeat(32)}`, signature: SIG, ...s.window }, s.deps)).rejects.toMatchObject({ status: 503 });
    await made(s);
    s.setNow(NOW + 7 * 86_400_000);
    await expect(relayReturn(ME, '1', s.deps)).rejects.toMatchObject({ status: 503 });
    expect(await returnExpiredGifts(s.deps, 10, () => undefined)).toBe(0);
    expect(s.sent).toEqual([]);
    expect(s.gifts.get(1n)?.state).toBe('open');
  });
  it('a friend with a mainnet account: into trading as usual', async () => {
    const s = setup();
    await made(s);
    expect(await relayClaim(FRIEND, { id: '1', signature: SIG, fallback: SIG2 }, s.deps)).toMatchObject({ toTrading: true });
  });
});

describe('return', () => {
  it('the giver, after 7 days, into trading; others and early asks refused', async () => {
    const s = setup();
    await s.create(ME, 20);
    s.sent.length = 0;
    await expect(relayReturn(ME, '1', s.deps)).rejects.toMatchObject({ status: 409 });
    s.setNow(NOW + 7 * 86_400_000);
    await expect(relayReturn({ wallet: FRIEND.wallet, account: ACCOUNT }, '1', s.deps)).rejects.toMatchObject({ status: 403 });
    expect(await relayReturn(ME, '1', s.deps)).toEqual({ amount: '20000000' });
    expect(s.sent).toEqual([{ functionName: 'takeBack', args: [1n, true] }]);
    expect(s.store.rows.get('testnet:1')?.state).toBe('returned');
  });
  it('the worker returns expired gifts, marks done ones from the chain, and defers a failing one', async () => {
    const s = setup({ refuse: refuseWith('takeBack', 'DepositFailed', false, (call) => call.args[0] === 2n) });
    for (const key of ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', '0x3333333333333333333333333333333333333333']) await s.create(ME, 10, key);
    s.gifts.get(3n)!.state = 'claimed';
    s.sent.length = 0;
    const lines: string[] = [];
    expect(await returnExpiredGifts(s.deps, 10, (l) => lines.push(l))).toBe(0); // nothing expired yet
    s.setNow(NOW + 8 * 86_400_000);
    expect(await returnExpiredGifts(s.deps, 10, (l) => lines.push(l))).toBe(1);
    expect(s.sent).toEqual([{ functionName: 'takeBack', args: [1n, true] }]);
    expect(s.store.rows.get('testnet:1')?.state).toBe('returned');
    expect(s.store.rows.get('testnet:2')?.state).toBe('open');
    expect(s.store.rows.get('testnet:3')?.state).toBe('claimed');
    expect(lines.some((l) => l.includes('gift 2: DepositFailed'))).toBe(true);
    // Deferred: the next tick leaves gift 2 alone for an hour.
    expect(await s.store.listExpiredOpen('testnet', NOW + 8 * 86_400_000 + 60_000, 10)).toEqual([]);
    expect((await s.store.listExpiredOpen('testnet', NOW + 8 * 86_400_000 + 3_700_000, 10)).map((r) => r.id)).toEqual(['2']);
  });
});

describe('move to trading', () => {
  const salt = `0x${'07'.repeat(32)}`;
  it('sends the owner\'s own signed move; bounds, contract wallets and the daily limit hold', async () => {
    const s = setup();
    expect(await relayMove(ME, { amount: '3500000', salt, signature: SIG, ...s.window }, s.deps)).toEqual({ amount: '3500000' });
    expect(s.sent).toEqual([{ functionName: 'moveToTrading', args: [WALLET, 3_500_000n, 0n, BigInt(s.window.validBefore), salt, SIG] }]);
    await expect(relayMove(ME, { amount: '9999', salt, signature: SIG, ...s.window }, s.deps)).rejects.toMatchObject({ status: 400 });
    await expect(relayMove(ME, { amount: '3500000', salt: '0x12', signature: SIG, ...s.window }, s.deps)).rejects.toMatchObject({ status: 400 });
    const limited = setup({ allow: false });
    await expect(relayMove(ME, { amount: '3500000', salt, signature: SIG, ...limited.window }, limited.deps)).rejects.toMatchObject({ status: 429 });
    const code = setup({ code: true });
    await expect(relayMove(ME, { amount: '3500000', salt, signature: SIG, ...code.window }, code.deps)).rejects.toMatchObject({ status: 403 });
  });
});
