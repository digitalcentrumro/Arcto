---
title: "Perps"
description: "Trade perps on Hyperliquid the simple way: pick an amount and a leverage, add a target profit or stop loss if you like, and tap Up or Down."
section: "Trading"
order: 1
---

[app.arcto.markets](https://app.arcto.markets) is Arcto's perps app. You trade perpetual futures on Hyperliquid in plain words: no order book, no terminal. Your trades and balance live on Hyperliquid; Arcto is the interface.

You trade one coin on the **Trade** page, and several coins at once on **Baskets**. This page covers your first trade; [Trade](/docs/markets/trade) covers every way to trade a coin, and [Baskets](/docs/markets/baskets) the rest.

## Before your first trade

The ticket walks you through each step:

| Step | What it does |
| --- | --- |
| **Sign in** | Email or Google. Your account's wallet is your Hyperliquid account. See [Sign in](/docs/account/sign-in) |
| **Add money** | Deposit from a wallet you have, in any token. It arrives as USDC. See [Deposit](/docs/account/deposit) |
| **Set up trading** | Approves Arcto's fee and a trading key in this browser. The key can never withdraw |

Your account's wallet signs with no pop-up. **Withdraw** sends USDC to one of your saved addresses on Arbitrum, minus Hyperliquid's $1 fee, and needs a two-factor code. See [Withdraw](/docs/account/withdraw).

## Make a trade

Open **Trade**. Tap the market's name on the chart to pick another one (tabs: **All · Crypto · Stocks & more · New listings**), then on the ticket:

1. Pick **Up** or **Down**.
2. **You put in**: type an amount or tap $10, $25, $50, $100 or **Max**. Under it, the ticket shows **Most you can lose** and what a 5% move your way pays.
3. **Leverage**: **1×**, **Easy** 2×, **Steady** 5×, **Bold** 10×, or **Custom**: type any number from 1× to the most that market allows and tap **Set**.
4. **Target profit** and **Stop loss** (both optional, off by default): a % of the money you put in. Target profit: +5%, +10% or **Custom**. Stop loss: −5%, −10% or **Custom**. Each closes the trade by itself on Hyperliquid; Arcto works out the prices.
5. Tap **Go Up** or **Go Down**. A review shows everything, with the fees and the break-even price, before you confirm.

- **Up** means you gain when the price rises; **Down** means you gain when it falls.
- **What you put in is the most you can lose.** Trades are isolated: one trade can never take more than its own money.
- The ticket shows the trade size, the fees in and out, and how far the price can move against you before the trade ends ("BTC falls 19%").

## Chart

The chart of the market you're on sits beside the ticket. Pick **Line** or **Candles**, and **1D**, **1W** or **1M**. It shows the high, the low, the 24h volume, the open interest and the funding rate.

## Your trades

Under the chart, three tabs:

- **Your BTC trade** (with the coin you're on): the coin's open trade, as on [Positions](/docs/trading/positions).
- **Cards & results**: your trade on this coin opened here on Trade, as a card with its result in dollars, what you put in and what it's worth now. Under it, **Recent** shows your closed trades on this coin, each with its result and a share button.
- **News**: see below.

| Action on a card | What it does |
| --- | --- |
| **Cash out** | Closes the whole trade at the market price |
| **Bank half** | Takes half off the table; the rest keeps running (**Halve** when the trade is down) |
| **Target & stop** | Changes your target profit and stop loss, in dollars. Once you're in profit, **Lock in my start** moves the stop loss to where you started, so you get out about even |
| **Add** | Puts more money into the same trade |
| **Share** | Makes a card of the trade and a link (see below) |

Every open trade, from every part of Arcto, is also on [Positions](/docs/trading/positions). Closed trades are in [History](/docs/account/history).

## Baskets

A basket is several coins in one trade: a ready-made theme (Majors, Big Tech, Metals and more) or your own mix. See [Baskets](/docs/markets/baskets).

## News

The **News** tab under the chart shows stories about the coin you're on first, then the rest of today's news about markets you can trade (from Cointelegraph, Decrypt, the Federal Reserve, the ECB, FXStreet, OilPrice and more).

- Select a story to read it, with a short Arcto AI Brief (key points, why it matters) and a link to the full article. The brief is written once, the first time anyone opens the story.
- Select a coin on a story to trade it.

## Share a trade

**Share** makes a card of your trade and a link. **Copy link**, or send it to **X**, **Telegram** or **WhatsApp**, or save the **Image**. The link opens the same trade for your friend, sized to their own amount, with your invite code. See [Invites](/docs/trading/fees#invites).

## Fees

Arcto adds a small builder fee to each trade, on top of Hyperliquid's own fee, and shows both before you confirm. The rate depends on your account's 30-day Arcto perps volume, from 0.015% (Standard) down to 0.010% (Elite). Your first $10,000 of perps volume is free ($25,000 if a friend invited you). See [Fees](/docs/trading/fees).

## Where perps are available

Perps aren't available in some regions, including the United States. See [Regions and restrictions](/docs/trust-and-security/regions-and-restrictions).

## Risks

Perps are risky: prices move fast, and a trade can lose everything put into it. Nothing in Arcto is advice.
