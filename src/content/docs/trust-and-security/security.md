---
title: "Security"
description: "How your Arcto account and wallet are protected, what we will never ask for, our official links, and how to avoid scams."
section: "Trust & security"
order: 1
---

Your money sits on Hyperliquid, in your account's wallet. Below: what protects it, what Arcto can and can't do, and how to spot scams that use our name.

## You stay in control

- **Arcto never holds your funds or your wallet's key.** Your balance and trades are on Hyperliquid. Your wallet's key is kept in Privy's secure key system; Arcto never sees it.
- **You can take your key with you.** [Back up](/docs/account/back-up) your wallet any time; the key also works directly on Hyperliquid.
- **Withdrawals go only to your saved addresses.** A new address is ready 24 hours after you add it, and every device gets a notice, so a stranger in your account can't send your money to themselves at once. Your first address, added within an hour of signing up, is ready at once. See [Withdraw](/docs/account/withdraw).
- **Two-factor guards the exits.** Adding or removing a withdrawal address, backing up your key, turning on or raising Auto trading and deleting your account always ask for your authenticator app or passkey. Withdrawals, joining a vault, sending a gift and removing a Space ask too; you can switch those off under **Ask for the code when you** in **Account → Security**. Switching one off asks for the code. See [Two-factor](/docs/account/two-factor).
- **We will never ask for your private key or a code.** Not in the app, not by email, not in Telegram or on X. Anyone who asks is a scammer.
- **Be wary of anyone who messages you first** asking you to sign in somewhere, or to "validate", "sync" or "claim" anything. Get help only through the official links below.

## What signs, and why

| What | What it does | Moves money? | Two-factor |
| --- | --- | --- | --- |
| Set up trading | Approves Arcto's fee (with a cap) and a browser trading key | No | No |
| Orders, cash out, target and stop | Signed by the browser trading key | Only within your trades | No |
| Auto trading | Approves the "Arcto Auto" key, which Arcto's server holds, within your limits | Only within your trades | Yes, to turn on or raise limits |
| Deposit | Your paying wallet pays, through Relay | Yes, into your account | No |
| Add or remove a withdrawal address | Your wallet signs to confirm it's you | No | Yes |
| Withdraw | Sends USDC to one of your saved addresses, on Arbitrum | Yes, out of your account | Yes, unless you switch it off |
| Back up | Shows your key in Privy's window | No | Yes |

### Trading keys

**Set up trading** approves a trading key in your browser, so trades go through without a window each time. The key can place and cancel orders, but it **can never withdraw or move your money**. It expires after 30 days, and a new one is set up when you trade again. It shows as **Trading key** in [Account → Trading](https://app.arcto.markets/account#acct-trading).

Anyone with access to your browser profile could trade with a key, so on a shared device sign out and clear the site data for app.arcto.markets.

**Auto trading** uses a second key, "Arcto Auto", that Arcto's server holds so your rules can run while you're away. Like the browser key, it can trade but never withdraw or transfer. Turning Auto trading off deletes it at once. See [Automate](/docs/markets/automate#auto-trading).

## Your account page

[Account → Security](https://app.arcto.markets/account#acct-security) shows where you're signed in (**Devices**) and **Recent activity**: sign-ins on new devices, two-factor changes, code choices, username changes, withdrawal addresses added or removed, withdrawals, key backups and Auto trading on or off. **Sign out all** is in **Account → Danger zone**. Check it if something looks wrong.

Security notices, like a new withdrawal address, also show in the bell at the top of the app and, if notifications are on, as a push on your devices.

## Official links

Only these addresses belong to Arcto:

| Link | What it is |
| --- | --- |
| [arcto.markets](https://arcto.markets) | About Arcto and Docs |
| [app.arcto.markets](https://app.arcto.markets) | The app: perps and your account |
| [arcto.markets/uptime](https://arcto.markets/uptime) | Service status and 90-day incident history |
| [@arctomarkets](https://x.com/arctomarkets) | X (Twitter) |
| [@arctomarketbot](https://t.me/arctomarketbot) | Telegram bot: your alerts and your crews' trades |

Bookmark app.arcto.markets and use the bookmark. Look-alike domains with extra letters, dashes or other endings are not ours. Arcto's only Telegram bot is **@arctomarketbot**, the one the app names when you link Telegram, in **Automate → Alerts** or a crew's **Telegram** tab. It only sends alerts and crew trades, and never asks for a key, a code or money. Any other bot that says it is Arcto is not ours.

## Where fees go

Every Arcto fee goes to Arcto's builder address on Hyperliquid. Your account approves it, with the most it can charge, when you set up trading.

Arcto does not send money or airdrops to traders at the moment. Anything that claims to come from Arcto and asks you to sign in, connect or pay to receive funds is a scam.

**The Arcto team will never:**

- message you first, on Telegram, X, Discord or email;
- ask for your private key, a two-factor code or a screenshot of your wallet;
- ask you to "validate", "sync", "rectify" or "migrate" an account;
- ask you to send funds to receive a refund or support;
- offer you a token, presale or airdrop in a private message.

Anyone doing these is impersonating us. Report them in a [support ticket](/docs/help/support-tickets).

## Sanctions screening

Wallet addresses are screened against sanctions lists, starting with the US Treasury's (OFAC) list of sanctioned crypto addresses. A listed address can't be used with Arcto. See [Regions and restrictions](/docs/trust-and-security/regions-and-restrictions#sanctions-screening-of-wallets).

## Token

Arcto has no token at the moment. Any token using the Arcto name today is not ours, and anyone selling or promoting one is not acting for Arcto.

## Avoiding phishing

- Check the address bar before you sign in, withdraw or back up.
- Never share the key you back up. Anyone with it controls the wallet.
- Never share a two-factor code. You only type it in the app, for your own actions.
- Don't click "claim", "airdrop" or "migration" links in DMs, replies or ads.
- Ignore anyone offering support in private messages. Use a [support ticket](/docs/help/support-tickets).
- Check the address twice before you save it for withdrawals. Withdrawals can't be reversed.
- A withdrawal address you didn't add? Remove it in **Account → Security** and sign out other devices.

## Third-party risk

Hyperliquid, Relay, Privy, wallets, networks and data providers are run by others. Their smart contracts and bridges can have bugs or be exploited, and Arcto doesn't control them. Transactions are generally irreversible once confirmed.

### Services Arcto uses

| Service | What it does |
| --- | --- |
| Hyperliquid | Perps: your balance, orders and trades |
| Privy | Sign-in, two-factor, and your account's wallet |
| Relay | Deposits into your account |
| Alchemy | Blockchain data |
| OpenRouter | The news briefs and Arcto Assistant |
| Cloudflare | Network protection, your approximate location for [region rules](/docs/trust-and-security/regions-and-restrictions), and bot checks |

### AI news briefs

The short briefs on news stories are written by an AI model through OpenRouter, from the public article, once for everyone. Nothing about you or your account is sent. The brief only summarises the story; it never signs anything and never gives advice.

### Arcto Assistant

[Arcto Assistant](/docs/help/arcto-assistant) answers from these docs through OpenRouter. It sees what you type and the page you're on. It sees your account only if you turn on **Let Assistant see my account** for that chat, and then only a read-only summary: balances, open trades and orders, shortened addresses. It can't trade, move money, change settings or send anything for you. A ticket it drafts is sent only when you select **Send ticket**. Its links only ever go to Arcto's own website and app. It never asks for codes, passwords or keys; never give them to anyone.

## Audits of the protocols we use

Arcto has no smart contracts of its own. Your money and trades run on these, and each one publishes its own security audits:

| Protocol | What it does in Arcto | Audits |
| --- | --- | --- |
| Hyperliquid | Perps | [Audits](https://hyperliquid.gitbook.io/hyperliquid-docs/audits) (Zellic) |
| Relay | Deposits | [Contract audits](https://docs.relay.link/security/contract-audits) (Zellic, Certora) |
| Privy | Sign-in, two-factor and your account's wallet | [Security](https://docs.privy.io/security): SOC 2 Type II, audits by Cure53, Zellic and Doyensec |

These are the protocols' own audits, not an audit of Arcto.

## Reporting a bug or security issue

Arcto is open source. Report a bug as an issue in its GitHub repository. Report a security issue privately, as the repository's SECURITY.md describes, never in a public issue. Never include your private key or a two-factor code in a report.
