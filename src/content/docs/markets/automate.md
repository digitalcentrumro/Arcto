---
title: "Automate"
description: "Automate runs things for you: Autopilot rules, Moments around big news, Protect for coins you hold, Alerts, and Lifeline for trades near liquidation."
section: "Markets"
order: 4
---

**Automate** is one page for everything that runs for you, in five tabs: **Autopilot**, **Moments**, **Protect**, **Alerts** and **Lifeline**.

Where to find it: [app.arcto.markets/automate](https://app.arcto.markets/automate). It opens on Autopilot.

## Auto trading

Autopilot, Moments, Lifeline and **Trade now** in Alerts need **Auto trading**: a switch under the ticket on Autopilot, Moments and Lifeline. "Trades for you. Never withdraws."

To turn it on:

1. Flip the **Auto trading** switch.
2. Pick **Most per trade** ($25, $50, $100 or $250) and **Most per day** ($100, $250, $500 or $1,000). The day limit must be at least the trade limit.
3. Pick how long it **Lasts**: 30, 90 or 180 days.
4. Select **Turn on**, enter your [two-factor](/docs/account/two-factor) code and approve it with your wallet.

It is a key named "Arcto Auto" that you approve on Hyperliquid. It can trade and add margin, never withdraw or transfer.

- **Limits count each trade's full size** (amount × leverage), plus any money Lifeline adds. A $50 trade at 5× is $250. A trade over a limit is refused. Closing is always allowed.
- **Change limits**: select **Use Limits**, pick new ones, then **Save limits**. Raising a limit needs a two-factor code; lowering one doesn't. **Last 24 h** shows how much of the day limit was used, and the end date.
- **Turn off**: flip the switch off. No code needed. The key is deleted at once. Orders it placed that are still waiting to open are cancelled; targets and stops on open trades stay.
- **Renew**: from 7 days before it ends, **Renew · 90 days** shows next to **Use Limits**, with how many days are left. Select it, enter your two-factor code and approve the fresh key with your wallet. Your limits stay the same; the old key is replaced.
- **When it ends**, Auto trading is off until you turn it on again.
- What it does for you (a rule firing, a moment opening or closing, a Lifeline rescue, a copied trade) is sent where alerts go (see [Alerts](#alerts)), within the same 20 pushes an hour.
- "All API wallet slots are in use": Hyperliquid limits how many API wallets an account can have. Remove one on Hyperliquid, then try again.

## Autopilot

Where to find it: [Autopilot](https://app.arcto.markets/automate?tab=autopilot).

Rules that open a trade when a coin moves. Each rule is one sentence:

> When **BTC** **drops** **5%** in a day, open **Up** **$25**

| Choice | Options |
| --- | --- |
| Market | BTC, ETH, SOL, HYPE |
| Move in a day | drops or rises 3%, 5%, 10% |
| Side and amount | Up or Down, $25, $50, $100 |
| **Leverage** | **Easy 2×**, **Steady 5×** |
| **Target** | +5%, +10%, +20% of the amount |
| **Stop** | −3%, −5%, −10% of the amount |

**Replay last 90 days** shows what the rule would have done: **Result**, **Won · lost**, **Worst trade**. It uses 4-hour prices and includes fees. Past results don't repeat.

Select **Turn on rule** to start it. Auto trading must be on.

- Each rule checks the coin's 24-hour move once a minute and fires at most once a day.
- It opens at market price with your target and stop already set. If the target or stop can't be set, it closes the trade again.
- If you have a trade on that coin the other way, it skips.
- At most 3 rules, one per market.

Under **Your rules**, use the switch to pause or resume a rule, **Edit** to change it (then **Save changes** or **Cancel**), and **Remove** to delete it. **Activity** lists every firing, and why one failed.

## Moments

Where to find it: [Moments](https://app.arcto.markets/automate?tab=moments).

A trade that opens just before big news and closes itself after. **Coming up** lists events from official schedules only, such as a Fed rate decision, up to 30 days ahead.

> Go **Up** **$25** on **BTC** for **Fed rate decision**

- Market: BTC, ETH, SOL or HYPE. Amount: $25, $50 or $100.
- **Leverage**: **Easy 2×** or **Steady 5×**.
- **Opens before**: 5, 15 or 30 min. **Closes after**: 15 min, 1 h or 4 h.

The ticket shows **Stake**, **Open for** and **Can lose** (the whole amount). Select **Schedule**. Auto trading must be on.

- The trade opens and closes at market price.
- If it can't open before the event starts, nothing is traded (**Missed**).
- You need to schedule at least 10 minutes before it would open.
- At most 5 moments at a time, and only one per market within 6 hours of another.
- It must fit your Auto trading **Most per trade**, which counts the full size: a $25 moment at **Easy 2×** is a $50 trade. An amount over it is marked "Over your trade limit", and the ticket warns that the moment would be refused when it opens (**Didn't open**): pick less or raise the limit with **Use Limits**.

Your moments are under **Yours**, marked **Scheduled**, **Open**, **Done**, **Cancelled**, **Missed**, **Didn't open** or **Couldn't close**. Select **Cancel** any time before it opens. Once open, close it from [Positions](https://app.arcto.markets/positions). Finished moments can be removed. If closing keeps failing, the card is marked **Couldn't close** and says "Couldn't close. Close it in Positions.": the trade is still open until you close it there.

## Protect

Where to find it: [Protect](https://app.arcto.markets/automate?tab=shield).

Keep today's dollar value of a coin you hold, without selling it. Protect opens a 1× **Down** trade the same size as your coins. If the price falls, the Down trade gains about what your coins lose. If the price rises, the protected part doesn't gain.

**Your coins** lists the coins on your Hyperliquid balance and how much of each is protected. Pick one, then in the ticket:

- **On Hyperliquid** shows what you hold there.
- **Held elsewhere**: type what you hold outside Hyperliquid. Saved in this browser only. **Remove** clears it.

The ticket shows **Protected**, **Leverage** (1×) and **Needs**: the USDC the trade ties up, about the value you protect. The line under it says how far the coin would have to rise for the protection to end ("Ends if BTC rises ~…%"). Select **Protect $…**.

- Protect doesn't use Auto trading. The trade is placed when you tap.
- Minimum $10.
- Not enough free balance? The ticket shows what you need and **Add money**.
- A coin with an **Up** trade can't be protected.
- If your holding changes by more than 5%, the ticket shows "Holding changed · resize". Select **Resize to …**.

The **Protected** tab lists each protected coin with the value kept and the Down trade's result. Select **Stop**, then **Stop all?** to close it.

## Alerts

Where to find it: [Alerts](https://app.arcto.markets/automate?tab=alerts).

Know first when a coin moves, crosses your price or nears liquidation. Alerts never trade on their own.

| Alert | When it fires |
| --- | --- |
| **Price** | Any market crosses a price you type |
| **Move** | A market moves 3%, 5% or 10% in 1h or 24h |
| **Liquidation** | Any of your positions, or one you pick, is within 5%, 10% or 20% of liquidation |
| **Funding** | Funding on your coins flips, or passes 20%, 50% or 100% a year |

After an alert fires, it stays quiet for 15m, 1h, 4h or 1d (1h by default). Select **Add alert**. You can have up to 20.

**Where alerts go**:

- **Push on this device**: turn on the switch. **Test** sends a test push.
- **Telegram**, when shown: send /start to Arcto's bot, open the link it gives you, select **Link a chat**, then **Link**. **Unlink** stops it.
- Security and withdrawal alerts are on [Account](https://app.arcto.markets/account).

New alerts show under **Latest**, with buttons that open the trade, filled in. If Auto trading is on, an alert with Up and Down buttons also shows **Trade now** for 15 minutes: pick Up or Down and $25, $50 or $100 at 2×, then **Confirm**. Dismiss one with the X, or all with **Clear all**. Alerts are kept 30 days.

Price alerts are checked every few seconds, the others every 15 seconds. They can still arrive late. Push is limited to 20 an hour, Auto trading's pushes included. Past that, alerts still show in the app.

Under **Rules**, use the switch to pause or resume an alert, the pencil to edit it, and the bin to remove it.

## Lifeline

Where to find it: [Lifeline](https://app.arcto.markets/automate?tab=lifeline).

Adds money to a trade before it would end (liquidation), while you're away.

> When a trade is within **3%** of its end, add **$25**, at most **3×** a day.

- Within: 2%, 3% or 5%. Add: $10, $25, $50 or $100. At most: 1×, 3× or 5× a day.
- The ticket shows **Each rescue**, **Most a day** and **Status**.

Select **Turn on Lifeline**. Auto trading must be on. While Lifeline is on, a change to the sentence saves at once. **Turn off Lifeline** stops it, even if Auto trading is off.

- Only trades you opened in Arcto, with isolated margin, are covered. **Your trades** shows how much room each has.
- Money comes from your free balance. It never takes money out and never closes a trade.
- The daily count is for all your trades together. Days start at 00:00 UTC; the app shows when that is in your own time.
- Each rescue counts toward your Auto trading limits, so it must fit under **Most per trade** and **Most per day**. An amount over **Most per trade** is marked "Over your trade limit" in the list, and the ticket warns that each rescue would be refused: pick a smaller amount or raise the limit with **Use Limits**.
- If the daily count is used up, the free balance is too small or your **Daily loss limit** is reached, nothing is added and **Rescues** says why.
- When Auto trading has 7 days or less left, the ticket warns you: tap **Renew** under Auto trading (see [Auto trading](#auto-trading)).

Adding money moves the end further away. The trade can still end, and the added money is lost with it.

## Risks

Automated trades can lose, just like trades you place yourself. Prices can jump hard, and fills can be worse than shown. Nothing in Arcto is advice.
