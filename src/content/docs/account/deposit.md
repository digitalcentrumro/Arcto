---
title: "Deposit"
description: "Add money to your Arcto account from a wallet you already have, in any token on 45+ networks. It arrives as USDC on Hyperliquid."
section: "Account & money"
order: 3
---

Money you deposit lands as **USDC on Hyperliquid**, in the wallet of the Space you're using. That's the balance you trade with.

Select **Add money** (in the header, the account menu, or [Account › Money](https://app.arcto.markets/account#acct-money)), then pick one of two tabs.

## From a wallet

Pay from a wallet in your browser, such as MetaMask or Rabby. EVM wallets only.

1. Select the wallet and approve the connection. It **only pays**: it isn't linked to your account and is forgotten when you close the window.
2. Pick the **Network** and the token. Networks where your wallet holds tokens are listed first, and your tokens there show as choices; you can also paste a token address.
3. Type the amount (or **Max**; not offered for the network's own coin, which keeps some for gas).
4. Check **You get**: the USDC that lands in your account.
5. Select **Deposit** and confirm in your wallet.

It arrives in about a minute. The route is run by Relay.

## Send to address

1. Select **Send to address**. You see your Space's address and a QR code.
2. Send **native USDC on Arbitrum** to it from any wallet or exchange, at least 5 USDC.
3. It shows under **Arrived on Arbitrum, not moved yet**. Select **Move to trading**: it moves all of it.

Send only USDC on Arbitrum to this address. Other tokens or networks don't show here.

Sending from another Hyperliquid account? Send to the same address on Hyperliquid: it goes straight to your trading balance, with nothing to move.

## Deposit networks

| Way | Networks | Token |
| --- | --- | --- |
| From a wallet | Any EVM network Relay supports (45+), such as Arbitrum, Base, Optimism and Ethereum | Any token your wallet holds; it arrives as USDC |
| Send to address | Arbitrum | USDC |

The minimum is **5 USDC arriving**. Hyperliquid doesn't credit less.

## Fees

Arcto takes no fee on deposits. Relay and the network may charge their own costs; **You get** shows what arrives. Paying with USDC needs no gas: you sign a permit instead.

## Troubleshooting

| Message | What to do |
| --- | --- |
| "No browser wallet found. Use Send to address." | Install or unlock a browser wallet, or send USDC on Arbitrum to your address |
| "At least $5 must arrive" | Deposit more |
| "More than your balance" | Type a smaller amount |
| "Not enough balance or gas" | Add more of the token, or a little of the network's gas token |
| "Price impact too high. Try a smaller amount" | Deposit less at a time, or pay with a dollar token |
| "That's this account. Use another wallet" | The wallet you connected is your Arcto wallet. Pick another one |
| "Cancelled. Nothing was moved" | You rejected it in your wallet. Try again |

Turn on [two-factor](/docs/account/two-factor) before you deposit, if you haven't yet.
