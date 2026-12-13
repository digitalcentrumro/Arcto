import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex, decodeErrorResult, decodeFunctionResult, encodeDeployData, encodeFunctionData, hexToBytes, parseSignature, serializeSignature, type Abi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { RECEIVE_TYPES, CLAIM_TYPES, createNonce as appCreateNonce, moveNonce as appMoveNonce } from '../src/lib/treat/typed';

/**
 * TreatEscrow v2 on a local EVM (@ethereumjs/vm, Cancun): every way money can move, and every way it must not.
 * Uses contracts/build/*.json (node scripts/compile-treat.mjs; --check keeps them current). The USDC and Circle
 * CoreDepositWallet stand-ins are contracts/test/TreatMocks.sol.
 */
const vmRequire = createRequire(join(process.cwd(), 'node_modules/@ethereumjs/vm/package.json'));
const { createVM } = vmRequire('@ethereumjs/vm');
const { Address } = vmRequire('@ethereumjs/util');
const blockRequire = createRequire(join(process.cwd(), 'node_modules/@ethereumjs/block/package.json'));
const { createBlock } = blockRequire('@ethereumjs/block');

const ESCROW = JSON.parse(readFileSync('contracts/build/TreatEscrow.json', 'utf8')) as { abi: Abi; bytecode: Hex };
const MOCK = JSON.parse(readFileSync('contracts/build/TreatMocks.json', 'utf8')) as { abi: Abi; bytecode: Hex; cdw: { abi: Abi; bytecode: Hex } };
const ALL_ABI = [...ESCROW.abi, ...MOCK.abi, ...MOCK.cdw.abi] as Abi;
const DAY = 86_400n;
const T0 = 1_800_000_000n;
const USD = (n: number) => BigInt(Math.round(n * 1_000_000));
const ZERO = '0x0000000000000000000000000000000000000000' as const;

const giverKey = privateKeyToAccount('0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba');
const GIVER = giverKey.address.toLowerCase() as Hex;
const FRIEND = '0x2000000000000000000000000000000000000002' as const;
const OTHER = '0x3000000000000000000000000000000000000003' as const;
const RELAYER = '0x4000000000000000000000000000000000000004' as const;
const claimKey = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const wrongKey = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');

type Call = { ok: boolean; ret: Hex; error?: string };
let vm: any;
let now = T0;
let escrow: Hex;
let usdc: Hex;
let cdw: Hex;
let chainId: bigint;

const addr = (hex: string) => new Address(hexToBytes(hex as Hex));
async function run(from: string, to: Hex | null, data: Hex, value = 0n): Promise<Call & { created?: Hex }> {
  const block = createBlock({ header: { timestamp: now, number: 1n, gasLimit: 30_000_000n } }, { common: vm.common });
  const result = await vm.evm.runCall({ caller: addr(from), ...(to ? { to: addr(to) } : {}), data: hexToBytes(data), value, gasLimit: 10_000_000n, block, skipBalance: true });
  const ret = bytesToHex(result.execResult.returnValue) as Hex;
  const ok = !result.execResult.exceptionError;
  let error: string | undefined;
  if (!ok) {
    try {
      const decoded = decodeErrorResult({ abi: ALL_ABI, data: ret });
      error = decoded.errorName === 'Error' ? String(decoded.args?.[0]) : decoded.errorName;
    } catch { error = ret === '0x' ? 'revert' : ret.slice(0, 10); }
  }
  return { ok, ret, error, created: result.createdAddress ? (result.createdAddress.toString() as Hex) : undefined };
}
const write = (from: string, to: Hex, abi: Abi, functionName: string, args: unknown[] = [], value = 0n) => run(from, to, encodeFunctionData({ abi, functionName, args } as any), value);
async function read<T>(to: Hex, abi: Abi, functionName: string, args: unknown[] = []): Promise<T> {
  const r = await write(OTHER, to, abi, functionName, args);
  expect(r.ok, `${functionName} read`).toBe(true);
  return decodeFunctionResult({ abi, functionName, data: r.ret } as any) as T;
}
const balance = (who: string) => read<bigint>(usdc, MOCK.abi, 'balanceOf', [who]);
const credited = (who: string) => read<bigint>(cdw, MOCK.cdw.abi, 'credited', [who, 0]);
const deploy = (abi: Abi, bytecode: Hex, args: unknown[] = []) => run(OTHER, null, encodeDeployData({ abi, bytecode, args } as any));
const giftState = async (id: bigint) => (await read<[Hex, bigint, Hex, bigint, number]>(escrow, ESCROW.abi, 'gifts', [id]))[4];

async function signClaim(id: bigint, recipient: string, toTrading = true, key = claimKey) {
  return key.signTypedData({
    domain: { name: 'Arcto Treat', version: '2', chainId: Number(chainId), verifyingContract: escrow },
    types: CLAIM_TYPES, primaryType: 'Claim', message: { id, recipient: recipient as Hex, toTrading },
  });
}
/** The giver's USDC ReceiveWithAuthorization to the escrow (what the app asks the giver's wallet to sign). */
async function signReceive(amount: bigint, nonce: Hex, opts: { validAfter?: bigint; validBefore?: bigint; signer?: typeof giverKey; to?: Hex } = {}) {
  const validAfter = opts.validAfter ?? 0n;
  const validBefore = opts.validBefore ?? now + 3_600n;
  const signature = await (opts.signer ?? giverKey).signTypedData({
    domain: { name: 'USDC', version: '2', chainId: Number(chainId), verifyingContract: usdc },
    types: RECEIVE_TYPES, primaryType: 'ReceiveWithAuthorization',
    message: { from: GIVER, to: opts.to ?? escrow, value: amount, validAfter, validBefore, nonce },
  });
  return { validAfter, validBefore, signature };
}
const createNonce = (key: string) => read<Hex>(escrow, ESCROW.abi, 'createNonce', [key]);
const moveNonce = (salt: Hex) => read<Hex>(escrow, ESCROW.abi, 'moveNonce', [salt]);

/** Gasless create: the giver signs, the relayer sends. */
async function createSigned(amount = USD(20), key = claimKey.address as string, sender: string = RELAYER) {
  const auth = await signReceive(amount, await createNonce(key));
  return write(sender, escrow, ESCROW.abi, 'createWithAuthorization', [GIVER, amount, key, auth.validAfter, auth.validBefore, auth.signature]);
}
/** v1-style create: approve + create, the giver's own gas. */
async function createDirect(amount = USD(20), key = claimKey.address as string) {
  await write(GIVER, usdc, MOCK.abi, 'approve', [escrow, amount]);
  return write(GIVER, escrow, ESCROW.abi, 'create', [amount, key]);
}

beforeEach(async () => {
  vm = await createVM();
  chainId = BigInt(vm.common.chainId());
  now = T0;
  const token = await deploy(MOCK.abi, MOCK.bytecode);
  expect(token.ok).toBe(true);
  usdc = token.created!;
  const wallet = await deploy(MOCK.cdw.abi, MOCK.cdw.bytecode, [usdc]);
  expect(wallet.ok).toBe(true);
  cdw = wallet.created!;
  const made = await deploy(ESCROW.abi, ESCROW.bytecode, [usdc, cdw]);
  expect(made.ok, made.error).toBe(true);
  escrow = made.created!;
  await write(OTHER, usdc, MOCK.abi, 'mint', [GIVER, USD(1_000)]);
});

describe('constructor', () => {
  it('refuses a non-contract token, a token without 6 decimals', async () => {
    expect((await deploy(ESCROW.abi, ESCROW.bytecode, [OTHER, cdw])).error).toBe('BadToken');
    await write(OTHER, usdc, MOCK.abi, 'setDecimals', [18]);
    expect((await deploy(ESCROW.abi, ESCROW.bytecode, [usdc, cdw])).error).toBe('BadToken');
  });
  it('refuses a deposit wallet that is not a contract or is for another token', async () => {
    expect((await deploy(ESCROW.abi, ESCROW.bytecode, [usdc, OTHER])).error).toBe('BadDepositWallet');
    await write(OTHER, cdw, MOCK.cdw.abi, 'setToken', [OTHER]);
    expect((await deploy(ESCROW.abi, ESCROW.bytecode, [usdc, cdw])).error).toBe('BadDepositWallet');
  });
  it('the app computes the same nonces as the contract (lib/treat/typed.ts)', async () => {
    expect(await createNonce(claimKey.address)).toBe(appCreateNonce(escrow, claimKey.address));
    const salt = `0x${'ab'.repeat(32)}` as Hex;
    expect(await moveNonce(salt)).toBe(appMoveNonce(escrow, salt));
  });
  it('pins the token and deposit wallet', async () => {
    expect((await read<Hex>(escrow, ESCROW.abi, 'token')).toLowerCase()).toBe(usdc.toLowerCase());
    expect((await read<Hex>(escrow, ESCROW.abi, 'depositWallet')).toLowerCase()).toBe(cdw.toLowerCase());
  });
});

describe('createWithAuthorization (gasless for the giver)', () => {
  it('anyone sends it; the gift is the signer\'s, with a 7-day expiry', async () => {
    const r = await createSigned(USD(20));
    expect(r.ok, r.error).toBe(true);
    const gift = await read<[Hex, bigint, Hex, bigint, number]>(escrow, ESCROW.abi, 'gifts', [1n]);
    expect(gift[0].toLowerCase()).toBe(GIVER);
    expect(gift[1]).toBe(USD(20));
    expect(gift[2]).toBe(claimKey.address);
    expect(gift[3]).toBe(T0 + 7n * DAY);
    expect(gift[4]).toBe(1);
    expect(await balance(escrow)).toBe(USD(20));
    expect(await balance(GIVER)).toBe(USD(980));
  });
  it('a copier cannot swap in their own claim key, giver, amount or window', async () => {
    const amount = USD(20);
    const auth = await signReceive(amount, await createNonce(claimKey.address));
    const call = (giver: string, value: bigint, key: string, after = auth.validAfter, before = auth.validBefore) =>
      write(OTHER, escrow, ESCROW.abi, 'createWithAuthorization', [giver, value, key, after, before, auth.signature]);
    expect((await call(GIVER, amount, wrongKey.address)).ok).toBe(false);
    expect((await call(OTHER, amount, claimKey.address)).ok).toBe(false);
    expect((await call(GIVER, USD(25), claimKey.address)).ok).toBe(false);
    expect((await call(GIVER, amount, claimKey.address, 0n, auth.validBefore + 1n)).ok).toBe(false);
    expect(await read<bigint>(escrow, ESCROW.abi, 'giftCount')).toBe(0n);
    expect((await call(GIVER, amount, claimKey.address)).ok).toBe(true);
  });
  it('a signature works once; outside its window it is refused', async () => {
    const auth = await signReceive(USD(20), await createNonce(claimKey.address));
    const args = [GIVER, USD(20), claimKey.address, auth.validAfter, auth.validBefore, auth.signature];
    expect((await write(RELAYER, escrow, ESCROW.abi, 'createWithAuthorization', args)).ok).toBe(true);
    expect((await write(RELAYER, escrow, ESCROW.abi, 'createWithAuthorization', args)).ok).toBe(false);
    const late = await signReceive(USD(10), await createNonce(wrongKey.address), { validBefore: now });
    expect((await write(RELAYER, escrow, ESCROW.abi, 'createWithAuthorization', [GIVER, USD(10), wrongKey.address, late.validAfter, late.validBefore, late.signature])).ok).toBe(false);
  });
  it('nobody else can submit the giver\'s pull to the escrow', async () => {
    const auth = await signReceive(USD(20), await createNonce(claimKey.address));
    // The token itself refuses: receiveWithAuthorization only from the payee (the escrow).
    const direct = await write(OTHER, usdc, MOCK.abi, 'receiveWithAuthorization', [GIVER, escrow, USD(20), auth.validAfter, auth.validBefore, await createNonce(claimKey.address), auth.signature]);
    expect(direct.ok).toBe(false);
  });
  it('a create signature cannot be used as a move, and a move signature cannot make a gift', async () => {
    const nonce = await createNonce(claimKey.address);
    const auth = await signReceive(USD(20), nonce);
    // moveToTrading derives its nonce from a salt in its own tag space: no salt reproduces the create nonce.
    expect((await write(OTHER, escrow, ESCROW.abi, 'moveToTrading', [GIVER, USD(20), auth.validAfter, auth.validBefore, nonce, auth.signature])).ok).toBe(false);
    const salt = `0x${'42'.repeat(32)}` as Hex;
    const move = await signReceive(USD(20), await moveNonce(salt));
    expect((await write(OTHER, escrow, ESCROW.abi, 'createWithAuthorization', [GIVER, USD(20), claimKey.address, move.validAfter, move.validBefore, move.signature])).ok).toBe(false);
    expect(await credited(GIVER)).toBe(0n);
    expect(await read<bigint>(escrow, ESCROW.abi, 'giftCount')).toBe(0n);
  });
  it('amount bounds and zero key, as create', async () => {
    for (const bad of [0n, USD(4.99), USD(50.01)]) expect((await createSigned(bad)).error).toBe('BadAmount');
    expect((await createSigned(USD(10), ZERO)).error).toBe('BadKey');
    expect((await createSigned(USD(5))).ok).toBe(true);
    expect((await createSigned(USD(50), wrongKey.address)).ok).toBe(true);
  });
  it('a token that moves less than signed is refused', async () => {
    await write(OTHER, usdc, MOCK.abi, 'setMode', [4]);
    expect((await createSigned(USD(20))).error).toBe('TransferFailed');
  });
});

describe('create (approve + create, the giver\'s own gas)', () => {
  it('amount bounds: $5 and $50 ok; 0, $4.99, $50.01 refused; zero key refused', async () => {
    for (const bad of [0n, USD(4.99), USD(50.01)]) expect((await createDirect(bad)).error).toBe('BadAmount');
    expect((await createDirect(USD(5))).ok).toBe(true);
    expect((await createDirect(USD(50))).ok).toBe(true);
    expect((await createDirect(USD(10), ZERO)).error).toBe('BadKey');
    expect(await read<bigint>(escrow, ESCROW.abi, 'giftCount')).toBe(2n);
    expect(await balance(escrow)).toBe(USD(55));
  });
  it('token answers: false, 2 and revert refused; no return value accepted; fee-on-transfer refused', async () => {
    for (const [mode, ok] of [[1, false], [5, false], [3, false], [2, true], [4, false]] as const) {
      await write(OTHER, usdc, MOCK.abi, 'setMode', [mode]);
      const r = await createDirect(USD(10));
      expect(r.ok, `mode ${mode}`).toBe(ok);
      if (!ok) expect(r.error, `mode ${mode}`).toBe('TransferFailed');
    }
  });
});

describe('claim', () => {
  beforeEach(async () => { expect((await createSigned(USD(20))).ok).toBe(true); });

  it('to trading: the friend\'s Hyperliquid balance is credited through the deposit wallet; nothing stays', async () => {
    const r = await write(RELAYER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND, true)]);
    expect(r.ok, r.error).toBe(true);
    expect(await credited(FRIEND)).toBe(USD(20));
    expect(await balance(cdw)).toBe(USD(20));
    expect(await balance(escrow)).toBe(0n);
    expect(await balance(FRIEND)).toBe(0n);
    expect(await read<bigint>(usdc, MOCK.abi, 'allowance', [escrow, cdw])).toBe(0n);
    expect(await giftState(1n)).toBe(2);
  });
  it('to the HyperEVM wallet: paid once; anyone may send it', async () => {
    const sig = await signClaim(1n, FRIEND, false);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, false, sig])).ok).toBe(true);
    expect(await balance(FRIEND)).toBe(USD(20));
    expect(await balance(escrow)).toBe(0n);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, false, sig])).error).toBe('NotOpen');
  });
  it('a copied signature cannot change the recipient or the way it is paid', async () => {
    const sig = await signClaim(1n, FRIEND, true);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, OTHER, true, sig])).error).toBe('BadSignature');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, false, sig])).error).toBe('BadSignature');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND, true, wrongKey)])).error).toBe('BadSignature');
    await createSigned(USD(10), wrongKey.address);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [2n, FRIEND, true, sig])).error).toBe('BadSignature');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, ZERO, true, sig])).error).toBe('BadRecipient');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, escrow, true, await signClaim(1n, escrow, true)])).error).toBe('BadRecipient');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, '0x1234'])).error).toBe('BadSignature');
  });
  it('high-s (malleable) twin and a bad v are refused', async () => {
    const sig = parseSignature(await signClaim(1n, FRIEND, true));
    const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
    const highS = serializeSignature({ r: sig.r, s: `0x${(N - BigInt(sig.s)).toString(16).padStart(64, '0')}`, v: sig.v === 27n ? 28n : 27n });
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, highS])).error).toBe('BadSignature');
    const badV = `${sig.r}${sig.s.slice(2)}1d` as Hex; // v = 29
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, badV])).error).toBe('BadSignature');
  });
  it('refused at and after expiry', async () => {
    now = T0 + 7n * DAY;
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND)])).error).toBe('Expired');
    now = T0 + 7n * DAY - 1n;
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND)])).ok).toBe(true);
  });
  it('a deposit wallet that fails, or pulls the wrong amount, undoes the whole claim', async () => {
    const sig = await signClaim(1n, FRIEND, true);
    for (const mode of [1, 2, 3]) {
      await write(OTHER, cdw, MOCK.cdw.abi, 'setMode', [mode]);
      expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, sig])).error, `cdw mode ${mode}`).toBe('DepositFailed');
      expect(await giftState(1n)).toBe(1);
      expect(await balance(escrow)).toBe(USD(20));
    }
    // The friend can still take it to their HyperEVM wallet (a separately signed choice).
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, false, await signClaim(1n, FRIEND, false)])).ok).toBe(true);
  });
});

describe('takeBack', () => {
  beforeEach(async () => { expect((await createSigned(USD(20))).ok).toBe(true); });

  it('to trading: anyone, only from expiry, only while open, always to the giver', async () => {
    now = T0 + 7n * DAY - 1n;
    expect((await write(RELAYER, escrow, ESCROW.abi, 'takeBack', [1n, true])).error).toBe('NotExpired');
    now = T0 + 7n * DAY;
    expect((await write(RELAYER, escrow, ESCROW.abi, 'takeBack', [1n, true])).ok).toBe(true);
    expect(await credited(GIVER)).toBe(USD(20));
    expect(await credited(RELAYER)).toBe(0n);
    expect(await balance(escrow)).toBe(0n);
    expect((await write(GIVER, escrow, ESCROW.abi, 'takeBack', [1n, true])).error).toBe('NotOpen');
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND)])).error).toBe('NotOpen');
  });
  it('to the HyperEVM wallet: the giver only', async () => {
    now = T0 + 7n * DAY;
    expect((await write(OTHER, escrow, ESCROW.abi, 'takeBack', [1n, false])).error).toBe('NotGiver');
    const before = await balance(GIVER);
    expect((await write(GIVER, escrow, ESCROW.abi, 'takeBack', [1n, false])).ok).toBe(true);
    expect(await balance(GIVER)).toBe(before + USD(20));
  });
  it('a failing deposit wallet undoes it; the giver can still take it to HyperEVM', async () => {
    now = T0 + 8n * DAY;
    await write(OTHER, cdw, MOCK.cdw.abi, 'setMode', [1]);
    expect((await write(RELAYER, escrow, ESCROW.abi, 'takeBack', [1n, true])).error).toBe('DepositFailed');
    expect(await giftState(1n)).toBe(1);
    expect((await write(GIVER, escrow, ESCROW.abi, 'takeBack', [1n, false])).ok).toBe(true);
  });
  it('a claimed gift cannot be taken back; unknown ids are not open', async () => {
    await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND)]);
    now = T0 + 8n * DAY;
    expect((await write(GIVER, escrow, ESCROW.abi, 'takeBack', [1n, false])).error).toBe('NotOpen');
    expect((await write(GIVER, escrow, ESCROW.abi, 'takeBack', [9n, true])).error).toBe('NotOpen');
  });
});

describe('moveToTrading (money a failed step left on HyperEVM)', () => {
  const salt = `0x${'07'.repeat(32)}` as Hex;
  it('moves the signer\'s own USDC to the signer\'s own trading balance; nothing stays', async () => {
    const auth = await signReceive(USD(3.5), await moveNonce(salt));
    const r = await write(RELAYER, escrow, ESCROW.abi, 'moveToTrading', [GIVER, USD(3.5), auth.validAfter, auth.validBefore, salt, auth.signature]);
    expect(r.ok, r.error).toBe(true);
    expect(await credited(GIVER)).toBe(USD(3.5));
    expect(await balance(escrow)).toBe(0n);
    expect(await balance(GIVER)).toBe(USD(996.5));
    // The same signature again: refused by the token (nonce used).
    expect((await write(RELAYER, escrow, ESCROW.abi, 'moveToTrading', [GIVER, USD(3.5), auth.validAfter, auth.validBefore, salt, auth.signature])).ok).toBe(false);
  });
  it('cannot be pointed at anyone else, a different amount or salt; zero refused', async () => {
    const auth = await signReceive(USD(3), await moveNonce(salt));
    const call = (owner: string, amount: bigint, s: Hex) => write(OTHER, escrow, ESCROW.abi, 'moveToTrading', [owner, amount, auth.validAfter, auth.validBefore, s, auth.signature]);
    expect((await call(OTHER, USD(3), salt)).ok).toBe(false);
    expect((await call(GIVER, USD(4), salt)).ok).toBe(false);
    expect((await call(GIVER, USD(3), `0x${'08'.repeat(32)}`)).ok).toBe(false);
    expect((await call(GIVER, 0n, salt)).error).toBe('BadAmount');
    expect(await credited(OTHER)).toBe(0n);
  });
  it('never touches gift money: a failing deposit undoes the move and gifts stay whole', async () => {
    expect((await createSigned(USD(20))).ok).toBe(true);
    await write(OTHER, cdw, MOCK.cdw.abi, 'setMode', [2]);
    const auth = await signReceive(USD(3), await moveNonce(salt));
    expect((await write(OTHER, escrow, ESCROW.abi, 'moveToTrading', [GIVER, USD(3), auth.validAfter, auth.validBefore, salt, auth.signature])).error).toBe('DepositFailed');
    expect(await balance(escrow)).toBe(USD(20));
  });
});

describe('nothing else moves money', () => {
  it('ETH sent is refused; unknown selectors revert', async () => {
    expect((await run(OTHER, escrow, '0x', 1n)).ok).toBe(false);
    expect((await run(OTHER, escrow, '0xdeadbeef')).ok).toBe(false);
  });
  it('re-entry from the token during a claim is locked; state stays consistent', async () => {
    expect((await createSigned(USD(20))).ok).toBe(true);
    const reenter = encodeFunctionData({ abi: ESCROW.abi, functionName: 'takeBack', args: [1n, true] } as any);
    now = T0 + DAY;
    await write(OTHER, usdc, MOCK.abi, 'setHook', [escrow, reenter]);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, false, await signClaim(1n, FRIEND, false)])).ok).toBe(true);
    expect(await read<boolean>(usdc, MOCK.abi, 'hookCalled')).toBe(true);
    expect(await read<boolean>(usdc, MOCK.abi, 'hookSucceeded')).toBe(false);
    const why = await read<Hex>(usdc, MOCK.abi, 'hookRevert');
    expect(decodeErrorResult({ abi: ESCROW.abi, data: why }).errorName).toBe('Locked');
    expect(await balance(FRIEND)).toBe(USD(20));
    expect(await balance(escrow)).toBe(0n);
    expect(await giftState(1n)).toBe(2);
  });
  it('re-entry during a deposit to trading is locked too', async () => {
    expect((await createSigned(USD(20))).ok).toBe(true);
    now = T0 + DAY;
    const reenter = encodeFunctionData({ abi: ESCROW.abi, functionName: 'claim', args: [1n, OTHER, false, '0x'] } as any);
    await write(OTHER, usdc, MOCK.abi, 'setHook', [escrow, reenter]);
    expect((await write(OTHER, escrow, ESCROW.abi, 'claim', [1n, FRIEND, true, await signClaim(1n, FRIEND, true)])).ok).toBe(true);
    const why = await read<Hex>(usdc, MOCK.abi, 'hookRevert');
    expect(decodeErrorResult({ abi: ESCROW.abi, data: why }).errorName).toBe('Locked');
    expect(await credited(FRIEND)).toBe(USD(20));
    expect(await balance(OTHER)).toBe(0n);
  });
});
