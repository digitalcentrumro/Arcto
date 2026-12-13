// Compiles contracts/TreatEscrow.sol with solc-js (devDependency, exact version) into contracts/build/TreatEscrow.json:
// { contract, solc, evmVersion, optimizer, sourceSha256, abi, bytecode, deployedBytecode }. The artifact is committed, so
// the app and the tests never compile at runtime. Test-only tokens (contracts/test/TreatMocks.sol) go to
// contracts/build/TreatMocks.json (used by tests/treat-escrow.test.ts only; never deployed). Run after any change to the .sol file:
//   node scripts/compile-treat.mjs          (writes the artifact)
//   node scripts/compile-treat.mjs --check  (exit 1 when the artifact is missing or older than the source)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(root, 'contracts', 'TreatEscrow.sol');
const OUT = join(root, 'contracts', 'build', 'TreatEscrow.json');
const MOCK_SOURCE = join(root, 'contracts', 'test', 'TreatMocks.sol');
const MOCK_OUT = join(root, 'contracts', 'build', 'TreatMocks.json');
// HyperEVM runs the Cancun hardfork without blobs (Hyperliquid docs, HyperEVM page).
const EVM_VERSION = 'cancun';
const OPTIMIZER = { enabled: true, runs: 200 };

const source = readFileSync(SOURCE, 'utf8');
// Line endings normalised: a Windows checkout (CRLF) must not make the committed artifact look stale.
const sha256 = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const sourceSha256 = sha256(source);
const mockSource = readFileSync(MOCK_SOURCE, 'utf8');
const mockSha256 = sha256(mockSource);

if (process.argv.includes('--check')) {
  const current = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
  const mocks = existsSync(MOCK_OUT) ? JSON.parse(readFileSync(MOCK_OUT, 'utf8')) : null;
  if (!current || current.sourceSha256 !== sourceSha256 || !mocks || mocks.sourceSha256 !== mockSha256) {
    console.error('contracts/build/TreatEscrow.json is out of date: run node scripts/compile-treat.mjs');
    process.exit(1);
  }
  console.log('TreatEscrow artifact matches the source.');
  process.exit(0);
}

const solc = require('solc');
const input = {
  language: 'Solidity',
  sources: { 'TreatEscrow.sol': { content: source }, 'TreatMocks.sol': { content: mockSource } },
  settings: {
    evmVersion: EVM_VERSION,
    optimizer: OPTIMIZER,
    // No metadata hash in the bytecode: the same source + settings always give the same bytes.
    metadata: { bytecodeHash: 'none' },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
  },
};
const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((entry) => entry.severity === 'error');
for (const entry of output.errors ?? []) console[entry.severity === 'error' ? 'error' : 'warn'](entry.formattedMessage);
if (errors.length) process.exit(1);

const built = output.contracts['TreatEscrow.sol'].TreatEscrow;
const artifact = {
  contract: 'TreatEscrow',
  solc: solc.version(),
  evmVersion: EVM_VERSION,
  optimizer: OPTIMIZER,
  sourceSha256,
  abi: built.abi,
  bytecode: `0x${built.evm.bytecode.object}`,
  deployedBytecode: `0x${built.evm.deployedBytecode.object}`,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(artifact, null, 2)}\n`);
const mock = output.contracts['TreatMocks.sol'].MockUSDC;
const cdw = output.contracts['TreatMocks.sol'].MockCDW;
writeFileSync(MOCK_OUT, `${JSON.stringify({
  contract: 'MockUSDC', testOnly: true, solc: artifact.solc, sourceSha256: mockSha256, abi: mock.abi, bytecode: `0x${mock.evm.bytecode.object}`,
  cdw: { contract: 'MockCDW', abi: cdw.abi, bytecode: `0x${cdw.evm.bytecode.object}` },
}, null, 2)}\n`);
console.log(`TreatEscrow compiled with solc ${artifact.solc}: ${(artifact.deployedBytecode.length - 2) / 2} bytes deployed, source sha256 ${sourceSha256}`);
