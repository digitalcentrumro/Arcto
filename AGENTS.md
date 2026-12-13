## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Testing: everything is tested automatically (owner rule, 8 Dec 2026: "0 manual testing")

The feature map is `e2e/catalog.mjs`: every feature, the features it touches, its unit tests and its cases (what the
user does, what must happen, what would break it, which automated test covers it). The runner is `npm run test:app`:

- `npm run test:app` — types, every unit test, the browser suite (signed out + signed in as the Privy test account).
- `npm run test:app -- --feature <id> --linked` — one feature and everything linked to it (before pushing a change to it).
- `npm run test:app -- --live` — adds real testnet flows (orders on the test account). `--gaps` lists uncovered cases.

Before every push: run the feature's tests with `--linked`; before a release: the whole suite. A new feature or a
behaviour change adds its cases to the catalog (and a test for each) in the same commit; a bug found by hand gets a case
and a test that would have caught it. The browser suite runs its own dev server on localhost:4500, forced to testnet.

## User-facing text must match the app (owner rule, 8 Dec 2026)

Any change to what a user sees or can do (a flow, a step, a button or tab name, an amount, limit, fee, timing, who
needs two-factor) updates, in the SAME commit:

- its help page under `src/content/docs/**` (and `help/faq.md` when the FAQ mentions it),
- in-app helper lines and empty states that state that fact,
- the Assistant's knowledge (`src/lib/assistant/*`) when it covers the topic,
- `tests/docs-facts.test.ts` when the fact is pinned there (numbers in docs are checked against code constants).

The open-source app ships no Terms, Privacy or Cookies pages (owner, 13 Dec 2026): an operator who runs it publicly
writes their own. On 8 Dec 2026 the Withdraw page still described the pre-address-book flow two days after
the address book shipped (147 commits, 10 touched docs): that must not happen again.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
