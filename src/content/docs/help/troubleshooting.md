---
title: "Troubleshooting"
description: "Fixes for sign-in, two-factor, deposits, withdrawals and perps problems."
section: "Help"
order: 2
---

Find your problem below. If something looks broken for everyone, check the [Status](https://arcto.markets/uptime) page first.

## Sign-in

- **No code by email:** check your spam folder and ask for a new one.
- **A different, empty account:** you signed in with another email or Google account. Sign out and use the first one.
- **Signed out by itself:** sessions end after a while, or when someone selects **Sign out all** (in **Account → Danger zone**). Sign in again, then check **Devices** and **Recent activity** in [Account → Security](https://app.arcto.markets/account#acct-security).

Sign-in is run by Privy. See [Sign in and your account](/docs/account/sign-in).

## Two-factor

- **Lost your phone:** use your other method (a passkey or an authenticator app). That's why adding both helps. See [Two-factor](/docs/account/two-factor).
- **The code is refused:** check your device's clock is right, and use the newest code.

## Deposits

| Problem | Fix |
| --- | --- |
| "No browser wallet found. Use Send to address." | Unlock or install a browser wallet, or send USDC on Arbitrum to your address |
| "Min 5 USDC" | Hyperliquid doesn't credit less than 5 USDC |
| "Not enough balance or gas" | Add more of the token you pay with, or a little of the network's gas token |
| USDC sent to your address doesn't show as balance | Select **Move to trading** under **Send to address** |

See [Deposit](/docs/account/deposit).

## Withdrawals

| Problem | Fix |
| --- | --- |
| "More than the $1 fee" | Withdraw more than Hyperliquid's $1 fee |
| "More than you can withdraw" | Money in open trades can't be withdrawn. Cash out first |
| "Withdrawals go only to saved addresses" | Select **Add address**. A new address is ready 24 hours after you add it |
| A saved address shows "Ready in … h" | It is still in its 24-hour wait. It can't be picked until it shows **Ready** |
| "That address isn't ready" | It was removed, or isn't ready yet. Pick a ready address |
| "Turn on two-factor first." | Turn on two-factor in **Account → Security**, then add the address |
| "Checksum doesn't match. Paste it again" | Copy the address again from its source |
| "That's this account. Pick another address" | Save a different wallet or an exchange address |
| "That's one of your Spaces. Use Move." | Use **Move** to send USDC between your own Spaces |

See [Withdraw](/docs/account/withdraw).

## Perps problems

| Problem | Fix |
| --- | --- |
| "Not available where you are" | Perps are blocked in some regions. See [Regions and restrictions](/docs/trust-and-security/regions-and-restrictions) |
| No balance to trade | Select **Add money**. See [Deposit](/docs/account/deposit) |
| "Browser storage is blocked" | Arcto keeps a trading key in this browser. Allow site data for app.arcto.markets, then try again |
| Order rejected for size | Hyperliquid's minimum is $10 of position size |

See [Perps](/docs/trading/perps).

## Still stuck?

Ask [Arcto Assistant](/docs/help/arcto-assistant). For a problem with your account, open a [support ticket](/docs/help/support-tickets) in **Account → Support**. Found a bug? Report it as an issue in Arcto's GitHub repository. Include your username or account address and what you tried. Never share your private key or a two-factor code: we will never ask for them.
