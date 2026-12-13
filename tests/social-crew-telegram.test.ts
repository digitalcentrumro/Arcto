import { describe, expect, it } from 'vitest';
import { memoryCrewStore, type Crew } from '../src/server/markets-crews';
import {
  ADMINS_ONLY, boardText, callKey, CODE_TTL_MS, crewCallsEngine, OTHER_CREW, postDelayMs, POST_DELAY_MIN_MS, POST_DELAY_SPREAD_MS, crewCodeValid, crewLinkCode, crewTelegramCode, crewTelegramStatus, crewTelegramUnlink,
  handleCrewGroupUpdate, memoryCrewTelegramStore, parseCrewLinkCode, type CrewCallsDeps, type CrewGroupDeps, type CrewTelegramAppDeps, type OpenRow,
} from '../src/server/social-crew-telegram';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';

const KEY = Buffer.alloc(32, 3);
const OWNER = '0x' + '0a'.repeat(20);
const PUB = '0x' + '0b'.repeat(20);
const PRIV = '0x' + '0c'.repeat(20);
const OUT = '0x' + '0d'.repeat(20);
const NOW = Date.UTC(2026, 11, 9, 12);
const CREW_ID = 'crew000000000001';

async function crewSetup() {
  const crews = memoryCrewStore();
  const crew: Crew = { id: CREW_ID, network: 'testnet', name: 'Night owls', owner: OWNER, invite: 'inv0000000000001', createdAt: 0 };
  await crews.create(crew, 'm1');
  await crews.addMember({ crewId: CREW_ID, address: PUB, memberId: 'm2', joinedAt: 1 });
  await crews.addMember({ crewId: CREW_ID, address: PRIV, memberId: 'm3', joinedAt: 2 });
  return { crews, crew, links: memoryCrewTelegramStore() };
}

describe('signed crew link code (pure)', () => {
  it('48 url-safe chars; valid only for this crew’s starter, within 10 minutes, with our key', () => {
    const { code, expiresAt } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce001' }, KEY);
    expect(code).toMatch(/^[A-Za-z0-9_-]{48}$/);
    expect(expiresAt).toBe(NOW + CODE_TTL_MS);
    const parsed = parseCrewLinkCode(code);
    expect(parsed).toMatchObject({ crewId: CREW_ID, nonce: 'nonce001' });
    expect(crewCodeValid(parsed, OWNER, NOW, KEY)).toBe(true);
    expect(crewCodeValid(parsed, PUB, NOW, KEY)).toBe(false);
    expect(crewCodeValid(parsed, OWNER, NOW + CODE_TTL_MS + 1_000, KEY)).toBe(false);
    expect(crewCodeValid(parsed, OWNER, NOW, Buffer.alloc(32, 4))).toBe(false);
    expect(crewCodeValid(parsed, OWNER, NOW, null)).toBe(false);
    expect(parseCrewLinkCode(`${code.slice(0, 47)}!`)).toBeNull();
    expect(() => crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'n1' }, null)).toThrow();
  });
});

describe('crew page side (app)', () => {
  const appDeps = async (extra: Partial<CrewTelegramAppDeps> = {}) => {
    const s = await crewSetup();
    let n = 0;
    const deps: CrewTelegramAppDeps = {
      crews: s.crews, links: s.links, network: 'testnet', now: () => NOW, key: () => KEY, nonce: () => `nonce${String(++n).padStart(3, '0')}`,
      botUsername: async () => 'ArctoBot', available: () => true, ...extra,
    };
    return { ...s, deps };
  };

  it('members see status; only the starter gets a code or unlinks; outsiders 404', async () => {
    const { deps, links } = await appDeps();
    expect(await crewTelegramStatus(PUB, CREW_ID, deps)).toEqual({ available: true, owner: false, linked: null, bot: 'ArctoBot' });
    await expect(crewTelegramStatus(OUT, CREW_ID, deps)).rejects.toMatchObject({ status: 404 });
    await expect(crewTelegramCode(PUB, CREW_ID, deps)).rejects.toMatchObject({ status: 403 });
    const made = await crewTelegramCode(OWNER, CREW_ID, deps);
    expect(made.command).toBe(`/link ${made.code}`);
    expect(made.addToGroup).toBe(`https://t.me/ArctoBot?startgroup=${made.code}`);
    await links.link({ crewId: CREW_ID, chatId: '-100', title: 'G', linkedAt: NOW });
    await expect(crewTelegramUnlink(PUB, CREW_ID, deps)).rejects.toMatchObject({ status: 403 });
    expect(await crewTelegramUnlink(OWNER, CREW_ID, deps)).toEqual({ ok: true });
    await expect(crewTelegramStatus(OWNER, 'bad', deps)).rejects.toMatchObject({ status: 404 });
  });

  it('no key or no bot → 503 (fail closed)', async () => {
    await expect(crewTelegramCode(OWNER, CREW_ID, (await appDeps({ key: () => null })).deps)).rejects.toMatchObject({ status: 503 });
    await expect(crewTelegramCode(OWNER, CREW_ID, (await appDeps({ available: () => false })).deps)).rejects.toMatchObject({ status: 503 });
  });
});

describe('group updates (bot)', () => {
  async function groupSetup(extra: Partial<CrewGroupDeps> = {}) {
    const s = await crewSetup();
    const sent: Array<{ chatId: string; text: string }> = [];
    const deps: CrewGroupDeps = {
      crews: s.crews, links: s.links, network: 'testnet', now: () => NOW, key: () => KEY, appUrl: 'https://app.test',
      send: async (chatId, text) => { sent.push({ chatId, text }); return true; },
      board: async () => [{ name: 'bob', pct: 12.34, calls: 3 }],
      allow: async () => true,
      isAdmin: async (_chat, user) => user === '777',
      ...extra,
    };
    return { ...s, deps, sent };
  }
  const msg = (text: string, chatId = -100123, type = 'supergroup', from: number | null = 777) => ({ message: { chat: { id: chatId, type, title: 'Owls‮ chat' }, ...(from == null ? {} : { from: { id: from } }), text } });

  it('/link with the starter’s code links the group once; reused, forged or private-chat codes don’t', async () => {
    const { deps, links, sent } = await groupSetup();
    const { code } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce001' }, KEY);
    await handleCrewGroupUpdate(msg(`/link@ArctoBot ${code}`), deps);
    expect(await links.byCrew(CREW_ID)).toEqual({ crewId: CREW_ID, chatId: '-100123', title: 'Owls chat', linkedAt: NOW });
    expect(sent.at(-1)!.text).toMatch(/Linked to the crew Night owls/);
    // The same code again (another group) is refused: one use.
    await handleCrewGroupUpdate(msg(`/link ${code}`, -200), deps);
    expect(await links.byChat('-200')).toBeNull();
    expect(sent.at(-1)!.text).toMatch(/isn’t valid/);
    // A code signed for someone else as the starter.
    const forged = crewLinkCode({ crewId: CREW_ID, owner: PUB, now: NOW, nonce: 'nonce002' }, KEY).code;
    await handleCrewGroupUpdate(msg(`/start ${forged}`, -300), deps);
    expect(await links.byChat('-300')).toBeNull();
    // Private chats belong to the Ping bot: ignored here.
    const fresh = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce003' }, KEY).code;
    await handleCrewGroupUpdate(msg(`/link ${fresh}`, 42, 'private'), deps);
    expect(await links.byChat('42')).toBeNull();
  });

  it('/link: group admins only (an anonymous admin posting as the group counts); the code is not used up by a refusal', async () => {
    const { deps, links, sent } = await groupSetup();
    const { code } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce010' }, KEY);
    await handleCrewGroupUpdate(msg(`/link ${code}`, -100123, 'supergroup', 555), deps);
    expect(sent.at(-1)!.text).toBe(ADMINS_ONLY);
    await handleCrewGroupUpdate(msg(`/link ${code}`, -100123, 'supergroup', null), deps);
    expect(await links.byChat('-100123')).toBeNull();
    await handleCrewGroupUpdate(msg(`/link ${code}`, -100123, 'supergroup', 777), { ...deps, isAdmin: async () => { throw new Error('telegram down'); } });
    expect(await links.byChat('-100123')).toBeNull();
    const anonymous = { message: { chat: { id: -100123, type: 'supergroup', title: 'Owls' }, from: { id: 1087968824 }, sender_chat: { id: -100123 }, text: `/link ${code}` } };
    await handleCrewGroupUpdate(anonymous, deps);
    expect((await links.byChat('-100123'))?.crewId).toBe(CREW_ID);
    // A channel posting into the group (sender_chat ≠ the group) is not an admin.
    const { code: code2 } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce011' }, KEY);
    await handleCrewGroupUpdate({ message: { chat: { id: -500, type: 'supergroup', title: 'X' }, from: { id: 1 }, sender_chat: { id: -999 }, text: `/link ${code2}` } }, deps);
    expect(await links.byChat('-500')).toBeNull();
  });

  it('/link: a group linked to another crew is refused, not taken over', async () => {
    const { deps, links, sent, crews } = await groupSetup();
    const OTHER_ID = 'crew000000000002';
    await crews.create({ id: OTHER_ID, network: 'testnet', name: 'Larks', owner: PUB, invite: 'inv0000000000002', createdAt: 0 }, 'm9');
    await links.link({ crewId: OTHER_ID, chatId: '-100123', title: 'Larks', linkedAt: NOW - 1 });
    const { code } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce020' }, KEY);
    await handleCrewGroupUpdate(msg(`/link ${code}`), deps);
    expect(sent.at(-1)!.text).toBe(OTHER_CREW);
    expect((await links.byChat('-100123'))?.crewId).toBe(OTHER_ID);
    expect(await links.byCrew(CREW_ID)).toBeNull();
    // The store refuses too (a race past the check).
    expect(await links.link({ crewId: CREW_ID, chatId: '-100123', title: 'G', linkedAt: NOW })).toBe(false);
    // Once the other crew unlinks, the same (unused) code links it.
    await links.unlinkCrew(OTHER_ID);
    await handleCrewGroupUpdate(msg(`/link ${code}`), deps);
    expect((await links.byChat('-100123'))?.crewId).toBe(CREW_ID);
    // Re-linking the crew's own group is fine; moving the crew to another group lets the old one go.
    const { code: again } = crewLinkCode({ crewId: CREW_ID, owner: OWNER, now: NOW, nonce: 'nonce021' }, KEY);
    await handleCrewGroupUpdate(msg(`/link ${again}`, -777), deps);
    expect((await links.byCrew(CREW_ID))?.chatId).toBe('-777');
    expect(await links.byChat('-100123')).toBeNull();
  });

  it('/board answers with public results; unlinked groups are told; removing the bot unlinks', async () => {
    const { deps, links, sent } = await groupSetup();
    await handleCrewGroupUpdate(msg('/board'), deps);
    expect(sent.at(-1)!.text).toMatch(/isn’t linked/);
    await links.link({ crewId: CREW_ID, chatId: '-100123', title: 'G', linkedAt: NOW });
    await handleCrewGroupUpdate(msg('/board'), deps);
    expect(sent.at(-1)!.text).toBe('This week · Night owls\n1. @bob +12.3% · 3 trades');
    await handleCrewGroupUpdate({ my_chat_member: { chat: { id: -100123, type: 'supergroup' }, new_chat_member: { status: 'kicked' } } }, deps);
    expect(await links.byCrew(CREW_ID)).toBeNull();
  });

  it('rate-limited replies stay silent; other text is ignored', async () => {
    const { deps, sent } = await groupSetup({ allow: async () => false });
    await handleCrewGroupUpdate(msg('/help'), deps);
    await handleCrewGroupUpdate(msg('gm everyone'), { ...deps, allow: async () => true });
    expect(sent).toEqual([]);
  });

  it('board text', () => {
    expect(boardText('X', [])).toBe('This week · X\nNo public results yet.');
    expect(boardText('X', [{ name: 'a', pct: -2, calls: 1 }])).toBe('This week · X\n1. @a -2.0% · 1 trade');
  });
});

describe('crew calls → the group (worker)', () => {
  async function engineSetup(extra: Partial<CrewCallsDeps> = {}) {
    const s = await crewSetup();
    await s.links.link({ crewId: CREW_ID, chatId: '-100', title: 'G', linkedAt: NOW - 3_600_000 });
    const rows = new Map<string, OpenRow[]>([
      [PUB, [{ coin: 'BTC', mode: 'calls', groupId: 'g1', openedAt: NOW - 25 * 60_000 }, { coin: 'ETH', mode: 'other', openedAt: NOW - 25 * 60_000 }, { coin: 'SOL', mode: 'calls', openedAt: NOW - 7_200_000 }]],
      [PRIV, [{ coin: 'BTC', mode: 'calls', openedAt: NOW - 25 * 60_000 }]],
    ]);
    const sent: Array<{ chatId: string; text: string; url: string }> = [];
    const tails: string[] = [];
    const deps: CrewCallsDeps = {
      crews: s.crews, links: s.links, network: 'testnet', appUrl: 'https://app.test',
      publicNames: async (accounts) => new Map(accounts.filter((a) => a === PUB).map((a) => [a, 'bob'])),
      walletsOf: async (a) => [a],
      openRows: async (w) => rows.get(w) ?? [],
      tail: async (sharer, name, leg) => { tails.push(`${sharer}|${name}|${leg.coin}|${leg.side}|${leg.entry}|${leg.leverage}`); return `/trade?market=${leg.coin}&tail=t.s`; },
      send: async (chatId, text, buttons) => { sent.push({ chatId, text, url: buttons![0].url }); return true; },
      allow: async () => true,
      ...extra,
    };
    return { ...s, deps, sent, tails, rows };
  }
  const ctx = (budget = 600): EngineContext => ({
    network: 'testnet', now: NOW, mids: new Map(), budget: new WeightBudget(budget), canTrade: false,
    info: async (body: Record<string, unknown>) => ({ assetPositions: body.user === PUB ? [{ position: { coin: 'BTC', szi: '-0.1', entryPx: '97123.4', leverage: { value: 5 } } }] : [] }) as never,
  });

  it('posts each new call of PUBLIC members once, with a Tail link; never private members, other trades or old ones', async () => {
    const { deps, sent, tails } = await engineSetup();
    const engine = crewCallsEngine(deps);
    expect(await engine.dexes(NOW)).toEqual([]);
    await engine.tick(ctx());
    expect(sent).toEqual([{ chatId: '-100', text: '@bob opened BTC Down · 5×', url: 'https://app.test/trade?market=BTC&tail=t.s' }]);
    expect(tails).toEqual([`${PUB}|bob|BTC|down|97100|5`]);
    await engine.tick(ctx());
    expect(sent.length).toBe(1);
    expect(sent[0].text).not.toMatch(/\$|0x/);
  });

  it('a failed send is retried next tick; rate limit and weight budget stop posting', async () => {
    let ok = false;
    const s1 = await engineSetup({ send: async () => ok });
    const engine = crewCallsEngine(s1.deps);
    await engine.tick(ctx());
    expect(await s1.links.posted(CREW_ID, callKey(PUB, s1.rows.get(PUB)![0]))).toBe(false);
    ok = true;
    expect((await engine.tick(ctx())).acted).toBe(1);

    const s2 = await engineSetup({ allow: async () => false });
    await crewCallsEngine(s2.deps).tick(ctx());
    expect(s2.sent).toEqual([]);
    const s3 = await engineSetup();
    await crewCallsEngine(s3.deps).tick(ctx(1));
    expect(s3.sent).toEqual([]);
  });

  it('posts wait a random 10–20 minutes after the call opened; the Tail entry is rounded to 3 digits', async () => {
    const s = await engineSetup({ delayMs: () => 15 * 60_000 });
    s.rows.set(PUB, [{ coin: 'BTC', mode: 'calls', openedAt: NOW - 14 * 60_000 }]);
    const engine = crewCallsEngine(s.deps);
    await engine.tick(ctx());
    expect(s.sent).toEqual([]);
    s.rows.set(PUB, [{ coin: 'BTC', mode: 'calls', openedAt: NOW - 16 * 60_000 }]);
    await engine.tick(ctx());
    expect(s.sent).toHaveLength(1);
    expect(s.tails).toEqual([`${PUB}|bob|BTC|down|97100|5`]);
    // The default delay: inside 10–20 minutes, the same for a call every time, different across calls.
    const delays = Array.from({ length: 200 }, (_, i) => postDelayMs(`call-${i}`));
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(POST_DELAY_MIN_MS);
    expect(Math.max(...delays)).toBeLessThan(POST_DELAY_MIN_MS + POST_DELAY_SPREAD_MS);
    expect(new Set(delays).size).toBeGreaterThan(150);
    expect(postDelayMs('call-1')).toBe(postDelayMs('call-1'));
    expect(POST_DELAY_MIN_MS).toBe(10 * 60_000);
    expect(POST_DELAY_SPREAD_MS).toBe(10 * 60_000);
  });

  it('a crew that is gone is unlinked; a call not filled yet waits', async () => {
    const s = await engineSetup();
    await s.crews.remove(CREW_ID);
    await crewCallsEngine(s.deps).tick(ctx());
    expect(await s.links.byCrew(CREW_ID)).toBeNull();
    const s2 = await engineSetup();
    s2.rows.set(PUB, [{ coin: 'ETH', mode: 'calls', openedAt: NOW - 25 * 60_000 }]);
    await crewCallsEngine(s2.deps).tick(ctx());
    expect(s2.sent).toEqual([]);
  });
});
