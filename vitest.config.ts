import { defineConfig } from 'vitest/config';

// Unit tests live in tests/; Playwright end-to-end specs in e2e/ run with `npm run test:e2e`.
// tsconfig keeps JSX as written (Astro compiles it); tests that render React components (tests/ui-kit.test.ts) need it
// compiled with React's automatic runtime.
// Times are formatted in the reader's zone (src/lib/time.ts): unit tests run in UTC, wherever the machine is, so a
// test's expected text never depends on where it runs (a test that wants another zone passes `zone`).
process.env.TZ = 'UTC';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20_000 },
});
