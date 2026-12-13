---
title: "Social"
description: "Social on Arcto: crews with friends, 1 vs 1 duels, a weekly league, copying a trader, and gift links to give a friend money to trade. Plus public profiles and Go live."
section: "Markets"
order: 6
---

**Social** is trading with other people: a private crew, a duel, a weekly league, copying a trader, or a gift for a friend. Only a gift moves money to another person. Others see your results in %, not dollars (unless you turn on **Amounts** when sharing or streaming), and never your address.

Where to find it: [Social](https://app.arcto.markets/social) in the top bar. Tabs: **Crews · Duels · League · Copy trades · Gifts**.

Signed out, each tab shows how it works and **Sign in**.

## Crews

A crew is a private group of friends, joined by invite link only. Where to find it: [Social › Crews](https://app.arcto.markets/social?tab=crews).

- **Start crew**: give it a name (3 to 24 characters). You can start up to 3 crews and be in up to 10.
- A crew holds up to 20 members. Joining means members see your name and your trades in %, never amounts.
- **Invite friends** opens the Share sheet with the crew's invite link.

The crew card shows members' trades from the last 7 days. **Join** on someone's open trade opens Trade on the same market and side, at your own amount.

| Tab | What it shows |
| --- | --- |
| **Board** | This week's % on closed trades of $10 or more, after fees and funding |
| **Members** | Everyone in the crew. The starter can **Remove** anyone else |
| **Telegram** | The crew's linked Telegram group, or how to link one |

| Action | Who | What it does |
| --- | --- | --- |
| **Rename** | Starter | Changes the crew's name for every member |
| **New invite link** | Starter | Makes a new link. The old one stops working |
| **Leave crew** | Member | Takes you out of the crew |
| **Close crew** | Starter | Closes the crew for everyone |

### Link a Telegram group

Only the crew's starter can link a group, and only a group admin can add the bot:

1. On the **Telegram** tab, select **Link Telegram group**.
2. Add the Arcto bot named in the steps to your Telegram group (or use **Open Telegram**).
3. Send the `/link` command shown in the group. The code works once, for 10 minutes.

New trades of members with a public profile are then posted in the group 10 to 20 minutes after they open, each with a **Tail** button. Others are never posted. `/board` in the group shows this week's results of members with a public profile. One group per crew. The starter can **Unlink**; removing the bot unlinks too.

## Duels

One against one. Best % wins. No pot, nothing at stake. Where to find it: [Social › Duels](https://app.arcto.markets/social?tab=showdown).

1. **Opponent**: type a public profile name, or leave it empty for a link anyone can accept.
2. **Length**: **1 hour**, **1 day**, **3 days** or **1 week**.
3. Select **Send challenge** or **Make invite link**.

- An invite waits up to 48 hours. The duel starts when it's accepted.
- Score: % on trades opened and closed during the duel, $10 or more each, after fees and funding.
- Scored after it ends: **You won**, **You lost**, **A tie**, or **No result** if nobody closed a counted trade.
- At most 10 open duels. Accounts that look automated can't duel and aren't ranked.

The **Yours** tab lists your duels. A named opponent can **Accept** or **Decline**; the creator can **Cancel** while it waits. A finished duel has **Share result**.

## League

Weekly groups, fair for every size. No prizes: tiers and badges only. Where to find it: [Social › League](https://app.arcto.markets/social?tab=climb).

- Select **Join League**, then trade as usual. Join mid-week and you count from when you joined.
- Groups hold up to 30 people in the same tier. Tiers: **Base**, **Ridge**, **Summit**, **Peak**, **Aurora**.
- Your score: % on trades closed this week, $10 or more each, after fees and funding.
- Ranked every night, shortly after 01:00 UTC. A week starts Monday 00:00 UTC. The app shows both in your own time. At its end the top 5 of a group move up a tier and the bottom 5 move down (fewer in small groups).
- Your name shows only with a public profile; otherwise **Anonymous**. Accounts that look automated are not ranked.

The **Badges** tab shows what you earned. **Leave League** takes you out at once; your tier and badges are kept if you join again.

## Copy trades

Copy a trader's new trades into one of your Spaces, at your size. Where to find it: [Social › Copy trades](https://app.arcto.markets/social?tab=following).

### Start a copy

Open a trader's profile (from League, a crew, or **Find traders in League**), select **Copy trades**, and pick:

- **Space**: **New** by default, so the copy's results stay apart. A new Space starts empty: move money in after.
- **Budget**: $100, $250, $500 or $1,000.
- **Stop if down**: 10%, 20% or 30%.

Copying needs Auto trading on for that Space; if it's off, the sheet shows the switch, then **Start copying**. Copies use up to 5× your budget across all markets, and moves under $10 or 5% of your budget, whichever is more, are skipped ($25 for a $500 budget); the sheet shows the figure for your budget. One copy per Space.

### Your copies

The tab lists each trader you copy with **Budget**, **Stops at**, and **Result** (in %, your own $ under it). **Activity** shows what the copies did.

| Action | What it does |
| --- | --- |
| **Edit** | Changes budget and loss limit. New trades use the new budget; open ones stay as they are |
| **Stop**, then **Stop and close** | Closes the copied trades and ends the copy |
| **Remove** | Takes a stopped copy off the list |

The copy is closed and stops when the loss limit is reached, or when the trader turns copying off or goes private ("@name stopped sharing."). Past results don't promise future ones.

### Let others copy you

Turn on **Allow copying** (on this tab or in [Account](https://app.arcto.markets/account) › Profile). It is off by default and needs a public profile. Followers copy your trades at their own size and see %, never $. Your **Copy trades** button only shows once you have at least 20 closed trades over at least 14 days; before that your profile says "Not enough track record yet."

## Gifts

Give a friend money to trade, as a private link. Where to find it: [Social › Gifts](https://app.arcto.markets/social?tab=treat).

> **Not open everywhere yet.** Where gifts aren't open, the tab shows **Not available yet** and how they will work. No money moves.

### Give

1. Pick an **Amount**: $5, $10, $20 or $50.
2. Select **Make gift link**. If asked, confirm your location, then enter your [two-factor](/docs/account/two-factor) code.
3. Select **Send gift** and send the link by **Copy link**, **Telegram** or **WhatsApp**. **Give another** makes a new one.

- The gift comes from your trading balance and is held by a contract on HyperEVM. No one at Arcto can move it.
- No network fees for you: Arcto pays them. You only sign.
- You can give up to $100 a day in total, all your Spaces together. The day starts at 00:00 UTC; the app shows when that is in your own time.
- A link looks like `arcto.markets/g/<number>#<code>`. **Anyone with the link can claim it.** Send it to your friend only.
- The link is kept only on the device where you made it. There, your **Gifts** list has **Copy link** while the gift is open. Lost it? Nobody can claim the gift, and it comes back to you after 7 days.

### Claim

Your friend opens the link, signs in and selects **Claim** before the date shown (and confirms their location if asked). No two-factor code is needed, and Arcto pays the network fees. On mainnet, a friend new to Hyperliquid gets their account opened by Arcto, which pays Hyperliquid's new-account fee, so the whole gift arrives. The money goes to their trading balance, and Trade opens.

If it lands in their HyperEVM wallet instead, **Move to trading balance** finishes the move. On testnet, a friend whose address has no Hyperliquid mainnet account always gets it in their HyperEVM wallet.

### If it isn't claimed

A gift can be claimed for 7 days. After that it comes back to your trading balance by itself. While it's on its way, **Take back** in your **Gifts** list returns it at once.

| Your **Gifts** list shows | What it means |
| --- | --- |
| **Open until** a date | Your friend can still claim it |
| **Claimed by @name** · day and time | Claimed. The name shows only if your friend's profile is public; otherwise "a friend" |
| **Coming back to you** | The 7 days are over. **Take back** returns it now |
| **Back in your balance** | It came back to you |

## Go live

**Go live** is not a tab: it opens from your own public profile page (old `?tab=onair` links open it too). It makes an overlay of your open trades for streaming software such as OBS.

- **Delay** (**None**, 30 s, 1 min or 2 min) keeps viewers from trading ahead of you. **Amounts** shows dollars; **Look**, **Corner** and **Size** set the style.
- Select **Go live**, then **Copy overlay URL** into your streaming software. **Copy join link** lets viewers open the same trade at their own size. **New URL** replaces the address; **Turn off** stops it.

## Share

**Share** is not a tab either (old `?tab=clips` links open Crews). It is the Share sheet on trades, results, crews, duels, gifts and profiles: a card image, **Copy link**, **X**, **Telegram**, **WhatsApp** and **Image**. Gift links are private: no X.

A shared trade is a tail link: it opens the same trade, sized to whoever opens it, starting at no more than 10× leverage. With a public profile, **Amounts** adds $ next to %.

## Profiles and usernames

A public profile lives at `https://app.arcto.markets/p/<name>`: avatar, name, **Win rate**, **Average**, **Trades**, **Copying**, **Tailed**, and every closed trade of $10 or more in %, fees and funding included. Never an address or dollars. It has **Share**, and **Copy trades** when you allow it. A private profile shows "@name isn't public".

Set it up in [Account](https://app.arcto.markets/account) › Profile:

- **Username** (**Choose** or **Change**): 3 to 20 characters, letters, numbers and _, at least one letter, no _ at the start or end and no __. Some names are reserved. The first change is free, then one change per 30 days.
- **Avatar**: pick one from the set.
- **Public profile**: needs a username. Off by default; at sign-up you can tick **Make my profile public**.
