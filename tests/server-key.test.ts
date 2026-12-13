import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { agentBaseName, autoAgentName, cleanLimits, isAutoAgentName, isBrowserAgentName, limitProblem, openAgentKey, sealAgentKey } from '../src/server/server-key';
import { browserAgentName, serverKeyMessage, serverKeyMessages } from '../src/lib/server-key-message';

const user = '0x1111111111111111111111111111111111111111';

describe('server key sealing', () => {
  const secret = randomBytes(32);
  const key = generatePrivateKey();
  const agent = privateKeyToAccount(key).address;

  it('opens what it sealed', () => {
    expect(openAgentKey(sealAgentKey(key, user, agent, secret), user, agent, secret)).toBe(key);
  });
  it('never stores the key in clear', () => {
    expect(JSON.stringify(sealAgentKey(key, user, agent, secret))).not.toContain(key.slice(2, 20));
  });
  it('refuses another user, another agent, another secret or a changed ciphertext', () => {
    const sealed = sealAgentKey(key, user, agent, secret);
    expect(() => openAgentKey(sealed, '0x2222222222222222222222222222222222222222', agent, secret)).toThrow();
    expect(() => openAgentKey(sealed, user, '0x3333333333333333333333333333333333333333', secret)).toThrow();
    expect(() => openAgentKey(sealed, user, agent, randomBytes(32))).toThrow();
    const ct = Buffer.from(sealed.ct, 'base64'); ct[0] ^= 1;
    expect(() => openAgentKey({ ...sealed, ct: ct.toString('base64') }, user, agent, secret)).toThrow();
  });
  it('matches addresses in any letter case', () => {
    expect(openAgentKey(sealAgentKey(key, user.toUpperCase().replace('0X', '0x'), agent, secret), user, agent.toLowerCase(), secret)).toBe(key);
  });
});

describe('server key limits', () => {
  const limits = { maxTradeUsd: 50, maxDayUsd: 200 };
  it('allows what fits', () => { expect(limitProblem(limits, 100, 50)).toBeNull(); });
  it('refuses a trade over the trade limit', () => { expect(limitProblem(limits, 0, 51)).toMatch(/per trade/); });
  it('refuses going over the day limit', () => { expect(limitProblem(limits, 180, 30)).toMatch(/per day/); });
  it('always allows actions that add nothing (cancels, closing orders)', () => { expect(limitProblem(limits, 500, 0)).toBeNull(); });
  it('cleans input', () => {
    expect(cleanLimits({ maxTradeUsd: 50, maxDayUsd: 250 })).toEqual({ maxTradeUsd: 50, maxDayUsd: 250 });
    expect(cleanLimits({ maxTradeUsd: 5, maxDayUsd: 250 })).toBeNull();
    expect(cleanLimits({ maxTradeUsd: 300, maxDayUsd: 250 })).toBeNull();
    expect(cleanLimits({ maxTradeUsd: 50, maxDayUsd: 30_000 })).toBeNull();
    expect(cleanLimits(null)).toBeNull();
  });
});

describe('server key names and proof message', () => {
  it('keeps the name within Hyperliquid’s 16 characters and strips the expiry', () => {
    const name = autoAgentName(1_767_225_600_000);
    expect(agentBaseName(name)).toBe('Arcto Auto');
    expect(agentBaseName(name).length).toBeLessThanOrEqual(16);
    expect(agentBaseName(browserAgentName(1_767_225_600_000))).toBe('Arcto');
    expect(agentBaseName('PicoSwap valid_until 123')).toBe('PicoSwap');
  });
  it('recognises our key names, and never mixes the browser key with the Auto key', () => {
    for (const name of ['Arcto valid_until 123', 'Arcto']) {
      expect(isBrowserAgentName(name)).toBe(true);
      expect(isAutoAgentName(name)).toBe(false);
    }
    for (const name of ['Arcto Auto valid_until 123', 'Arcto Auto']) {
      expect(isAutoAgentName(name)).toBe(true);
      expect(isBrowserAgentName(name)).toBe(false);
    }
    for (const name of ['', null, 'Arctos', 'PicoSwap', 'PicoSwap Auto', 'My Arcto', 'arcto']) {
      expect(isBrowserAgentName(name)).toBe(false);
      expect(isAutoAgentName(name)).toBe(false);
    }
  });
  it('names the action and limits in the signed message', () => {
    const time = '2026-12-05T12:00:00.000Z';
    expect(serverKeyMessage(user, { action: 'off' }, time)).toContain('Turn off');
    expect(serverKeyMessage(user, { action: 'limits', maxTradeUsd: 50, maxDayUsd: 250 }, time)).toContain('$50 a trade, $250 a day');
    expect(serverKeyMessage(user.toUpperCase().replace('0X', '0x'), { action: 'off' }, time)).toBe(serverKeyMessage(user, { action: 'off' }, time));
  });
  it('signs as Arcto and accepts only that text', () => {
    const time = '2026-12-05T12:00:00.000Z';
    const firstLine = (message: string) => message.split(/\r?\n/)[0];
    expect(firstLine(serverKeyMessage(user, { action: 'off' }, time))).toBe('Arcto Auto trading');
    expect(serverKeyMessages(user, { action: 'off' }, time).map(firstLine)).toEqual(['Arcto Auto trading']);
  });
});
