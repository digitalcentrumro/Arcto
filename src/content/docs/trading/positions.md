---
title: "Positions"
description: "Every open trade from every part of Arcto on one page: the result, room to liquidation, targets and stops, margin, waiting orders, and one tap to close."
section: "Trading"
order: 2
---

**Positions** shows every open trade in your account, whichever part of Arcto opened it: Trade, Baskets, A vs B, In steps, Automate, Earn and the rest. The figures update live from Hyperliquid.

Where to find it: **My Positions** in the top bar (once you're signed in), or [app.arcto.markets/positions](https://app.arcto.markets/positions).

Signed out, you see an example portfolio and **Sign in**. If your account isn't set up to trade yet, tap **Set up trading** first. With nothing open you see "Nothing open right now." and **Find a market**. With more than one Space, each Space has its own panel, and an empty one says "Nothing open here."

The top of the page shows **Live** (or **Updating** / **Connecting**), a link to [History](https://app.arcto.markets/history), and **Close all**.

## Portfolio

The card at the top shows your whole portfolio. With more than one Space it starts on **Every Space**; pick a Space above it to see just that one.

- **Portfolio value**: all your money, open trades included, with its result and chart over **24h**, **7d** or **30d**.
- It is a sum you can check: **Available** (free money a new trade or a withdrawal can use) + **In trades** (what your open trades and waiting orders hold, at what you put in) + **Open P/L** (their profit or loss right now), plus **In vaults** (Mirror) and **Coins** (other coins on Hyperliquid) when you have them.
- **Position size**: the total size of your open trades at today's price, the amount your profit or loss moves with, and how many are open.
- **Exposure by coin**: the 5 largest, then **Others**, and the share up and down.

The same figures are in the header: the wallet pill shows your **Portfolio value** across every Space, and its panel breaks it down the same way, then each Space with its value and what's available in it. The **P/L** pill is the open profit or loss across every Space.

## One line per coin

Hyperliquid keeps one trade per coin per account. If two products trade BTC, they share that one trade, so Positions shows one line per coin with each product's part inside it.

| Column | What it shows |
| --- | --- |
| **Position** | The coin, **Up** or **Down** with the leverage, and icons of the products it came from |
| **Size** | The position's value in dollars and in coins |
| **Entry** | Your entry price |
| **Price** | The price now, and how much it has moved since your entry |
| **Result** | Profit or loss in dollars, and as a % of the margin |
| **Margin** | The money holding the trade, and **Isolated** or **Cross** |
| **Liquidation** | How far the price can move against you before liquidation (in %), and the liquidation price |

The liquidation bar is full at 50% room or more, warns under 25% and shows danger under 10%. **None**: no liquidation price.

Sort by **Newest**, **Size**, **Result** or **Risk** (closest to liquidation first).

## Open a line

Tap a line, or its arrow, to see:

- **Where it came from**: one row per product, with its size, entry, result and what it put in. Baskets show their name, like **Basket · Majors**, **Own basket · My AI mix** or **A vs B · BTC vs ETH** (basket names are kept on this device; another device may show the product alone). Tap a product's name to open its page.
- **Opened elsewhere**: a trade opened outside Arcto, or one Arcto can't match to a product yet.
- **Waiting orders**: orders that haven't filled yet, with their price, size and **Cancel**.

## Actions

| Action | Where | What it does |
| --- | --- | --- |
| **Close** | End of the line | Closes the whole position on that coin at the market price |
| **Close** | A product's row, when several products share the coin | Closes only that product's part |
| **Target and stop** (crosshair) | A product's row | Sets a target price and a stop price for that part |
| **Target/stop** | Open line, when only one part can take one | Sets that part's target and stop, as the crosshair does |
| **Bank half** (**Halve** when the trade is down) | Open line | Closes half at the market price; the rest stays open with its target and stop. A Harvest part stays whole |
| **Add margin** | Open line, isolated trades | Moves free money into the trade: type an amount or tap **Max**, up to your **Available** money |
| **Share** | Open line | Opens the share sheet: a link, **Copy link**, X, Telegram, WhatsApp and **Image** |
| **Cancel** | A waiting order | Cancels those orders |
| **Close all** | Top of the page | Cancels every waiting order, then closes every position |

On phones, open the line and use **Close BTC** (the coin's name). If a close only partly fills, you see "partly closed"; your target and stop keep protecting what's left. **Close all** asks first ("Close 3 · cancel 2 orders?"): **Keep** or **Close all**.

### Target and stop

Set here for parts opened in Trade, and for **Opened elsewhere** when it's the only part on that coin. Other products set theirs on their own page.

Type a **Target** and a **Stop** price in USD (empty = none), then **Save**; clear both to remove them. For Up, the target must be above the price and the stop below; for Down, the reverse. A stop can't be past liquidation.

### Harvest stays

Positions never closes a Harvest position, not even with **Close all** ("Harvest stays"). Harvest's stop also sells its spot coins, so stop it in [Harvest](https://app.arcto.markets/earn?tab=harvest): its row has a **Harvest** button.

## Lifeline and Alert

On each open line:

- **Lifeline** adds margin near liquidation to isolated trades opened in Arcto. It is one setting for the whole account: switching it here changes it for **all trades**. It needs Auto trading; if that's off you see **Needs Auto trading** and **Set up**. See [Lifeline](https://app.arcto.markets/automate?tab=lifeline).
- **Alert** alerts you when the coin moves 5% up or down. **Set price** alerts you at a price you choose instead. Switching it off removes that coin's alerts. See [Alerts](https://app.arcto.markets/automate?tab=alerts).

## Spaces

With several Spaces, Positions shows one panel per Space, yours first and marked **this Space**, each with its count, **Size** and **Result**. Spaces with nothing open aren't listed. You can close, set targets and stops and add margin in any Space; **Lifeline** and **Alert** show only for the Space you're in.

## Mirror vaults

**Mirror vaults** lists each vault's value, and **Locked until** a date or **Free to leave**. **Leave** (or **View** while locked) takes you to [Mirror](https://app.arcto.markets/earn?tab=mirror), where you leave the vault.

Perps are risky: a trade can lose everything put into it. Nothing in Arcto is advice.
