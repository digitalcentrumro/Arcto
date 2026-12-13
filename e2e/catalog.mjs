/**
 * Arcto test catalog (owner, 8 Dec 2026: "0 manual testing"). Every feature, the features it touches (`links`), its unit
 * tests (`unit`: files in tests/), and its cases: what the user does, what must happen, what would break it, and which
 * automated test covers it. `scripts/test-app.mjs` runs the whole app, one feature, or a feature with everything linked
 * to it; `--gaps` lists cases nothing covers yet. Rule (AGENTS.md): a new feature or change adds its cases here first.
 *
 * Case: { id, does, expect, breaksIf, covered: 'unit:<file>' | 'ui:<tag>' | 'live:<tag>' | null }
 *  - unit: tests/<file>.test.ts (vitest, against the code, no network)
 *  - ui:   e2e/app or e2e/public specs tagged @<tag> (a real browser on the local app, signed in as the test account)
 *  - live: e2e/live specs tagged @<tag> (real testnet orders and state changes, run on purpose)
 */

/** @typedef {{ id: string, does: string, expect: string, breaksIf: string, covered: string | null }} Case */
/** @typedef {{ id: string, name: string, links: string[], unit: string[], cases: Case[] }} Feature */

/** @type {Feature[]} */
export const FEATURES = [
  {
    id: 'site', name: 'Main site and docs', links: ['assistant'],
    unit: ['site', 'two-sites', 'site-open-redirect', 'docs-facts', 'docs-links', 'deposit-networks', 'brand', 'phase5-places', 'arctic-snow', 'footer-build'],
    cases: [
      { id: 'site-logo-domain', does: 'Look at the logo anywhere (header, footer, docs, share cards, link previews, clip videos, the branding kit)', expect: 'It reads arcto.markets: arcto large, .markets smaller on the same baseline with an Electric Blue dot; narrow headers show arcto alone', breaksIf: 'logo-paths loses WORDMARK_MARKETS or Logo goes back to the Markets label', covered: 'unit:brand' },
      { id: 'site-footer-build', does: 'Scroll to the footer (either site, either theme)', expect: 'It builds itself once: on Cream Day the range rises from the ground out of dust (no sun) and stops drawing when built; the logo draws in and the columns rise; a train runs under Built on audited rails; the bug walks, the envelope jiggles, the X turns; loops pause when the footer leaves the screen; nothing moves with reduced motion', breaksIf: 'the observer, data-live gating, FooterRange build/active, or the arctic build uniforms', covered: 'unit:footer-build' },
      { id: 'site-snow', does: 'Watch the light theme’s mountain scene (presentation hero, app background)', expect: 'Light snow falls top to bottom at three depths and fades as it settles on the ridges; Still or reduced motion freezes it', breaksIf: 'the flake offset sign, the landing masks, or a backtick in the shader source', covered: 'unit:arctic-snow' },
      { id: 'site-pages', does: 'Open every main-site page', expect: 'Each answers 200 and renders its heading with no app error', breaksIf: 'a route, layout or import breaks', covered: 'ui:site' },
      { id: 'site-docs-links', does: 'Follow every /docs link in docs and in the app', expect: 'Each names a page that exists', breaksIf: 'a page is renamed or removed', covered: 'unit:docs-links' },
      { id: 'site-docs-facts', does: 'Read numbers in the docs', expect: 'Each equals the code constant that enforces it', breaksIf: 'a limit, fee or timing changes on one side only', covered: 'unit:docs-facts' },
      { id: 'site-fee-table', does: 'Open the home page Tiers and Fees', expect: 'Each tier card shows its fee and post-only fee; the Fees table shows market, Maker only (with its % less), stocks rates from fee-rules, no tier rows; the header links to Tiers', breaksIf: 'fees change in code only', covered: 'ui:site' },
      { id: 'site-ways-split', does: 'Read the ways list on the home page', expect: '"N ways to trade" (Trade, Invest and Protect) then "M tools around your trades", counted from the registry; tickers without a dex prefix', breaksIf: 'a mode is added or regrouped', covered: 'ui:site' },
      { id: 'site-hero-words', does: 'Open the home page', expect: 'The headline rolls through markets; with reduced motion it reads "Trade anything like nowhere else."', breaksIf: 'the rotating word breaks or loops on reduced motion', covered: 'ui:site' },
      { id: 'site-docs-start', does: 'Open /docs', expect: '302 to Getting started › Introduction (query kept); no Ask Arcto button on docs pages', breaksIf: 'the docs home comes back or the Assistant is mounted in DocsShell', covered: 'ui:site' },
      { id: 'site-default-light', does: 'Open the presentation site, the docs and the app as a new visitor', expect: 'Light (Cream Day) on all three; after choosing Dark, Dark on both sites', breaksIf: 'AppLayout falls back to dark or ignores the shared theme cookie', covered: 'ui:site' },
      { id: 'site-g-link', does: 'Open arcto.markets/g/<id>#secret', expect: '301 to the app Gifts tab for that gift, the secret kept', breaksIf: 'the router drops /g', covered: 'unit:treat-flow' },
      { id: 'site-region-block', does: 'Visit from a blocked country', expect: 'The branded "not available in your region" page', breaksIf: 'geo rules or the page break', covered: 'unit:edge-geo' },
      { id: 'site-no-legal-pages', does: 'Open /terms-and-conditions, /privacy-and-gdpr-policy, /cookies-policy or /contact', expect: 'Not served (no redirect, not in the sitemap, no footer links)', breaksIf: 'a removed page or its link comes back', covered: 'unit:two-sites' },
      { id: 'site-geo-unverified', does: 'Call a production server with geo-blocking on but no EDGE_SECRET, sending a made-up country header', expect: 'Perps stay off ("unverified"); with the secret set and matched, the country counts', breaksIf: 'country headers are trusted without proof they came through Cloudflare', covered: 'unit:edge-geo' },
    ],
  },
  {
    id: 'signup', name: 'Sign-in and account set-up', links: ['account', 'trading-setup', 'profile'],
    unit: ['privy-auth', 'privy-email', 'perps-accounts', 'perps-account-provider', 'perps-account-routes', 'usernames', 'turnstile-hosts'],
    cases: [
      { id: 'signup-login', does: 'Sign in with email + one-time code', expect: 'Signed in; session cookie set; account page shows @username', breaksIf: 'Privy origin, session exchange or cookie breaks', covered: 'ui:signup' },
      { id: 'signup-setup', does: 'First sign-in: keep the suggested name, confirm location', expect: 'Account ready; no Terms step (open source: no Terms to accept)', breaksIf: 'username route fails or a Terms step comes back', covered: 'unit:perps-account-routes' },
      { id: 'signup-public-optin', does: 'Tick "Make my profile public" at set-up', expect: 'Profile public afterwards; unticked by default', breaksIf: 'identity save fails or default flips', covered: 'ui:signup' },
      { id: 'signup-not-now', does: 'Press Not now on set-up', expect: 'Signed out', breaksIf: 'logout path breaks', covered: 'ui:signup' },
    ],
  },
  {
    id: 'account', name: 'Account page (Profile, Spaces, Money, Security, Alerts, Trading, Support, Danger zone)', links: ['spaces', 'withdraw', 'deposit', 'security', 'support', 'deletion'],
    unit: ['perps-account-ui', 'account-identity', 'account-wallets', 'balances', 'wallets-client', 'app-nav'],
    cases: [
      { id: 'account-tabs', does: 'Open each Account tab', expect: 'Each renders with no error and no failing API', breaksIf: 'a section crashes', covered: 'ui:account' },
      { id: 'account-header', does: 'Read the account header', expect: '@username, 2FA chip, Spaces count, Portfolio value (every Space)', breaksIf: 'session or balance read breaks', covered: 'ui:account' },
    ],
  },
  {
    id: 'spaces', name: 'Spaces (wallets)', links: ['account', 'trade-now', 'positions', 'auto-trading'],
    unit: ['account-wallets', 'remove-space', 'wallets-client'],
    cases: [
      { id: 'spaces-create', does: 'New Space, name it', expect: 'Up to 5; the new one listed', breaksIf: 'Privy wallet creation or the slot limit breaks', covered: 'unit:account-wallets' },
      { id: 'spaces-switch', does: 'Switch Space in the account menu', expect: 'Balances, positions and trading follow the Space', breaksIf: 'address switch leaks the old Space', covered: 'ui:spaces' },
      { id: 'spaces-copy', does: 'Copy a Space address', expect: 'Address on the clipboard, toast', breaksIf: 'button wiring', covered: 'ui:spaces' },
      { id: 'spaces-move', does: 'Move USDC to another Space', expect: 'usdSend (default) or sendAsset spot→spot (unified)', breaksIf: 'unified detection', covered: 'unit:perps-rewire' },
      { id: 'spaces-remove', does: 'Remove an empty Space', expect: 'Refused while it holds positions/orders; works on testnet (io dex skipped)', breaksIf: 'a dex the network lacks is read', covered: 'unit:remove-space' },
      { id: 'spaces-backup-close', does: 'Back up a Space’s wallet (Remove, or Account › Backup Wallet), then close Privy’s key window with ✕ or Escape', expect: 'The backup step counts as done: "I saved the key" unlocks; never a spinner that never ends', breaksIf: 'waiting on Privy’s export promise, which never settles on close (8 Dec 2026)', covered: 'live:spaces' },
    ],
  },
  {
    id: 'deposit', name: 'Add money', links: ['account', 'trading-setup'],
    unit: ['deposit-rules', 'deposit-networks', 'relay-proxy', 'wallet-tokens'],
    cases: [
      { id: 'deposit-sheet', does: 'Open Add money', expect: 'From a wallet / Send to address; 45+ networks; testnet note on testnet', breaksIf: 'chain registry or sheet breaks', covered: 'ui:deposit' },
      { id: 'deposit-min', does: 'Enter under $5', expect: '"At least $5 must arrive"', breaksIf: 'rule drift', covered: 'unit:deposit-rules' },
      { id: 'deposit-proxy', does: 'Quote a deposit to someone else', expect: 'Relay proxy refuses (403)', breaksIf: 'proxy allows other recipients', covered: 'ui:site' },
      { id: 'deposit-first-money', does: 'First money lands in a new Space', expect: 'Trading set-up runs once by itself', breaksIf: 'useMoneyReady condition', covered: 'live:deposit' },
    ],
  },
  {
    id: 'withdraw', name: 'Withdraw and saved addresses', links: ['security', 'account', 'notifications'],
    unit: ['withdraw-rules', 'safety', 'safety-routes', 'safety-ui', 'withdraw-alerts', 'withdraw-code-off'],
    cases: [
      { id: 'withdraw-owner-exception', does: 'The owner adds the builder address to their withdrawal addresses', expect: "Only the account and address named in WITHDRAW_BOOK_EXCEPTION: saved and ready at once (2FA, sanctions, alert and log still apply); every other account is refused that Arcto wallet and every other address waits 24 h", breaksIf: 'bookException widens or addBookAddress skips the checks', covered: 'unit:safety' },
      { id: 'withdraw-only-saved', does: 'Open Withdraw', expect: 'Only saved addresses; not-ready ones disabled with "Ready in …"', breaksIf: 'book check bypassed', covered: 'unit:safety' },
      { id: 'withdraw-add-address', does: 'Add an address', expect: '2FA + signature; ready in 24 h (first in first hour instant); screened; pushed', breaksIf: 'step-up, delay or screening breaks', covered: 'unit:safety' },
      { id: 'withdraw-code-off', does: 'Withdraw with the Withdraw code switched off', expect: 'No code while 2FA is on; asks again if 2FA was removed', breaksIf: 'requireMfaFor logic', covered: 'unit:withdraw-code-off' },
      { id: 'withdraw-history', does: 'Look at Recent activity after a withdrawal', expect: '"Withdrawal $X" with the amount', breaksIf: 'event detail key drift', covered: 'unit:perps-account-ui' },
      { id: 'withdraw-money-left', does: 'Money leaves a Space outside the app', expect: 'Push + bell "money left your account"', breaksIf: 'withdraw watch breaks', covered: 'unit:withdraw-alerts' },
    ],
  },
  {
    id: 'security', name: 'Two-factor, code settings, step-up, devices', links: ['withdraw', 'auto-trading', 'deletion', 'gifts', 'earn-vaults'],
    unit: ['step-up', 'code-prefs-routes', 'wallet-signature', 'csrf', 'rate-limit', 'perps-account-ui'],
    cases: [
      { id: 'sec-backup-one-code', does: 'Back up a Space key with two-factor on', expect: "One code, in Privy's key window, then the key; our own check only turns two-factor on first when it is off", breaksIf: 'BackupWallet calls requireMfa again before exportWallet', covered: 'unit:perps-account-ui' },
      { id: 'security-2fa-manage', does: 'Manage / Add email / Add Google / Change email', expect: 'Privy window opens; account re-read after', breaksIf: 'manageSignIn wiring', covered: 'ui:security' },
      { id: 'security-code-prefs', does: 'Switch an optional code off', expect: 'Needs code + signature; saved; that action stops asking', breaksIf: 'relax step-up', covered: 'unit:code-prefs-routes' },
      { id: 'security-always', does: 'Add address / Auto on / backup / delete', expect: 'Always asks the code', breaksIf: 'ALWAYS_CODE bypass', covered: 'unit:step-up' },
      { id: 'security-devices', does: 'Sign out a device / all', expect: 'Sessions ended', breaksIf: 'session revoke', covered: 'unit:perps-account-routes' },
    ],
  },
  {
    id: 'trading-setup', name: 'Trading key set-up', links: ['trade-now', 'deposit', 'signup'],
    unit: ['perps-rewire', 'engine-client', 'builder-minimum'],
    cases: [
      { id: 'setup-auto', does: 'Sign up, then first money arrives', expect: 'Builder fee + key approved once, no surprise prompts after', breaksIf: 'auto set-up conditions', covered: 'live:trading-setup' },
      { id: 'setup-manual', does: 'Account › Trading › Set up trading', expect: 'Approves; "Not set up" disappears', breaksIf: 'approveTrading', covered: 'live:trading-setup' },
      { id: 'setup-location', does: 'Set up trading in a new browser', expect: '"Before you trade" asks once per browser; Continue only once ticked, then the signatures', breaksIf: 'attest gate', covered: 'live:trading-setup' },
      { id: 'setup-builder-minimum', does: 'Set up trading while Arcto’s builder holds under 100 USDC', expect: 'Never silent: Admin shows the builder under (or near) the minimum; the live suite fails; with a builder set, the user’s approved fee is > 0', breaksIf: 'builder underfunded (skipped when the build sets no builder)', covered: 'live:trading-setup' },
    ],
  },
  {
    id: 'markets-hub', name: 'Markets hub', links: ['trade-now', 'baskets', 'social'],
    unit: ['markets-hub', 'markets-hub-ui', 'movers', 'markets-registry', 'markets-routing', 'explore-previews', 'basket-line'],
    cases: [
      { id: 'hub-render', does: 'Open Markets', expect: 'Search, Explore Arcto (places, features, live previews), Your Space, Popular, News', breaksIf: 'hub API or registry', covered: 'ui:markets-hub' },
      { id: 'hub-search', does: 'Search a coin and open it', expect: 'Goes to Trade on that coin', breaksIf: 'routing', covered: 'ui:markets-hub' },
      { id: 'hub-nav-groups', does: 'Use the app’s top bar', expect: 'Markets ▾ (Trade, Baskets, Automate), My Positions only when signed in, Earn ▾ (Harvest, Mirror), Social ▾ (its 5 tabs); each label opens its page, pointing at it opens a small menu (icon and name); phones: Markets, Trade, Baskets, Automate, Earn, Social in the row', breaksIf: 'site-nav.ts or NavMenu', covered: 'unit:app-nav' },
      { id: 'hub-basket-line', does: 'Look at Ready-made baskets', expect: 'Each card’s background is its own 7-day line in its colour (built with the server snapshot from 4-hour candles, cached 30 min); without enough history, its icon big and faint', breaksIf: 'hub snapshot, parseBasket dropping line, or BasketLine', covered: 'unit:basket-line' },
      { id: 'hub-basket-open', does: 'Look at Ready-made baskets', expect: 'Every card says "Open <basket> →" at its bottom right', breaksIf: 'the basket card footer', covered: 'ui:markets-hub' },
      { id: 'hub-heading-counts', does: 'Read the Markets heading', expect: '"12 ways to trade, 10 tools on your side", counted from the registry (Trade, Invest and Protect open a trade)', breaksIf: 'a mode is added or regrouped and the count is typed by hand', covered: 'unit:markets-registry' },
      { id: 'hub-explore-preview', does: 'Point at a place, then a feature, in Explore Arcto', expect: 'Its features list, then a live preview of that feature (its chart and ticket, real prices); the card never changes size', breaksIf: 'a preview breaks or the panel resizes', covered: 'ui:markets-hub' },
      { id: 'hub-explore-only-open', does: 'Click a place, a feature, a button and a link inside a preview', expect: 'Nothing navigates or asks to sign in; only "Open <place>" and the preview’s "Open <feature>" go to the product', breaksIf: 'a preview button or link is wired to the product', covered: 'ui:markets-hub' },
      { id: 'hub-explore-no-account', does: 'Open previews while signed in', expect: 'No Sign in button in any preview; a preview acts on no account (it sees a signed-out one)', breaksIf: 'a preview reads the real account and its buttons save rules or orders', covered: 'ui:markets-hub' },
      { id: 'hub-explore-equal-cards', does: 'Open the Trade and Automate previews', expect: 'The chart card and the ticket card are the same height', breaksIf: 'preview layout CSS', covered: 'ui:markets-hub' },
      { id: 'hub-explore-light', does: 'Open Markets', expect: 'The page carries none of the products’ code: each place’s previews download when it is pointed at; a preview runs only on screen (stops when scrolled away) and never refreshes on a timer', breaksIf: 'a static import of a mode or preview file in the Explorer, or polling in a preview', covered: 'unit:explore-previews' },
      { id: 'hub-explore-offscreen', does: 'Scroll past Explore Arcto and back', expect: 'The preview stops off screen and comes back when the card is in view', breaksIf: 'the on-screen check', covered: 'ui:markets-hub' },
      { id: 'hub-explore-examples', does: 'Look through the Autopilot, Protect, Alerts, Harvest, Mirror and Social previews', expect: 'Replay is shown but inert; Protect comes filled in with an example; no "can arrive late" line on Alerts and no price-gap note on Harvest; Mirror shows an example line, not a leader’s own note; example names start with a capital', breaksIf: 'a preview shows raw or test data', covered: 'ui:markets-hub' },
      { id: 'hub-explore-phone', does: 'Open Markets on a phone (390 px) and tap a feature', expect: 'No preview; each feature is a row with a chevron; tapping it opens the feature', breaksIf: 'the phone breakpoint or the row links', covered: 'ui:markets-hub' },
      { id: 'hub-news-carousel', does: 'Use the News row', expect: '5 stories per view on a 1366 px screen, arrows to move, no pagination, no story count', breaksIf: 'carousel CSS or arrows', covered: 'ui:markets-hub' },
      { id: 'hub-news-trade', does: 'Read a story that names a market', expect: 'The reader’s button reads "Trade" then the asset’s icon and name, and opens Trade on it', breaksIf: 'the reader button', covered: 'ui:markets-hub' },
    ],
  },
  {
    id: 'trade-now', name: 'Trade › Now (market order)', links: ['positions', 'history', 'loss-limit', 'trading-setup', 'notifications', 'fees'],
    unit: ['trade-screen', 'perps-app', 'engine-execute', 'engine-plan', 'after-fees', 'fee-tiers', 'round-price', 'perps-pace-more'],
    cases: [
      { id: 'trade-ticket', does: 'Pick coin, Up/Down, amount, leverage', expect: 'Most you can lose, trade size, fees and "ends if" update', breaksIf: 'sizing math', covered: 'unit:after-fees' },
      { id: 'trade-open', does: 'Open $10 Up BTC', expect: 'Isolated position on Hyperliquid at the chosen leverage, shown in Your BTC trade (builder fee as tier only when the build sets a builder)', breaksIf: 'order path, key, fee approval', covered: 'live:trade-now' },
      { id: 'trade-tp-sl', does: 'Open with target and stop', expect: 'Reduce-only TP/SL resting at the right prices', breaksIf: 'exit price math', covered: 'live:trade-now' },
      { id: 'trade-cash-out', does: 'Cards & results › Cash out › Cash out', expect: 'Its window shows what you put in; position and its target/stop gone on Hyperliquid', breaksIf: 'close path', covered: 'live:trade-now' },
      { id: 'trade-no-money', does: 'Open with $0 balance', expect: 'Button says Add money', breaksIf: 'balance gating', covered: 'ui:trade-now' },
      { id: 'trade-layout', does: 'Open the ticket on 1280×800 … 2560×1440 and a portrait screen', expect: 'Target profit / Stop loss fully visible and clickable at rest, never under the footer or its fade', breaksIf: 'ticket height, sticky footer, breakpoints', covered: 'ui:layout' },
      { id: 'trade-figures-readable', does: 'Read any figure with a screen reader', expect: 'The full value (e.g. "$500.00") is read', breaksIf: 'NumberFlow without a readable copy', covered: 'ui:trade-now' },
      { id: 'trade-coin-switch', does: 'Switch coin', expect: 'Chart and price follow the coin without glitches', breaksIf: 'chart key per coin', covered: 'ui:trade-now' },
      { id: 'trade-hip3-link', does: 'Open /trade?market=xyz:NVDA (a stock on a HIP-3 dex)', expect: 'Trade opens on NVDA, not BTC, even while the stock markets are still loading', breaksIf: 'the fallback to BTC runs before HIP-3 markets load', covered: 'ui:trade-now' },
    ],
  },
  {
    id: 'trade-price', name: 'Trade › At a price (limit, Maker only)', links: ['trade-now', 'positions', 'fees'],
    unit: ['after-fees', 'engine-plan'],
    cases: [
      { id: 'price-fees', does: 'Choose Maker only', expect: 'Review shows maker fee + post-only rate', breaksIf: 'fee display drift', covered: 'unit:after-fees' },
      { id: 'price-rest', does: 'Place a limit away from the price', expect: 'Resting order listed, cancellable', breaksIf: 'order path', covered: 'live:trade-price' },
    ],
  },
  {
    id: 'trade-steps', name: 'Trade › In steps', links: ['trade-now', 'positions'], unit: ['mode-steps', 'tagged-open'],
    cases: [{ id: 'steps-place', does: 'Place 3 steps down to −10%', expect: 'Post-only ladder, attributed to In steps', breaksIf: 'ladder math', covered: 'unit:mode-steps' }],
  },
  {
    id: 'trade-twap', name: 'Trade › Over time', links: ['trade-now', 'positions', 'loss-limit'], unit: ['twap', 'twap-attribution'],
    cases: [{ id: 'twap-run', does: 'Run 5m Over time', expect: 'Progress, Cancel; no Arcto fee', breaksIf: 'TWAP API', covered: 'unit:twap' }],
  },
  {
    id: 'trade-avsb', name: 'Trade › A vs B', links: ['positions'], unit: ['mode-rivals'],
    cases: [{ id: 'avsb-open', does: 'Open a pair and set a goal', expect: 'Two legs, Set goal works', breaksIf: 'pair sizing', covered: 'unit:mode-rivals' }],
  },
  {
    id: 'portfolio', name: 'Portfolio value across Spaces (header, Positions, Account, Trade)', links: ['positions', 'spaces', 'trade-now', 'account', 'earn-vaults'], unit: ['portfolio-money'],
    cases: [
      { id: 'pf-sum', does: 'Read the portfolio for one Space or every Space', expect: 'Portfolio value = Available + In trades (at cost) + Open P/L (+ In vaults + Coins), to the cent; Position size apart', breaksIf: 'a screen reads its own figure, or In trades takes Hyperliquid’s margin (P/L included)', covered: 'unit:portfolio-money' },
      { id: 'pf-same', does: 'Compare the header and Positions (Every Space)', expect: 'The same Portfolio value; the header panel breaks it down the same way, then each Space with its value and what’s available', breaksIf: 'the header or Positions stops reading the shared money (PortfolioMoney)', covered: 'ui:portfolio' },
      { id: 'pf-scope', does: 'With several Spaces, switch Positions between Every Space and one', expect: 'Figures, exposure and the value line follow the choice; Every Space adds the Spaces’ value lines over time', breaksIf: 'sumPortfolios or the switch', covered: 'unit:portfolio-money' },
      { id: 'pf-pages', does: 'Open Account › Money and Trade', expect: 'Account: Portfolio value (every Space) at the top; Money: this Space’s value, what’s available and in trades, of the total; Trade: Available in the Space in use', breaksIf: 'a page goes back to "Balance"', covered: 'ui:portfolio' },
    ],
  },
  {
    id: 'positions', name: 'Positions (center, quick actions)', links: ['trade-now', 'baskets', 'automate-lifeline', 'history'],
    unit: ['positions-center', 'position-quick-actions', 'position-health', 'v3-positions-history', 'engine-positions', 'engine-shares', 'mode-shares', 'ui-kit'],
    cases: [
      { id: 'pos-setup-icon', does: 'Open Positions before setting up trading', expect: 'The Set up trading notice shows the key in its small glass disc, the words taking the room', breaksIf: 'a row rule (> span { flex: 1 }) stretches GlassIcon again', covered: 'unit:ui-kit' },
      { id: 'pos-list', does: 'Open Positions', expect: 'Every open trade with product, P/L, health', breaksIf: 'positions API', covered: 'ui:positions' },
      { id: 'pos-halve', does: 'Halve a trade', expect: 'Half closed at market; TP/SL kept for the rest', breaksIf: 'halve sizing', covered: 'unit:position-quick-actions' },
      { id: 'pos-margin', does: 'Add margin to an isolated trade', expect: 'Liquidation further away', breaksIf: 'updateIsolatedMargin', covered: 'live:positions' },
      { id: 'pos-close-row', does: 'Your <coin> trade › Close', expect: 'Closes at once at the market; no trade left on Hyperliquid', breaksIf: 'closeCoin', covered: 'live:positions' },
    ],
  },
  {
    id: 'history', name: 'History, notes, tax export', links: ['positions', 'trade-now'],
    unit: ['logbook-trades', 'logbook-insights', 'markets-archive', 'fills-store', 'taxpack-format', 'taxpack-statement', 'history-routing', 'trade-replay'],
    cases: [
      { id: 'history-list', does: 'Open History', expect: 'Closed trades, sorting, notes', breaksIf: 'archive sync', covered: 'ui:history' },
      { id: 'history-tax', does: 'Export a tax year', expect: 'Statement in the chosen currency', breaksIf: 'FX or format', covered: 'unit:taxpack-statement' },
    ],
  },
  {
    id: 'baskets', name: 'Baskets (ready-made, build your own)', links: ['positions', 'trade-now'],
    unit: ['baskets', 'perps-buckets', 'blend-logic', 'blend-rules', 'blend-routes', 'blend-store', 'blend-board'],
    cases: [
      { id: 'basket-open', does: 'Open a ready-made basket', expect: 'Legs opened; a coin held the other way (any product) left out and named', breaksIf: 'held-against check', covered: 'unit:perps-buckets' },
      { id: 'basket-build', does: 'Build and share a basket', expect: 'Up to 8 markets, 5% steps, share link', breaksIf: 'blend rules', covered: 'unit:blend-rules' },
    ],
  },
  {
    id: 'auto-trading', name: 'Auto trading key (server key)', links: ['automate-autopilot', 'automate-moments', 'automate-lifeline', 'automate-alerts', 'earn-copy', 'security'],
    unit: ['server-key', 'server-key-rules', 'server-key-safety', 'auto-open-outcomes', 'auto-mainnet'],
    cases: [
      { id: 'auto-on', does: 'Turn on with limits', expect: 'Step-up, key approved, "On until"', breaksIf: 'approval or step-up', covered: 'live:auto-trading' },
      { id: 'auto-mainnet', does: 'Turn on while mainnet is locked', expect: 'Testnet-only line before any code', breaksIf: 'network gate', covered: 'unit:auto-mainnet' },
      { id: 'auto-renew', does: 'Renew with ≤7 days left', expect: 'Same limits, fresh key', breaksIf: 'renew path', covered: 'live:auto-trading' },
      { id: 'auto-off', does: 'Turn off', expect: 'Key deleted, opening orders cancelled, exits kept', breaksIf: 'turn-off sweep', covered: 'unit:server-key-safety' },
      { id: 'auto-leftovers-dex', does: 'Open via Auto on testnet', expect: 'Leftovers check reads only dexes the network has', breaksIf: 'a missing dex (io) is read → HTTP 500', covered: 'unit:server-key-safety' },
    ],
  },
  {
    id: 'automate-autopilot', name: 'Automate › Autopilot', links: ['auto-trading', 'positions', 'notifications', 'loss-limit'],
    unit: ['autopilot', 'automate', 'ap-fire'],
    cases: [
      { id: 'ap-rule', does: 'Add/edit a rule (max 3, one per market)', expect: 'Saved; replay shown', breaksIf: 'rule validation', covered: 'unit:autopilot' },
      { id: 'ap-fire', does: 'Market moves past the rule', expect: 'Opens with TP and stop, once a day, event + push', breaksIf: 'engine, leftovers check, key', covered: 'unit:ap-fire' },
      { id: 'ap-fail-words', does: 'An open fails', expect: 'Plain sentence in bell and activity', breaksIf: 'raw transport error shown', covered: 'unit:autopilot' },
    ],
  },
  {
    id: 'automate-moments', name: 'Automate › Moments', links: ['auto-trading', 'positions', 'notifications'], unit: ['moments', 'moments-status', 'mo-over-limit'],
    cases: [
      { id: 'mo-test', does: 'Testnet "Test moment"', expect: 'Opens before, closes after, pushes', breaksIf: 'engine timing', covered: 'live:automate-moments' },
      { id: 'mo-badge', does: 'A close fails 5 times', expect: '"Couldn’t close", not "Didn’t open"', breaksIf: 'status label', covered: 'unit:moments-status' },
      { id: 'mo-over-limit', does: 'Pick a moment bigger than Auto trading’s Most per trade (amount × leverage)', expect: 'Amount marked "Over your trade limit"; the ticket warns it would be refused when it opens', breaksIf: 'the size read as the amount, or the warning missing (8 Dec 2026: refused at open time with no warning)', covered: 'unit:mo-over-limit' },
    ],
  },
  {
    id: 'automate-alerts', name: 'Automate › Alerts and one-tap', links: ['notifications', 'auto-trading', 'trade-now'],
    unit: ['ping-rules', 'ping-checks', 'ping-routes', 'ping-tap', 'ping-price-engine', 'ping-sw', 'telegram'],
    cases: [
      { id: 'alert-price', does: 'Price alert crosses', expect: 'Push within seconds, in the bell', breaksIf: 'fast loop', covered: 'unit:ping-price-engine' },
      { id: 'alert-any-coin', does: '"Any coin" trade alert on testnet', expect: 'Reads only dexes the network has', breaksIf: 'io read', covered: 'unit:ping-checks' },
      { id: 'alert-tap', does: 'Trade now from an alert', expect: 'Placed within 15 min; older refused', breaksIf: 'tap window', covered: 'unit:ping-tap' },
    ],
  },
  {
    id: 'automate-lifeline', name: 'Automate › Lifeline', links: ['auto-trading', 'positions', 'notifications'], unit: ['lifeline', 'll-over-limit'],
    cases: [
      { id: 'll-rescue', does: 'Isolated trade near liquidation', expect: 'Margin added once, pushed; cross untouched; daily cap', breaksIf: 'engine', covered: 'unit:lifeline' },
      { id: 'll-over-limit', does: 'Rescue above per-trade limit', expect: 'Warning in the ticket', breaksIf: 'limit read', covered: 'unit:ll-over-limit' },
    ],
  },
  {
    id: 'automate-protect', name: 'Automate › Protect my coins', links: ['earn-harvest'], unit: ['shield-plan', 'hedge-math', 'hedge-actions', 'hedge-coins'],
    cases: [{ id: 'protect-plan', does: 'Protect a holding', expect: 'Hedge sized, resize over 5% drift', breaksIf: 'hedge math', covered: 'unit:hedge-math' }],
  },
  {
    id: 'earn-harvest', name: 'Earn › Harvest', links: ['automate-protect'], unit: ['harvest-plan', 'harvest-funding'],
    cases: [{ id: 'harvest-plan', does: 'Plan a harvest', expect: '$25 minimum, basis checks', breaksIf: 'plan math', covered: 'unit:harvest-plan' }],
  },
  {
    id: 'earn-vaults', name: 'Earn › Vaults (Mirror)', links: ['security', 'earn-copy'], unit: ['vaults-math', 'vaults-room', 'vaults-server', 'mirror-ui'],
    cases: [
      { id: 'vault-join-min', does: 'Join with $3', expect: '"The least is $5." before any code', breaksIf: 'min check order', covered: 'unit:vaults-math' },
      { id: 'vault-leave-all', does: 'Leave leaving < $5', expect: 'Sends all, "· all of it"', breaksIf: 'leavesAll', covered: 'unit:vaults-math' },
    ],
  },
  {
    id: 'earn-copy', name: 'Earn/Social › Copy trades', links: ['auto-trading', 'positions', 'notifications'], unit: ['mirror-copy', 'social-follow', 'copy-rules'],
    cases: [{ id: 'copy-skip', does: 'Leader moves small', expect: 'Skipped under max($10, 5% budget), text matches', breaksIf: 'rule drift', covered: 'unit:copy-rules' }],
  },
  {
    id: 'gifts', name: 'Social › Gifts', links: ['security', 'deposit', 'notifications', 'site'],
    unit: ['treat-client', 'treat-relay', 'treat-flow', 'treat-cap', 'treat-links', 'treat-escrow', 'treat-record', 'gift-other-account'],
    cases: [
      { id: 'gift-make', does: 'Make a $5 gift (unified account)', expect: 'Moves from spot, short /g link, listed', breaksIf: 'sendAsset source, relay', covered: 'unit:treat-client' },
      { id: 'gift-claim', does: 'Claim from a new account', expect: 'No 2FA; testnet: HyperEVM wallet; mainnet: trading', breaksIf: 'Circle testnet rule, activation', covered: 'unit:treat-relay' },
      { id: 'gift-giver-view', does: 'Giver opens Gifts after a claim', expect: '"Claimed by … · time"; stage cleared', breaksIf: 'claimedAt/claimedBy', covered: 'unit:treat-relay' },
      { id: 'gift-other-account', does: 'Another account on the same browser', expect: 'Never sees the giver’s link', breaksIf: 'per-account stage', covered: 'unit:gift-other-account' },
      { id: 'gift-card-hover', does: 'Point at a gift card (Gifts, or its preview on Markets)', expect: 'It lifts and tilts toward the pointer, a light follows it; still with reduced motion', breaksIf: 'GiftCard pointer vars or markets-social.css', covered: 'ui:gifts' },
    ],
  },
  {
    id: 'social', name: 'Social › Crews, Duels, League, Share, Go live', links: ['profile', 'notifications'],
    unit: ['crews-flow', 'showdown-flow', 'climb-weeks', 'social-routes', 'social-share', 'social-tail', 'social-crew-telegram', 'social-v2-ui', 'onair-server', 'clips-server', 'share-links-og'],
    cases: [
      { id: 'social-tabs', does: 'Open each Social tab', expect: 'Renders with no error', breaksIf: 'a tab crashes', covered: 'ui:social' },
      { id: 'crew-flow', does: 'Start, join, leave a crew', expect: 'Limits 3/10/20 hold', breaksIf: 'crew routes', covered: 'unit:crews-flow' },
      { id: 'duel-score', does: 'Duel ends', expect: 'Trades opened AND closed in the duel count', breaksIf: 'scoring', covered: 'unit:showdown-flow' },
    ],
  },
  {
    id: 'profile', name: 'Public profile', links: ['social', 'signup'], unit: ['identity-profiles'],
    cases: [{ id: 'profile-toggle', does: 'Turn public on/off', expect: 'Visible/hidden within a minute; never address or dollars', breaksIf: 'identity store', covered: 'unit:identity-profiles' }],
  },
  {
    id: 'notifications', name: 'Notifications (bell, push, Telegram)', links: ['automate-alerts', 'automate-autopilot', 'withdraw', 'support'],
    unit: ['notifications', 'worker-notify', 'live-instant', 'bell-kinds'],
    cases: [
      { id: 'worker-stream-watchdog', does: 'Leave the worker running for days', expect: 'Its live Hyperliquid line never stays down: an attempt not open in 20 s or a line silent for 75 s is dropped and reopened, logged, and counted in the heartbeat (stream.reconnects)', breaksIf: 'hl-stream loses its watchdog or reconnect only follows a close event again', covered: 'unit:live-instant' },
      { id: 'bell', does: 'Open the bell; mark read; clear', expect: 'Counts update live', breaksIf: 'notifications API', covered: 'ui:notifications' },
      { id: 'bell-kinds', does: 'Ticket reply arrives', expect: 'Filed as support, not security', breaksIf: 'pushKind mapping', covered: 'unit:bell-kinds' },
    ],
  },
  {
    id: 'loss-limit', name: 'Daily loss limit', links: ['trade-now', 'auto-trading'], unit: ['loss-limit-guard', 'safety'],
    cases: [{ id: 'll-refuse', does: 'Open past the day’s limit', expect: 'Refused; testnet reads only existing dexes', breaksIf: 'loss read', covered: 'unit:safety' }],
  },
  {
    id: 'time-zones', name: 'Times in the reader’s own time zone', links: ['loss-limit', 'social', 'automate-moments', 'automate-lifeline', 'gifts', 'assistant', 'markets-hub'], unit: ['time'],
    cases: [
      { id: 'tz-scheduled', does: 'Read a scheduled time (a Moments event, a vault lock, a gift’s expiry)', expect: 'In the reader’s zone with its name: "Wed 9 Dec, 21:00 EET"', breaksIf: 'a formatter skips lib/time.ts or forces UTC', covered: 'ui:time-zones' },
      { id: 'tz-utc-moments', does: 'Read a daily reset or a League week edge', expect: 'The reader’s clock first, UTC in brackets: "02:00 your time (00:00 UTC)"; a weekly one names both weekdays', breaksIf: 'copy says only UTC', covered: 'unit:time' },
      { id: 'tz-server-text', does: 'Get the loss-limit alert by push and in the bell', expect: 'Push/Telegram: "until 00:00 UTC (in 5 h 12 min)"; the bell and toasts: "until 00:00 UTC (02:00 your time)"', breaksIf: 'localizeUtcText not applied, or the stale "(in …)" kept', covered: 'unit:time' },
      { id: 'tz-assistant', does: 'Ask Arcto Assistant about a time', expect: 'It knows the time now; with a zone, it answers in it (the zone is not sent until the Privacy Policy lists it)', breaksIf: 'contextPrompt drops the time', covered: 'unit:time' },
    ],
  },
  {
    id: 'assistant', name: 'Arcto Assistant', links: ['support', 'site'], unit: ['assistant', 'assistant-routes', 'assistant-link-map', 'ai-budget'],
    cases: [
      { id: 'asst-chat', does: 'Ask a question', expect: 'Answer with links that exist', breaksIf: 'link map drift', covered: 'unit:assistant-link-map' },
      { id: 'asst-share-reset', does: 'New conversation', expect: 'Account sharing off again', breaksIf: 'session flag', covered: 'unit:assistant' },
    ],
  },
  {
    id: 'support', name: 'Support tickets', links: ['notifications', 'assistant'], unit: ['support', 'support-routes'],
    cases: [{ id: 'ticket-open', does: 'Open a ticket', expect: 'Listed, email sent, limits 5 open / 10 a day', breaksIf: 'support routes', covered: 'unit:support-routes' }],
  },
  {
    id: 'deletion', name: 'Account deletion and data clean-up', links: ['account', 'security'], unit: ['account-deletion', 'deletion-routes', 'db-rename'],
    cases: [
      { id: 'del-request', does: 'Request deletion', expect: 'Code + signature; 14 days; held if not empty', breaksIf: 'deletion rules', covered: 'unit:account-deletion' },
      { id: 'del-cleanup', does: 'After deletion', expect: 'Every account table cleaned by retention', breaksIf: 'a new table not added', covered: 'unit:account-wallets' },
    ],
  },
  {
    id: 'admin', name: 'Admin', links: ['support', 'deletion', 'gifts'], unit: ['admin-routes', 'admin-stats', 'daily-stats'],
    cases: [{ id: 'admin-overview', does: 'Open Admin overview', expect: 'KPIs, Fee builder (only when the build sets one; warns under $110), Gift relayer, Test account', breaksIf: 'admin APIs', covered: 'unit:admin-routes' }],
  },
  {
    id: 'performance', name: 'Speed: no freezes, smooth animations', links: ['trade-now', 'markets-hub', 'baskets', 'positions', 'portfolio'], unit: ['perf', 'arctic-snow', 'live-select', 'same-data'],
    cases: [
      { id: 'perf-formatters', does: 'Watch a live chart, the price rows and rolling figures', expect: 'Numbers and times are formatted with reused formatters (same text as before), never a new Intl formatter per label per frame', breaksIf: 'a hot path goes back to toLocaleString with options or new Intl per call', covered: 'unit:perf' },
      { id: 'perf-trade-reloads', does: 'Stay on Trade', expect: 'The market list reloads every 15 s; the coin in view updates live; price ticks redraw in the background', breaksIf: 'the 5 s reload comes back or setLive leaves startTransition', covered: 'unit:perf' },
      { id: 'perf-open-trades', does: 'Keep trades open and watch Positions, Trade or an Automate page', expect: 'A P/L update redraws only the lines whose numbers changed and the figures; mode pages that only watch for fills do not redraw; closed sheets are not built; tabs do not re-measure layout', breaksIf: 'a page goes back to useLiveAccount for activity only, CoinLine loses its memo, or SlideLine is inlined again', covered: 'unit:perf' },
      { id: 'perf-quiet-polls', does: 'Leave Alerts, Rivals, Debut or any page open; switch Auto trading', expect: 'A poll with the same answer redraws nothing; an Auto trading change re-reads the account views only, not market lists, charts or news', breaksIf: 'a poll sets state unconditionally again or invalidateQueries() goes back to all queries', covered: 'unit:same-data' },
      { id: 'perf-one-blur', does: 'Scroll any app page with the sky Live', expect: 'The header has one light blur (12px at most) and the nav pill and account button none of their own on it; the movers bar and Markets search blur at most 12px', breaksIf: 'a nested or heavier backdrop blur comes back over the moving sky', covered: 'unit:perf' },
      { id: 'perf-no-freeze', does: 'Leave Markets, Trade, Baskets, and Positions with 14 open trades (simulated feed), open with live data', expect: 'Total blocking time and the worst frame stay under budget (Markets/Trade/Baskets 150 ms per 20 s, worst under 200 ms; Positions 450 / 250 ms)', breaksIf: 'any render, layout read or formatter regression that freezes rolling figures', covered: 'ui:performance' },
      { id: 'perf-figures-on-screen', does: 'Watch a page whose figures change together (Markets refresh)', expect: 'Only figures on or near the screen roll; the rest change without animating, so no layout read per figure', breaksIf: 'Figure animates regardless of being on screen', covered: 'unit:perf' },
      { id: 'perf-previews-static', does: 'Stay on Markets with an Explore preview open', expect: 'A preview keeps the market list it first drew; the hub’s own reloads do not redraw it', breaksIf: 'useMainMarkets / useOtherMarkets notify on every refresh again', covered: 'unit:perf' },
      { id: 'perf-movers', does: 'Stay on a page with the movers bar', expect: 'A side redraws only when its words change; no layout re-measure per tick', breaksIf: 'Side loses its memo or the effect depends on items again', covered: 'unit:perf' },
    ],
  },
  {
    id: 'fees', name: 'Fees, tiers, invites', links: ['trade-now', 'site'], unit: ['fee-tiers', 'fee-tier-account', 'free-start', 'invite-code', 'referrals-route', 'builder-fills', 'builder-move'],
    cases: [
      { id: 'fee-tier', does: 'Cross $5M volume', expect: 'Pro rate applied', breaksIf: 'tier math', covered: 'unit:fee-tiers' },
      { id: 'fee-no-builder', does: 'Run a build without PUBLIC_HL_BUILDER_ADDRESS or PUBLIC_HL_REFERRAL_CODE', expect: 'No builder fee, no claim, no built-in wallet blocked or pinned, no referral code attached', breaksIf: 'a hard-coded builder, wallet or referral code comes back', covered: 'unit:builder-move' },
    ],
  },
];

export const featureById = (id) => FEATURES.find((feature) => feature.id === id) ?? null;

/** The feature and every feature linked to it (both directions), once each. */
export function withLinked(id) {
  const out = new Set([id]);
  const self = featureById(id);
  for (const link of self?.links ?? []) out.add(link);
  for (const feature of FEATURES) if (feature.links.includes(id)) out.add(feature.id);
  return [...out].filter((fid) => featureById(fid));
}

/** Cases no automated test covers yet. */
export const gaps = () => FEATURES.flatMap((feature) => feature.cases.filter((c) => !c.covered).map((c) => ({ feature: feature.id, ...c })));
