import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { verifyMessage } from 'viem';
import { handleUpdate, linkChat, linkMessage, linkPreview, memoryTelegramStore, telegramAlert, webhookSecretOk, type TelegramDeps } from '../src/server/markets-telegram';

const account = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const address = account.address.toLowerCase();

function setup() {
  const sent: Array<{ chatId: string; text: string; buttons?: Array<{ text: string; url: string }> }> = [];
  let now = 1_000_000;
  const deps: TelegramDeps = {
    store: memoryTelegramStore(), appUrl: 'https://app.arcto.test', now: () => now, newCode: () => 'CODE123456',
    send: async (chatId, text, buttons) => { sent.push({ chatId, text, buttons }); return true; },
    verify: (a, message, signature) => verifyMessage({ address: a, message, signature }),
  };
  return { deps, sent, later: (ms: number) => { now += ms; } };
}
const msg = (text: string, type = 'private') => ({ message: { chat: { id: 42, type, username: 'bob_t' }, text } });

describe('telegram v2', () => {
  it('checks the webhook secret', () => {
    expect(webhookSecretOk('abc', 'abc')).toBe(true);
    expect(webhookSecretOk('abd', 'abc')).toBe(false);
    expect(webhookSecretOk(null, 'abc')).toBe(false);
    expect(webhookSecretOk('abc', '')).toBe(false);
  });
  it('/start → link with a signed message → alerts arrive; /stop unlinks', async () => {
    const { deps, sent } = setup();
    await handleUpdate(msg('/start', 'group'), deps);
    expect(sent).toEqual([]);
    await handleUpdate(msg('/start'), deps);
    expect(sent[0].buttons?.[0].url).toBe('https://app.arcto.test/automate?tab=alerts&tg=CODE123456');
    const signature = await account.signMessage({ message: linkMessage('CODE123456', address, '@bob_t') });
    await expect(linkChat(address, { code: 'CODE123456', signature: await account.signMessage({ message: 'other' }) }, deps)).rejects.toMatchObject({ status: 403 });
    await linkChat(address, { code: 'CODE123456', signature }, deps);
    await expect(linkChat(address, { code: 'CODE123456', signature }, deps)).rejects.toMatchObject({ status: 410 });
    expect(await telegramAlert(address, { title: 'BTC crossed 90,000', body: 'Now 90,120', url: '/calls?market=BTC', actions: [{ title: 'Up', url: '/calls?market=BTC&side=up' }] }, deps)).toBe(true);
    expect(sent.at(-1)).toMatchObject({ chatId: '42', buttons: [{ text: 'Up', url: 'https://app.arcto.test/calls?market=BTC&side=up' }] });
    await handleUpdate(msg('/stop'), deps);
    expect(await telegramAlert(address, { title: 't', body: 'b', url: '/ping' }, deps)).toBe(false);
  });
  it('shows which chat a code links, and the signature must name it', async () => {
    const { deps } = setup();
    await handleUpdate(msg('/start'), deps);
    expect(await linkPreview(address, 'CODE123456', deps)).toEqual({ chat: '@bob_t', message: linkMessage('CODE123456', address, '@bob_t') });
    const wrongChat = await account.signMessage({ message: linkMessage('CODE123456', address, '@someone_else') });
    await expect(linkChat(address, { code: 'CODE123456', signature: wrongChat }, deps)).rejects.toMatchObject({ status: 403 });
    // A refused signature leaves the code usable.
    await linkChat(address, { code: 'CODE123456', signature: await account.signMessage({ message: linkMessage('CODE123456', address, '@bob_t') }) }, deps);
  });
  it('codes expire after 10 minutes', async () => {
    const { deps, later } = setup();
    await handleUpdate(msg('/start'), deps);
    later(11 * 60_000);
    const signature = await account.signMessage({ message: linkMessage('CODE123456', address, '@bob_t') });
    await expect(linkChat(address, { code: 'CODE123456', signature }, deps)).rejects.toMatchObject({ status: 410 });
  });
});
