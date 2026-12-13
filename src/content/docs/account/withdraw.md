---
title: "Withdraw"
description: "Send USDC from your Arcto account to one of your saved addresses on Arbitrum, in minutes. Hyperliquid charges a $1 fee. Needs two-factor."
section: "Account & money"
order: 4
---

**Withdraw** sends USDC from your Hyperliquid balance to **one of your saved addresses on Arbitrum**. It arrives in
minutes. Hyperliquid charges a **$1** fee.

You need [two-factor](/docs/account/two-factor) on. If it's off, the withdrawal turns it on first.

## Steps

1. Select **Withdraw**.
2. Type the amount (or **Max**). It must be more than the $1 fee and no more than what you can withdraw.
3. Pick one of your **saved addresses** (or **Add address**, see below).
4. Check the summary: **Amount**, **Fee**, **You receive**, the full address, network **Arbitrum**.
5. Select **Withdraw** and enter your two-factor code (unless you turned **Withdraw** off under **Ask for the code
   when you** in Account › Security).

USDC arrives on Arbitrum in minutes. **Withdrawals can't be reversed.**

## Saved addresses

Withdrawals only go to addresses you saved. Add them in **Withdraw → Add address** or **Account → Security →
Withdrawal addresses**. Adding one asks your two-factor code.

- **A new address is ready 24 hours after you add it.** If someone ever got into your account, they couldn't send your
  money to their own address right away: you get a notice on every device and can remove it in time.
- **Your first address is ready at once** when you add it within an hour of signing up and haven't withdrawn yet.
- Once an address is ready, every withdrawal to it is instant (minutes). Removing an address is instant.
- Up to 10 addresses.

Your money is always yours: you can also [back up your wallet's key](/docs/account/back-up) and open it in any EVM wallet.

## What you can withdraw

Only money that isn't holding up an open trade. Cash out a trade to free its money.

## Addresses the form refuses

| Message | Why |
| --- | --- |
| "Not an EVM address" | It isn't a 0x… address |
| "Checksum doesn't match. Paste it again" | A letter changed while copying |
| "That's this account. Pick another address" | Your own wallet has no screen to move it on |
| "That's an Arcto wallet. Pick your own address" | It belongs to Arcto, not to you |
| "That's the zero address" | Nothing can come back from it |

Use an address that can receive USDC on Arbitrum: your own wallet, or an exchange deposit address that supports USDC on Arbitrum.

Each withdrawal shows in **Recent activity** under Account › Security.
