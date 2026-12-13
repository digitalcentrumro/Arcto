# Contributing to Arcto

Thanks for helping. Arcto handles real money, so changes go through tests and review before they ship.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Security problems go through [SECURITY.md](SECURITY.md), never a public issue or pull request.
- Work against Hyperliquid's **testnet** (`PUBLIC_HL_TESTNET=true` in `.env.local`).

## Making a change

1. Fork, then branch from `main`.
2. Follow [AGENTS.md](AGENTS.md). The two rules that matter most:
   - **Everything is tested automatically.** A new feature or a behaviour change adds its cases to `e2e/catalog.mjs`
     and a test for each, in the same pull request. A bug fix adds a test that would have caught it.
   - **What users read matches the app.** A change to a flow, button, amount, limit, fee or timing updates its help
     page in `src/content/docs/`, the in-app helper text and the Assistant's knowledge (`src/lib/assistant/`) in the
     same pull request.
3. Run the checks:

   ```sh
   npx astro sync && npx tsc --noEmit -p .
   npm test
   npm run build
   ```

   For a change to one feature, also run `npm run test:app -- --feature <id> --linked`.
4. Open a pull request that says what changed and why, and how you tested it.

## License

By contributing, you agree that your contribution is licensed under the
[GNU Affero General Public License v3.0](LICENSE), the license of this project.
