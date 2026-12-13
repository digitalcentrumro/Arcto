---
title: "History"
description: "Every closed trade, your results by day, what your trades say, and a yearly statement you can download as CSV or PDF. One Space at a time."
section: "Account & money"
order: 6
---

**History** shows every closed trade, your results by day, what your trades say about you, and your tax year.

**Where to find it:** open the account menu in the header and select **History**, or go to [app.arcto.markets/history](https://app.arcto.markets/history). You need to be [signed in](/docs/account/sign-in).

There are four tabs: **Trades**, **Calendar**, **Insights** and **Tax**. Every tab shows the same year; change it with the ‹ year › arrows at the top right. Above the tabs, the year's summary shows **Net**, **Won**, **Average hold**, **Fees**, a **Week by week** strip, and your **Best trade** and **Biggest loss** (select one to open it).

## Trades

The year's closed trades, 10 per page, with columns **Trade**, **Closed**, **Held** and **Result**. Select **Closed**, **Held** or **Result** to sort by it; sorted by **Closed**, the trades are grouped by day with the day's total.

A trade is one round trip on one market: it opens when you take a position and closes when the position is back to zero. **Result** = profit or loss − trading fees + funding received or paid while it was open. **Liquidated** marks a trade that ended in liquidation.

| Filter | What it does |
| --- | --- |
| Product (**All**, **Trade**, **Basket**…) | One product's trades. Shows when the year has more than one. **Other** = trades placed outside Arcto. |
| **All results** · **Won** · **Lost** | Winning or losing trades only |
| A day (for example "3 Dec ✕") | Set from the Calendar. Select it to see the whole year again. |

Select a trade to see **Result**, **PnL**, **Fees**, **Funding**, **Closed**, **Held** and **Fills**. **Share** makes an image of the result.

### Notes and mood

Give any closed trade a **Mood** (five faces, from Awful to Great) and a **Note** of up to 500 characters, then select **Save**. A note icon marks trades with a note. To remove one, empty the note, select **Clear** beside the mood, and save. Notes are saved to your account (up to 20,000 per Space), not to the browser.

## Calendar

[app.arcto.markets/history?tab=calendar](https://app.arcto.markets/history?tab=calendar)

- The top row shows **Days traded**, **Green days**, **Red days**, **Best day** and **Worst day**.
- **Results by day** is the year as a grid, one square per day: green for a day that ended up, red for one that ended down. The stronger the colour, the bigger the day.
- Select a day to list its trades. Select a trade to open it on **Trades**. **Whole year** clears the day.

## Insights

[app.arcto.markets/history?tab=insights](https://app.arcto.markets/history?tab=insights). Everything comes from your own closed trades; losses count too.

| Figure | What it means |
| --- | --- |
| **Net** | All results added up |
| **Won** | Share of trades that ended in profit |
| **Average hold** | Average time from open to close |
| **Best hour** | The opening hour with the best total result. Needs 3 trades. |
| **Best trade** / **Biggest loss** | Your largest win and largest loss |
| **Fees paid** | Trading fees for the year |
| **Funding** | Funding received minus funding paid |

Below: **By month**, and **By product** when you used more than one product.

## Tax

[app.arcto.markets/history?tab=tax](https://app.arcto.markets/history?tab=tax). A statement of the year's perps activity, times in UTC.

**The statement is a record of your activity, not tax advice.** Ask a tax adviser how to report it where you live.

- **Complete** or **Partial** says which part of the year the statement holds in full. Partial means something is missing, such as older fills or deposits and withdrawals.
- **Result**: **Realized**, **Fees**, **Funding**, **Net**.
- **Money in and out**: **Deposits**, **Withdrawals**, and transfers in and out when there were any.
- **Lines**: **Orders**, **Funding**, **Moves**.

How it counts:

- **Orders**: one line per order per UTC day: size, average price, realized profit or loss (before fees) and the trading fee. Opening orders show 0 realized but still carry their fee.
- **Funding**: one line per market, day and direction (**Funding received** or **Funding paid**).
- **Net** = realized − trading fees + funding. Withdrawal and transfer fees are totalled separately, not in **Net**.
- Fees paid in a token other than USDC are listed but left out of the USD totals.
- Moves between your own balances inside the account are left out.

### Your files

- **Also in**: adds a second currency next to USD, each line at the European Central Bank (ECB) rate of its day (or the last earlier published rate). Pick **USD only** or one of 25 currencies; EUR is the default. This browser remembers your choice.
- **Download CSV**: the whole year. Info rows first (account, period covered, rate source), then every line, then the totals.
- **Save as PDF**: opens your browser's print window with a printable statement.

Statements go back to the year your history starts (2023 at the earliest).

## How far back it goes

Hyperliquid only keeps your newest 10,000 fills. Arcto keeps its own copy of your fills and funding, so your history grows from there. If older fills were already gone, the page says from which date it's complete, for example "From 3 Dec 2025: Hyperliquid keeps only your newest 10,000 fills." The trade list holds your newest 20,000 trades.

The bottom line shows when history was last **Updated**. The page also updates by itself when you open it. Select **Update** to pull your newest trades now (once every 30 seconds). It also shows how many trades are still open, linking to [Positions](https://app.arcto.markets/positions).

## Spaces

History shows one Space at a time: the one you're using. With more than one Space, its name shows above the page title. Each Space has its own trades, notes and statement. To see another, switch Space from the account menu.

Trades, Calendar and Insights use your device's time zone. Tax uses UTC, so a trade near midnight can land on a different day, or year, in the statement.
