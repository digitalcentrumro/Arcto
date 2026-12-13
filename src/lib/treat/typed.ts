import { encodeAbiParameters, keccak256, toHex, type Hex } from 'viem';

/**
 * The EIP-712 messages behind gas-free gifts (TreatEscrow v2), shared by the browser, the server and the tests.
 *  - The giver signs USDC's ReceiveWithAuthorization (EIP-3009) to the escrow: USDC on HyperEVM is Circle's FiatToken
 *    v2.2, domain { name "USDC", version "2" } (read on-chain on testnet and mainnet, 7 Dec 2026).
 *  - The gift's one-time claim key signs Claim(id, recipient, toTrading) for the escrow (domain "Arcto Treat" v2).
 * The nonces mirror the contract's createNonce / moveNonce exactly, so the app never needs a round trip to read them.
 */
export const RECEIVE_TYPES = {
  ReceiveWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export const CLAIM_TYPES = {
  Claim: [
    { name: 'id', type: 'uint256' },
    { name: 'recipient', type: 'address' },
    { name: 'toTrading', type: 'bool' },
  ],
} as const;

export const USDC_DOMAIN = { name: 'USDC', version: '2' } as const;
export const ESCROW_DOMAIN = { name: 'Arcto Treat', version: '2' } as const;

const CREATE_TAG = keccak256(toHex('Arcto Treat create'));
const MOVE_TAG = keccak256(toHex('Arcto Treat move'));

/** TreatEscrow.createNonce(claimKey): keccak256(abi.encode(CREATE_TAG, escrow, claimKey)). */
export const createNonce = (escrow: Hex, claimKey: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }, { type: 'address' }], [CREATE_TAG, escrow, claimKey]));

/** TreatEscrow.moveNonce(salt): keccak256(abi.encode(MOVE_TAG, escrow, salt)). */
export const moveNonce = (escrow: Hex, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }, { type: 'bytes32' }], [MOVE_TAG, escrow, salt]));

/** How long a giver's signature stays usable: long enough for the relayer, short enough to be worthless later. */
export const AUTH_VALID_SECONDS = 30 * 60;
