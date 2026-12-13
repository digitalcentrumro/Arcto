import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  HL_ICONS_BASE, HL_NETWORKS, hlConnectSources, hlExplorerTxUrl, hlHttpTransportOptions, hlIsTestnet, hlNetwork, hlWsTransportOptions, isTestnetValue,
} from '../src/lib/markets/network';

describe('F11 testnet switch (lib/markets/network.ts)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is mainnet unless PUBLIC_HL_TESTNET is exactly true', () => {
    expect(hlNetwork({}).name).toBe('mainnet');
    for (const value of ['false', '', '1', 'yes', 'testnet', 'tru', undefined]) expect(hlNetwork({ PUBLIC_HL_TESTNET: value }).name).toBe('mainnet');
    for (const value of ['true', 'TRUE', ' true ']) expect(hlNetwork({ PUBLIC_HL_TESTNET: value }).name).toBe('testnet');
    expect(isTestnetValue('True')).toBe(true);
    expect(hlIsTestnet({ PUBLIC_HL_TESTNET: 'true' })).toBe(true);
  });

  it('mainnet keeps today’s hosts and signing flags', () => {
    const net = hlNetwork({});
    expect(net).toMatchObject({
      isTestnet: false, apiUrl: 'https://api.hyperliquid.xyz', infoUrl: 'https://api.hyperliquid.xyz/info',
      exchangeUrl: 'https://api.hyperliquid.xyz/exchange', wsUrl: 'wss://api.hyperliquid.xyz/ws', appUrl: 'https://app.hyperliquid.xyz',
      hyperliquidChain: 'Mainnet', l1Source: 'a', signatureChainId: '0xa4b1',
    });
    expect(hlExplorerTxUrl('0xabc', net)).toBe('https://app.hyperliquid.xyz/explorer/tx/0xabc');
    expect(hlHttpTransportOptions(net)).toEqual({ isTestnet: false, apiUrl: 'https://api.hyperliquid.xyz', rpcUrl: 'https://rpc.hyperliquid.xyz' });
  });

  it('testnet moves every host and both signing flags together', () => {
    const net = hlNetwork({ PUBLIC_HL_TESTNET: 'true' });
    expect(net).toMatchObject({
      isTestnet: true, apiUrl: 'https://api.hyperliquid-testnet.xyz', infoUrl: 'https://api.hyperliquid-testnet.xyz/info',
      wsUrl: 'wss://api.hyperliquid-testnet.xyz/ws', appUrl: 'https://app.hyperliquid-testnet.xyz',
      hyperliquidChain: 'Testnet', l1Source: 'b', signatureChainId: '0x66eee',
    });
    for (const url of [net.apiUrl, net.infoUrl, net.exchangeUrl, net.wsUrl, net.rpcUrl, net.appUrl]) expect(url).toContain('hyperliquid-testnet.xyz');
    expect(hlWsTransportOptions(net)).toEqual({ isTestnet: true, url: 'wss://api.hyperliquid-testnet.xyz/ws' });
    expect(hlConnectSources(net)).toEqual(['https://api.hyperliquid-testnet.xyz', 'wss://api.hyperliquid-testnet.xyz', 'https://rpc.hyperliquid-testnet.xyz', 'wss://rpc.hyperliquid-testnet.xyz']);
    expect(hlExplorerTxUrl('0xabc', net)).toBe('https://app.hyperliquid-testnet.xyz/explorer/tx/0xabc');
    // Icons are static images from the mainnet app on both networks.
    expect(HL_ICONS_BASE).toBe('https://app.hyperliquid.xyz/coins/');
  });

  it('matches the SDK’s own testnet hosts', async () => {
    const sdk = await import('@nktkas/hyperliquid');
    const http = new sdk.HttpTransport(hlHttpTransportOptions(HL_NETWORKS.testnet));
    expect(http.isTestnet).toBe(true);
    expect(String(http.apiUrl).replace(/\/$/, '')).toBe(HL_NETWORKS.testnet.apiUrl);
    const main = new sdk.HttpTransport(hlHttpTransportOptions(HL_NETWORKS.mainnet));
    const plain = new sdk.HttpTransport();
    expect(main.isTestnet).toBe(plain.isTestnet);
    expect(String(main.apiUrl)).toBe(String(plain.apiUrl));
  });

  it('reads the server process env when no env is passed', () => {
    vi.stubEnv('PUBLIC_HL_TESTNET', 'true');
    expect(hlNetwork().name).toBe('testnet');
    vi.stubEnv('PUBLIC_HL_TESTNET', 'false');
    expect(hlNetwork().name).toBe('mainnet');
  });

  it('lib/hyperliquid.ts takes every API host and the explorer from the switch', () => {
    const source = readFileSync(new URL('../src/lib/hyperliquid.ts', import.meta.url), 'utf8');
    expect(source).toContain('new HttpTransport(hlHttpTransportOptions(HL_NETWORK))');
    expect(source).not.toMatch(/new HttpTransport\(\)/);
    expect(source).not.toMatch(/['`]https:\/\/api\.hyperliquid\.xyz/);
    expect(source).not.toMatch(/['`]https:\/\/app\.hyperliquid\.xyz\/explorer/);
  });
});
