<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/arcto-logo-dark.svg">
  <img src="public/brand/arcto-logo-light.svg" alt="Arcto Markets" width="320">
</picture>

<h3>Perpetual futures on Hyperliquid, in plain dollars.</h3>

<p>An open-source, non-custodial trading app: 22 ways to trade, invest, protect and share,<br>built on Hyperliquid, with every account's money in the user's own wallet.</p>

<p>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2F6BFF?style=for-the-badge&logo=gnu&logoColor=white"></a>
  <img alt="Open source" src="https://img.shields.io/badge/open%20source-yes-22A06B?style=for-the-badge&logo=opensourceinitiative&logoColor=white">
  <img alt="Non-custodial" src="https://img.shields.io/badge/custody-non--custodial-22A06B?style=for-the-badge&logo=letsencrypt&logoColor=white">
  <img alt="Network: Hyperliquid" src="https://img.shields.io/badge/network-Hyperliquid-0B1F1A?style=for-the-badge">
</p>

<p>
  <img alt="Astro 7" src="https://img.shields.io/badge/Astro-7-BC52EE?style=for-the-badge&logo=astro&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white">
  <img alt="TypeScript 5.9" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-required-4169E1?style=for-the-badge&logo=postgresql&logoColor=white">
  <img alt="Redis" src="https://img.shields.io/badge/Redis-optional-FF4438?style=for-the-badge&logo=redis&logoColor=white">
</p>

<p>
  <img alt="Unit tests: 2,300+" src="https://img.shields.io/badge/unit%20tests-2%2C300%2B-6E9F18?style=for-the-badge&logo=vitest&logoColor=white">
  <img alt="Browser tests: Playwright" src="https://img.shields.io/badge/browser%20tests-Playwright-2EAD33?style=for-the-badge&logo=playwright&logoColor=white">
  <img alt="Auth: Privy" src="https://img.shields.io/badge/auth-Privy-111111?style=for-the-badge">
  <img alt="Deposits: Relay" src="https://img.shields.io/badge/deposits-Relay-111111?style=for-the-badge">
</p>

<p>
  <a href="#-about">About</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-getting-started">Getting started</a> ·
  <a href="#-configuration">Configuration</a> ·
  <a href="#-testing">Testing</a> ·
  <a href="#-contributing">Contributing</a> ·
  <a href="#-license">License</a>
</p>

</div>

---

## 📖 About

**Arcto Markets** turns Hyperliquid's perpetual futures into something a newcomer can use: amounts in dollars, plain
words instead of jargon, and guard rails around every trade. Advanced traders get baskets, rules that trade on their
own, liquidation rescue, copy-investing in vaults and social trading on top of the same account.

One Astro app serves two sites:

| Site | What it serves |
| --- | --- |
| **Main site** (`arcto.markets` in the original deployment) | The presentation page, the help docs at `/docs` and the status page |
| **App** (`app.arcto.markets`) | The Markets hub, every trading mode and the account |

Arcto was built as a product and is now published as open source. **No one operates it as a service today**: run your
own copy, use Hyperliquid's testnet to try it, and read the [disclaimer](#%EF%B8%8F-disclaimer) first.

### Principles

| | |
| --- | --- |
| 🔐 **Non-custodial** | Each account is an embedded wallet that is its own Hyperliquid account. The server never holds user funds. |
| 🧾 **Plain dollars** | Size, profit, fees and risk are shown in USD, in everyday words. |
| 🛡️ **Safe by default** | Withdrawals go only to saved addresses, two-factor guards risky actions, and a daily loss limit and halt switch exist for automation. |
| 🧪 **Tested automatically** | Every feature has cases in a feature map, each covered by an automated test. |

---

## ✨ Features

All 22 modes are built and live in the app, grouped the way the hub shows them.

<table>
<tr><th>Group</th><th>Mode</th><th>What it does</th></tr>
<tr><td rowspan="7"><b>📈 Trade</b></td><td>Trade</td><td>Up or Down on one coin.</td></tr>
<tr><td>Basket</td><td>A whole theme in one trade.</td></tr>
<tr><td>A vs B</td><td>Back the winner of any matchup.</td></tr>
<tr><td>In steps</td><td>Buy the dip in steps.</td></tr>
<tr><td>New listings</td><td>Trade it before it lists.</td></tr>
<tr><td>Own basket</td><td>Mix your own basket.</td></tr>
<tr><td>Moments</td><td>Big news. Timed trades.</td></tr>
<tr><td rowspan="4"><b>💰 Invest</b></td><td>Stocks &amp; gold</td><td>Stocks and gold at 1×.</td></tr>
<tr><td>Harvest</td><td>Collect funding. Price moves cancel out.</td></tr>
<tr><td>Mirror</td><td>Put money in ranked vaults.</td></tr>
<tr><td>Autopilot</td><td>Rules that trade while you sleep.</td></tr>
<tr><td rowspan="3"><b>🛡️ Control</b></td><td>Protect</td><td>Keep today's value of coins you hold.</td></tr>
<tr><td>Lifeline</td><td>Tops up a trade near liquidation.</td></tr>
<tr><td>Alerts</td><td>Know first. Tap once.</td></tr>
<tr><td rowspan="6"><b>👥 Social</b></td><td>Crews</td><td>Trade with your friends.</td></tr>
<tr><td>Duels</td><td>1 vs 1. Best % wins.</td></tr>
<tr><td>League</td><td>Weekly leagues, fair for every size.</td></tr>
<tr><td>Gifts</td><td>Give a friend money to trade.</td></tr>
<tr><td>Go live</td><td>Your trades on stream. Viewers tail.</td></tr>
<tr><td>Share</td><td>Any closed trade, as a card or video.</td></tr>
<tr><td rowspan="2"><b>🗂️ Account</b></td><td>History</td><td>What your trades say about you.</td></tr>
<tr><td>Tax</td><td>Your year, ready for taxes.</td></tr>
</table>

**Around the modes:** Spaces (up to 5 separate accounts per user), deposits from any EVM token, an address book for
withdrawals, two-factor by authenticator app or passkey, web push and Telegram alerts, an AI assistant that answers from
the docs, support tickets, an admin console, and an installable app (PWA).

---

## 🏗️ Architecture

```mermaid
flowchart LR
  U([Browser]) -->|pages, APIs, SSE| W[Web server<br/>Astro + React]
  W --> P[(PostgreSQL)]
  W --> R[(Redis<br/>cache · locks · rate limits)]
  K[Worker<br/>ARCTO_ROLE=worker] --> P
  K --> R
  K -->|engines, jobs| HL[Hyperliquid]
  U -->|orders signed by the user| HL
  U -->|sign-in, embedded wallet| PV[Privy]
  W -->|deposit quotes| RL[Relay]
```

| Part | Role |
| --- | --- |
| **Web server** | Serves both sites and every API. React islands on Astro's Node adapter. |
| **Worker** | Runs the trading engines (Autopilot, Lifeline, Moments, alerts) and background jobs. Same code, started with `ARCTO_ROLE=worker`. |
| **PostgreSQL** | Accounts, sessions, rules, history archives. Tables are created on first run. |
| **Redis** | Shared caches, locks, rate limits and live events. Optional locally. |
| **Privy** | Sign-in by email or Google; one embedded EVM wallet per account. |
| **Hyperliquid** | Markets, orders, positions, vaults. Orders are signed by a trading key the user approves. |
| **Relay** | Deposits: any EVM token to USDC on Hyperliquid. RPC calls go through the server, so API keys never reach the browser. |
| **Gifts escrow** | [`contracts/TreatEscrow.sol`](contracts/TreatEscrow.sol) on HyperEVM. |

---

## 🚀 Getting started

### Prerequisites

| Tool | Version |
| --- | --- |
| Node.js | 22 or later |
| PostgreSQL | Any recent version (developed on 18) |
| Redis | Any recent version (optional locally) |
| A Privy app | Allow `http://localhost:4321` as an origin |

### Install and run

```sh
git clone <this repository>
cd arcto
npm install
cp .env.example .env.local     # every variable is documented in the file
npm run dev                    # http://localhost:4321
```

Locally, one dev server serves both sites: add `?site=main` or `?site=app` to switch.

> [!TIP]
> Start on Hyperliquid's **testnet** (`PUBLIC_HL_TESTNET=true`) and keep `BACKGROUND_JOBS_ENABLED=false` until you
> mean to run the jobs.

### Production build

```sh
npm run build
ARCTO_ROLE=web npm start       # web server: pages and APIs, no background jobs
ARCTO_ROLE=worker npm start    # worker: trading engines and jobs (one instance)
```

---

## ⚙️ Configuration

Settings are read from `.env.local` (ignored by git). [`.env.example`](.env.example) lists and explains every
variable. The essentials:

| Variable | Required | Purpose |
| --- | :---: | --- |
| `DATABASE_URL` | ✅ | PostgreSQL connection |
| `PUBLIC_PRIVY_APP_ID_PERPS` | ✅ | Your Privy app id (public) |
| `PRIVY_APP_SECRET_PERPS` | ✅ in production | Reads two-factor state from Privy; without it, two-factor actions fail closed |
| `PUBLIC_HL_TESTNET` | | `true` points everything at Hyperliquid's testnet |
| `REDIS_URL` | | Shared cache and rate limits across instances |
| `RELAY_API_KEY`, `ALCHEMY_API_KEY` | | Deposits and RPC |
| `PUBLIC_HL_BUILDER_ADDRESS` | | **Your** builder wallet. Unset = no builder fee. Fee schedule: [`src/lib/fee-rules.ts`](src/lib/fee-rules.ts) |
| `PUBLIC_HL_REFERRAL_CODE` | | **Your** Hyperliquid referral code. Unset = off |
| `SERVER_KEY_SECRET` | | Seals the server-held keys for Autopilot and other automation |
| `EDGE_SECRET`, `GEO_BLOCK_ENABLED` | | Origin protection and regional restrictions behind Cloudflare |

> [!NOTE]
> No wallet, fee recipient or referral code is built in. A fork earns nothing for anyone until its operator sets their own.

---

## 🧪 Testing

| Command | What it runs |
| --- | --- |
| `npx astro sync && npx tsc --noEmit -p .` | Type check |
| `npm test` | Unit tests (Vitest, 2,300+) |
| `npm run build` | Production build |
| `npm run test:app` | Everything, including the browser suite (Playwright) |
| `npm run test:app -- --feature <id> --linked` | One feature and every feature linked to it |
| `npm run test:app -- --gaps` | Cases not yet covered by a test |

[`e2e/catalog.mjs`](e2e/catalog.mjs) is the feature map: every feature, what it touches, and its cases (what the user
does, what must happen, what would break it, which test covers it). The signed-in browser tests need a Privy test
account in `.env.local` (see [`e2e/sign-in.ts`](e2e/sign-in.ts)).

---

## 🗂️ Project structure

```text
arcto/
├── contracts/              Gifts escrow (Solidity) and its compiled build
├── e2e/                    Playwright suites and the feature catalog
├── public/                 Brand assets, fonts, icons, sounds, service worker
├── scripts/                Dev, build and maintenance scripts
├── src/
│   ├── components/         React islands (app, site, docs, admin)
│   ├── content/docs/       Help docs served at /docs
│   ├── lib/                Shared logic; markets/registry.ts lists every mode
│   ├── pages/              Astro pages and API routes
│   ├── server/             APIs, jobs, worker and trading engines
│   ├── styles/             Design tokens and styles
│   └── middleware.ts       Site routing, security headers, CSP, edge check
└── tests/                  Unit tests (Vitest)
```

Design rules live in [`DESIGN.md`](DESIGN.md); working rules for contributors and coding agents in [`AGENTS.md`](AGENTS.md).

---

## 🤝 Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; in short:

1. Open an issue before large changes.
2. Every behaviour change adds its cases to the feature catalog and a test for each.
3. A change users can see updates its help page in `src/content/docs/` in the same pull request.

## 🔒 Security

Please report vulnerabilities **privately** through GitHub's **Security → Report a vulnerability**, never in a public
issue. See [SECURITY.md](SECURITY.md).

---

## 📜 License

Copyright © 2026 **gd-moarph**.

Arcto is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified copy as a
network service, you must offer its users the source code of your version.

| What | License |
| --- | --- |
| Code, contracts, docs | AGPL-3.0 |
| Brand (logo, name artwork in `public/brand/`) and sounds (`public/sounds/`) | AGPL-3.0, original work of the project |
| Fonts: Inter and JetBrains Mono | SIL Open Font License 1.1 ([`public/fonts/OFL.txt`](public/fonts/OFL.txt)) |

## ⚠️ Disclaimer

Arcto is provided **as is, without warranty of any kind** (see the license). Perpetual futures are high-risk and you can
lose all the money you put in. Nothing in this repository is financial advice. Arcto is not affiliated with Hyperliquid,
Privy or Relay. If you run Arcto for other people, you are responsible for the law where you and they are, including
your own terms, privacy notice and regional restrictions.

Developed by **Digital Centrum S.R.L** · [www.digitalcentrum.ro](https://www.digitalcentrum.ro)

<div align="center">
<sub>Built on Hyperliquid · Made open source with ❤️</sub>
</div>
