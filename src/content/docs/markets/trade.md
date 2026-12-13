---
title: "Trade"
description: "Trade on Arcto: pick a coin, tap Up or Down, choose an amount and a leverage, and add a target profit or stop loss if you like. Plus A vs B, In steps, New listings and Stocks & gold."
section: "Markets"
order: 2
---

**Trade** is one coin, one trade: you pick a market, say whether it goes Up or Down, and Arcto opens the trade on Hyperliquid. Your trades and balance live on Hyperliquid; Arcto is the interface.

At the top of the page, pick what to trade: **Coin** or **A vs B**. On the ticket, pick when it goes: **Now**, **At a price**, **In steps** or **Over time**.

You need an account with money in it: [sign in](/docs/account/sign-in) with email or Google, then [deposit](/docs/account/deposit). Until then, the ticket's main button shows the next step: **Sign in**, **Add money**, then **Set up trading**.

## Make a trade

Tap the market's name on the chart to pick another one (tabs: **All · Crypto · Stocks & more · New listings**), then on the ticket:

1. Pick **Up** or **Down**.
2. **You put in**: type an amount or tap $10, $25, $50, $100 or **Max**. The ticket shows **Most you can lose** under it.
3. **Leverage**: **1×**, **Easy** 2×, **Steady** 5×, **Bold** 10×, or **Custom**: type any number from 1× to the most that market allows and tap **Set**.
4. **Target profit** and **Stop loss** (both optional, off by default): a % of the money you put in. Target profit: +5%, +10% or **Custom**. Stop loss: −5%, −10% or **Custom**. Each closes the trade by itself on Hyperliquid; Arcto works out the prices.
5. Tap **Go Up** or **Go Down**. A review shows everything, with the fees, before you confirm.

- **Up** means you gain when the price rises; **Down** means you gain when it falls.
- **What you put in is the most you can lose.** Trades are isolated: one trade can never take more than its own money.
- The ticket shows the trade size, the fees in and out, and how far the price can move against you before the trade ends.
- Under the ticket, **Lifeline** and **Alert** can be switched on for the trade as it opens. See [Automate](/docs/markets/automate).

## At a price

**At a price** waits for your price instead of buying now. Type the **Price**: below today's price for Up, above it for Down. **Maker only** makes sure it never fills at once, for a lower fee. It fills only at your price or better. Target profit and stop loss aren't set here.

## Over time

**Over time** spreads your trade over **5m**, **30m**, **1h**, **4h** or **24h**: a slice every 30 seconds, with sizes that vary. Arcto adds no fee to it; Hyperliquid's own fee still applies. Target profit and stop loss aren't set here. If it's greyed out, it isn't open yet.

A running one shows under **Your BTC trade**: how much is done, the time left, and **Cancel**. What already filled stays in the trade.

## In steps

**In steps** buys a coin in steps as it falls. Pick the amount, **Steps** (3 to 6), **Down to** (−5%, −10% or −20%), **Spacing** (**Even**, or **Deeper** to put more on the farther steps) and **Leverage**. The ticket shows the average price and what you'd make if the price comes back. Tap **Set 4 buy steps** (it names your number of steps).

Each step is its own order below today's price. Only filled steps trade, and what you put in is still the most you can lose.

## A vs B

**A vs B** backs the winner of a matchup, such as Bitcoin vs Ethereum. Pick a matchup, tap **Back** on the side you think will do better, choose an amount and a leverage (**Easy**, **Steady** or **Bold**), then tap **Back Bitcoin** (it names your side).

- Your amount is split in half: Up on the side you back, Down on the other. You gain when the gap moves your way.
- **Goal** and **Floor** (optional, in dollars) close the pair at a profit or a loss, but only while the page is open.
- Your pairs show under **Pairs**, each with **Close**. **Set goal** (or **Edit goal**) sets or changes a pair's goal and floor after it opens; **Goals** lists them. Both sides can lose.

## New listings

**New listings** is the fourth tab of the market list: companies before their IPO and tokens before they launch. You trade them with the same ticket as any coin. When there are none, the tab says so.

## Stocks & gold

Stocks, indices, gold and other metals are under **Stocks & more** in the market list. Tap **1×** in the leverage row for a trade without leverage: a 1% move in the price is about 1% of what you put in. A **Stocks & gold** link opens Trade with 1× already picked.

## Your trades

Under the chart, three tabs:

- **Your BTC trade** (with the coin you're on): the coin's open trade, as on [Positions](/docs/trading/positions), and any **Over time** run.
- **Cards & results**: your trade on this coin opened here on Trade, as a card with its result in dollars, then **Recent**: your closed trades on this coin, each with a share button.
- **News**: the coin's news first, then the rest of today's.

| Action on a card | What it does |
| --- | --- |
| **Cash out** | Closes the whole trade at the market price |
| **Bank half** | Takes half off the table; the rest keeps running (**Halve** when the trade is down) |
| **Target & stop** | Changes your target profit and stop loss, in dollars. Once you're in profit, **Lock in my start** moves the stop loss to where you started, so you get out about even |
| **Add** | Puts more money into the same trade |
| **Share** | Makes a card of the trade and a link (see below) |

## Share a trade

**Share** makes a card of your trade and a link. **Copy link**, or send it to **X**, **Telegram** or **WhatsApp**, or save the **Image**. The link opens the same trade for your friend, sized to their own amount, with your invite code. See [Invites](/docs/trading/fees#invites).

## Fees

Arcto adds a small builder fee to each trade, on top of Hyperliquid's own fee, and shows both before you confirm. The rate depends on your account's 30-day Arcto perps volume, from 0.015% (Standard) down to 0.010% (Elite). Your first $10,000 of perps volume is free ($25,000 if a friend invited you). See [Fees](/docs/trading/fees#perps).

## Risks

Perps are risky: prices move fast, and a trade can lose everything put into it. Nothing in Arcto is advice.
