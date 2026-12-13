---
title: "Earn"
description: "Earn on Arcto: Harvest collects funding while price moves cancel out; Mirror puts money in ranked Hyperliquid vaults. How to start, exit, fees and risks."
section: "Markets"
order: 5
---

**Earn** has two tabs: **Harvest** (collect funding, price moves cancel out) and **Mirror** (put money in ranked vaults). Everything runs on your Hyperliquid account; Arcto is the interface.

Where to find it: [Earn](https://app.arcto.markets/earn).

You need an account with money in it: [sign in](/docs/account/sign-in), then [deposit](/docs/account/deposit). Earn follows the same [region rules](/docs/trust-and-security/regions-and-restrictions) as perps.

## Harvest

Where to find it: [Earn › Harvest](https://app.arcto.markets/earn?tab=harvest).

Harvest buys a coin and opens a **Down 1×** trade of the same size on it. Price moves cancel out. The Down trade collects funding when the rate is positive.

The page shows the coin's funding now as a yearly rate, its **Negative days** and a **Funding per day** chart. These are past rates, not a fixed return.

### Start

1. Pick a coin: BTC, HYPE, ETH, SOL or ZEC (only those on the network). Each shows its yearly rate now.
2. **Amount**: type it or tap $50, $100, $250, $500 or **Max**. The minimum is **$25**.
3. Check the split: half **Buys** the coin, half **Backs Down 1×**.
4. Check **Rate now** and **30 days at this rate** (an estimate).
5. Tap **Start**. On a coin you already harvest, it reads **Add**.

Your free balance must cover the amount plus a little room for fees and slippage.

Harvest won't start if you have an Up trade on that coin, or if the coin's price and its trade price are more than 1% apart ("Coin and trade prices are apart").

Your first Harvest may switch your account to one balance for spot and trades. The ticket says so first.

### Your harvests

The **Harvests** tab lists each coin with **Funding paid** and how far the two sides are **Apart**.

| Action | What it does |
| --- | --- |
| **Rebalance** | Shown when the two sides are more than 5% apart. Resizes the Down trade to match the coin |
| **Open the Down trade** | Shown when the coin was bought but the Down trade didn't open |
| **Stop** | Closes the Down trade, then sells the coin |

Gaps under the $10 minimum order can't be fixed.

### Stop

Tap **Stop**, then **Stop and sell** (or **Keep** to cancel). Harvest only sells coins it bought. Coins you already held are never sold. There is no lock-up: you can stop any time.

### Fees

Hyperliquid's trading fees apply to both sides, when you start and when you stop. Arcto's builder fee applies to the Down trade only, not to the coin. See [Fees](/docs/trading/fees#perps).

### Risks

- The funding rate changes every hour and can turn negative. Then your Down trade pays instead of collecting.
- The Down trade can still end if the coin's price rises a lot. The ticket shows how far.
- The two sides can drift apart, and then price moves no longer fully cancel out.

## Mirror

Where to find it: [Earn › Mirror](https://app.arcto.markets/earn?tab=mirror).

A vault is a pool of money traded by its leader: a trader, or Hyperliquid for its own vault (HLP). Your money shares in the vault's gains and losses.

### How vaults are picked

**Vaults** shows up to 20, steady records first. A vault is listed only if it is open, holds at least $10,000, has room for new money, has gained overall, and has never fallen more than 50% from a high. Bot-like vaults and implausible returns are left out. Vaults under 30 days old come last.

Each shows **All time** return, **Max drop** and **Size**. Pick one for its **Profit and loss** chart, **Age**, **Followers** and **Leader owns**.

### Join a vault

1. Pick a vault and choose **Join**.
2. **Amount**: type it or tap $50, $100, $250 or **Max**.
3. Check **Lock-up** and **Leader's cut**.
4. Tap **Join vault**. **Confirm join** shows the amount, the vault, **Locked until** and the leader's cut.
5. Tap **Join** and enter your [two-factor](/docs/account/two-factor) code. You can stop the code for this under **Ask for the code when you** › **Join a vault** on [Account](https://app.arcto.markets/account).

If you haven't confirmed your location yet, Join asks first (**Before you trade**).

Limits:

- At least $5 (Hyperliquid's minimum). Under it, the ticket says "The least is $5." and **Join vault** stays off, before any code or signature is asked.
- Up to your free balance, and at most $1,000,000 at a time.
- A trader's vault must stay at least 5% owned by its leader. When it's near that, the ticket says how much it takes now, or **Full right now**.
- Closed vaults show **Not taking deposits**.

### Leave a vault

1. Choose **Leave**.
2. Tap **Half** or **All**, or type an amount.
3. Tap **Leave vault**, then **Leave** on **Confirm leave**. No two-factor code is asked.

A vault can't keep less than $5 of yours. If less than $5 would stay, Leave takes all of it: **Confirm leave** shows the amount with "· all of it". Until the lock-up ends, the button reads **Locked**.

The money returns to your balance. To take it out of Arcto, [withdraw](/docs/account/withdraw). Leaving may close some of the vault's trades at the market price.

### Lock-ups

| Vault | Lock-up |
| --- | --- |
| A trader's vault | 1 day |
| Hyperliquid's own vault (HLP) | 4 days |

The lock-up counts from your most recent deposit into that vault, so adding money starts it again. **Your vaults** shows **Unlocks** with the date, or **Unlocked**.

### Fees

Arcto charges no fee to join or leave a vault. The **Leader's cut** is the share of profit the leader keeps. Hyperliquid's own vault takes none.

### Copy trades

**Copy trades** copies a listed vault's trades into your own account, at your size.

- Pick a **Budget** ($100, $250, $500 or $1,000) and **Stop at a loss of** 10%, 20% or 30%, then tap **Copy trades**.
- It needs Auto trading on in [Automate](https://app.arcto.markets/automate).
- It checks the vault every 30 seconds. Your trades follow the vault's, up to 1× your budget in any one market and 5× in total. Moves under $10 or 5% of your budget, whichever is more, are skipped: $10 for a $100 budget, $12.50 for $250, $25 for $500, $50 for $1,000. The ticket shows the figure for the budget you pick.
- One copy per Space. **Edit** changes the budget and loss limit; **Stop and close** closes the copied trades. Reaching the loss limit does the same.

Hyperliquid's trading fees apply to copied trades.

### Risks

Past results don't promise future ones. A vault can lose, and you share its losses. Money can't leave a vault before its lock-up ends. Nothing in Arcto is advice.
