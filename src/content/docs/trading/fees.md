---
title: "Fees"
description: "Arcto's perps fees: a small builder fee on top of Hyperliquid's, your first $10,000 free, and how invites work."
section: "Fees"
order: 1
---

Arcto adds a small builder fee to each perps trade, on top of Hyperliquid's own fee. Both are shown before you confirm. Deposits have no Arcto fee.

## Perps

The rate depends on how much your account has traded through Arcto in the last 30 days:

| Tier | 30-day perps volume | Builder fee | Post-only orders |
| --- | --- | --- | --- |
| Standard | Under $5M | 0.015% | 0.012% |
| Pro | $5M to $25M | 0.012% | 0.010% |
| Elite | Over $25M | 0.010% | 0.007% |

| Other markets | Arcto fee |
| --- | --- |
| HIP-3 markets (stocks, indices, FX, commodities) | 0.015% (0.005% while a market is in growth mode) |

Most orders, such as **Now** trades and baskets, pay the Builder fee column. **Maker only** orders (on **At a price**) and **In steps** orders pay the Post-only column. **Over time** orders pay no Arcto fee. Hyperliquid's own fee comes on top: its taker fee on **Now** trades, its lower maker fee on **At a price** orders, which wait on the book at your price. The ticket and review show the fee for the order you picked; closing is a market order, so it pays the taker fee and the Builder fee column.

### Free start

Your first **$10,000** of perps volume pays no Arcto fee. If a friend invited you, it's the first **$25,000**.

## Money in and out

| | Arcto fee | Other costs |
| --- | --- | --- |
| [Deposit](/docs/account/deposit) | None | Relay and network costs, shown before you confirm |
| [Withdraw](/docs/account/withdraw) | None | Hyperliquid's $1 fee |

## Invites

Invites never pay money. They give fee perks:

- **Your friend** trades their first $25,000 of perps volume with no Arcto fee.
- **You** get the next tier's price for 30 days for each friend who then trades $25,000 that paid Arcto's fee. Days add up to 90 at most, and you never go more than one tier above your own. Elite gets nothing extra.

Every trade you [share](/docs/trading/perps#share-a-trade) carries your invite code (ARCTO-…). Your friend must open your link before their account's first trade. Each account has one inviter, and you can't invite yourself.

## Where the fee goes

Every Arcto fee goes to Arcto's builder address on Hyperliquid. Your account approves it, with the most it can charge, when you **Set up trading**. There is no cashback, and none of it is paid out to traders or inviters.

## Compared with other apps

### A $1,000 perps trade

| Trade through | Fee |
| --- | --- |
| Arcto, your first $10,000 | $0 |
| Arcto, after that | $0.15 |
| MetaScalp | $0.20 |
| Senpi | $0.30 |
| pvp.trade | $0.36 |
| FOMO | $0.50 |
| Phantom | $0.50 |
| Coinbase Wallet | $0.85 |
| MetaMask | $1.00 |

The fee each app charged on Hyperliquid trades on 1 and 2 December 2026, from Hyperliquid's public trade records. Hyperliquid's own fee is the same on every app, so it isn't included.
