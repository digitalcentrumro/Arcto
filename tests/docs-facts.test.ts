import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HL_BRIDGE_MIN_DEPOSIT_USD, HL_WITHDRAW_FEE_USD } from '../src/lib/perps-account/withdraw-rules';
import { MIN_OUT_ERROR } from '../src/lib/perps-account/deposit-rules';
import { ADDRESS_DELAY_MS, DAY_MS, HOUR_MS, MAX_ADDRESSES, NEW_ACCOUNT_WINDOW_MS } from '../src/server/safety';
import { CONFIRM_WORD, DELETION_DAYS, DUST_USD } from '../src/server/account-deletion';
import { MAX_ACCOUNT_WALLETS } from '../src/server/perps-accounts';
import { USERNAME_COOLDOWN_DAYS, USERNAME_MAX, USERNAME_MIN, USERNAME_RELEASE_DAYS } from '../src/lib/usernames';
import { AGENT_LIFETIME_DAYS } from '../src/lib/hyperliquid';
import { DEFAULT_BOT } from '../src/components/markets/modes/crews/telegram';
import {
  FREE_PERPS_INVITED_USD, FREE_PERPS_USD, HIP3_GROWTH_TENTHS, HIP3_TENTHS, INVITE_PERK_DAYS, INVITE_PERK_MAX_DAYS, INVITE_QUALIFY_USD, PERPS_TIERS,
} from '../src/lib/fee-rules';
import { MIN_TRADE_USD, PACES, QUICK_STAKES } from '../src/lib/perps-app/sizing';
import { STOP_LOSS_PICKS, TAKE_PROFIT_PICKS } from '../src/components/perps-app/TicketParts';
import { TWAP_DURATIONS } from '../src/lib/markets/twap';
import { STEP_COUNTS, STEP_DEPTHS, STEPS_MAX, STEPS_MIN } from '../src/lib/markets/modes/steps';
import { BLEND_MAX_LEGS } from '../src/components/markets/modes/blend/rules';
import { DAY_LIMITS, KEY_DAYS, TRADE_LIMITS } from '../src/lib/server-key';
import {
  AP_PACES, AP_USD, AUTOPILOT_COINS, FIRE_GAP_MS, MAX_RULES as AUTOPILOT_MAX_RULES, MOVE_PCTS as AUTOPILOT_MOVE_PCTS, STOP_PCTS, TAKE_PCTS,
} from '../src/server/markets-autopilot';
import { CLOSE_AFTER_MIN, MAX_AHEAD_MS, MIN_LEAD_MS, MOMENT_PACES, MOMENT_USD, OPEN_BEFORE_MIN } from '../src/lib/markets/moments-calendar';
import { MAX_SCHEDULED } from '../src/server/markets-moments';
import {
  COOLDOWNS, DEFAULT_COOLDOWN, FUNDING_APRS, LIQ_PCTS, MAX_RULES as ALERT_MAX_RULES, MOVE_PCTS as ALERT_MOVE_PCTS,
} from '../src/components/markets/modes/ping/rules';
import { ALERTS_KEPT_DAYS, PUSHES_PER_HOUR } from '../src/server/markets-ping';
import { TAP_LEVERAGE, TAP_MAX_AGE_MS, TAP_USD } from '../src/server/markets-ping-tap';
import { TAP_MAX_AGE_MS as CLIENT_TAP_MAX_AGE_MS, USD as CLIENT_TAP_USD } from '../src/components/markets/modes/ping/one-tap';
import { ADD_CHOICES, NEAR_CHOICES, PER_DAY_CHOICES } from '../src/server/markets-lifeline';
import { HARVEST_MIN_USD } from '../src/lib/markets/hedge/harvest';
import {
  DEPOSIT_MIN_LINE, LEADER_MIN_SHARE, MAX_TRANSFER_USD, PROTOCOL_VAULT_LOCKUP_DAYS, USER_VAULT_LOCKUP_DAYS, VAULT_MIN_USD,
} from '../src/lib/markets/vaults';
import { COPY_BUDGETS, LOSS_LIMITS, PER_COIN_CAP, TOTAL_CAP } from '../src/server/markets-mirror-copy';
import { copySkipUsd, MIN_ORDER_USD, SKIP_BUDGET_SHARE } from '../src/lib/markets/copy-rules';
import { TREAT_DAYS, TREAT_MAX_USD, TREAT_MIN_USD } from '../src/lib/treat/config';
import { TREAT_DAILY_CAP_USD } from '../src/server/markets-treat';
import { CREW_MAX_MEMBERS, CREW_NAME_MAX, CREW_NAME_MIN, CREWS_OWNED_MAX, CREWS_PER_ACCOUNT, FEED_DAYS } from '../src/server/markets-crews';
import { ACCEPT_WINDOW_MS, MAX_DURATION_MS, MAX_OPEN, MIN_DURATION_MS } from '../src/server/markets-showdown';
import { TRACK_MIN_CALLS, TRACK_MIN_DAYS } from '../src/server/social-follow';
import { BODY_MAX, MAX_NEW_PER_DAY, MAX_OPEN_TICKETS, REOPEN_DAYS } from '../src/server/support';
import { EVM_CHAIN_CONFIGS } from '../src/lib/chain-registry';

/**
 * Numbers the help docs, the FAQ and the marketing site state must equal the code that enforces them (owner rule,
 * 8 Dec 2026, AGENTS.md "User-facing text must match the app"). Each fact is a phrase built FROM the constant and found
 * in the page as written, so changing the number on one side only fails here. Change a rule: update the page in the
 * same commit, and the phrase here if the wording moved.
 *
 * Matching: a phrase is literal text, except that any run of spaces matches any whitespace (docs wrap lines) and a ' matches
 * ' or ’. A RegExp is used as is.
 */
type Fact = { text: string | RegExp; why: string };

const ROOT = process.cwd();
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (text: string | RegExp) => (typeof text === 'string'
  ? new RegExp(escape(text).replace(/\s+/g, '\\s+').replace(/'/g, "['’]"))
  : text);

/* ---------- How the docs write numbers ---------- */

/** $1, $25, $1,000, $10,000. */
const usd = (value: number) => `$${value.toLocaleString('en-US')}`;
/** $5M, $25M. */
const usdM = (value: number) => `$${value / 1_000_000}M`;
/** 0.015% from tenths of a bp, three decimals as the fee table writes it. */
const pct = (tenths: number) => `${(tenths / 1000).toFixed(3)}%`;
/** "a, b or c". */
const list = (items: ReadonlyArray<string | number>, last = 'or') => (items.length < 2
  ? items.join('')
  : `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`);
const MINUS = '\u2212';
const percents = (items: readonly number[], sign = '') => items.map((value) => `${sign}${value}%`);
/** "an hour" / "3 hours". */
const within = (ms: number) => (ms === HOUR_MS ? 'an hour' : `${ms / HOUR_MS} hours`);
/** "1 day" / "4 days". */
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);
/** Moments' durations: "15 min", "1 h", "4 h". */
const minutes = (m: number) => (m < 60 ? `${m} min` : `${m / 60} h`);
/** Alert cooldowns (seconds): "15m", "1h", "1d". */
const cooldown = (s: number) => (s < 3_600 ? `${s / 60}m` : s < 86_400 ? `${s / 3_600}h` : `${s / 86_400}d`);
/** Duel lengths: "1 hour", "1 week". */
const length = (ms: number) => (ms % (7 * DAY_MS) === 0 ? `${ms / (7 * DAY_MS)} week${ms === 7 * DAY_MS ? '' : 's'}`
  : ms % DAY_MS === 0 ? days(ms / DAY_MS) : `${ms / HOUR_MS} hour${ms === HOUR_MS ? '' : 's'}`);
const paceName = (leverage: number) => PACES.find((pace) => pace.leverage === leverage)?.name ?? `${leverage}×`;

const STANDARD = PERPS_TIERS[0];
const ELITE = PERPS_TIERS[PERPS_TIERS.length - 1];
const DELAY_HOURS = ADDRESS_DELAY_MS / HOUR_MS;
const LEVERAGE_ROW = `**1×**, ${PACES.map((pace) => `**${pace.name}** ${pace.leverage}×`).join(', ')}, or **Custom**`;
const FEE_RANGE = `from ${pct(STANDARD.tenths)} (${STANDARD.name}) down to ${pct(ELITE.tenths)} (${ELITE.name}). Your first ${usd(FREE_PERPS_USD)} of perps volume is free (${usd(FREE_PERPS_INVITED_USD)} if a friend invited you)`;
const COPY_SKIP = `under ${usd(MIN_ORDER_USD)} or ${Math.round(SKIP_BUDGET_SHARE * 100)}% of your budget, whichever is more, are skipped`;
const STAKES = `tap ${QUICK_STAKES.map(usd).join(', ')} or **Max**`;
const TARGETS = `Target profit: ${percents(TAKE_PROFIT_PICKS, '+').join(', ')} or **Custom**`;
const STOPS = `Stop loss: ${percents(STOP_LOSS_PICKS, MINUS).join(', ')} or **Custom**`;
const tierRange = (index: number) => {
  const tier = PERPS_TIERS[index];
  const next = PERPS_TIERS[index + 1];
  if (index === 0) return `Under ${usdM(next.minVolumeUsd)}`;
  if (!next) return `Over ${usdM(tier.minVolumeUsd)}`;
  return `${usdM(tier.minVolumeUsd)} to ${usdM(next.minVolumeUsd)}`;
};

/* ---------- The facts, by page ---------- */

const PAGES: Record<string, Fact[]> = {
  'src/content/docs/account/withdraw.md': [
    { text: `Hyperliquid charges a **${usd(HL_WITHDRAW_FEE_USD)}** fee`, why: 'HL_WITHDRAW_FEE_USD (withdraw-rules.ts)' },
    { text: `more than the ${usd(HL_WITHDRAW_FEE_USD)} fee`, why: 'the amount must exceed HL_WITHDRAW_FEE_USD' },
    { text: `Hyperliquid charges a ${usd(HL_WITHDRAW_FEE_USD)} fee. Needs two-factor.`, why: 'page description: HL_WITHDRAW_FEE_USD' },
    { text: `**A new address is ready ${DELAY_HOURS} hours after you add it.**`, why: 'ADDRESS_DELAY_MS (server/safety.ts)' },
    { text: `when you add it within ${within(NEW_ACCOUNT_WINDOW_MS)} of signing up`, why: 'NEW_ACCOUNT_WINDOW_MS (server/safety.ts)' },
    { text: `Up to ${MAX_ADDRESSES} addresses.`, why: 'MAX_ADDRESSES (server/safety.ts)' },
  ],
  'src/content/docs/account/deposit.md': [
    { text: `at least ${HL_BRIDGE_MIN_DEPOSIT_USD} USDC.`, why: 'HL_BRIDGE_MIN_DEPOSIT_USD: Hyperliquid credits nothing under it' },
    { text: `The minimum is **${HL_BRIDGE_MIN_DEPOSIT_USD} USDC arriving**`, why: 'HL_BRIDGE_MIN_DEPOSIT_USD' },
    { text: `"${MIN_OUT_ERROR}"`, why: 'MIN_OUT_ERROR (deposit-rules.ts), the message the form shows' },
  ],
  'src/content/docs/account/delete-account.md': [
    { text: `It is deleted ${DELETION_DAYS} days later`, why: 'page description: DELETION_DAYS (server/account-deletion.ts)' },
    { text: `scheduled for deletion **${DELETION_DAYS} days later**`, why: 'DELETION_DAYS' },
    { text: `with less than ${usd(DUST_USD)} on Hyperliquid`, why: 'DUST_USD: what counts as an empty Space' },
    { text: `Type **${CONFIRM_WORD}**`, why: 'CONFIRM_WORD, the word the window asks for' },
  ],
  'src/content/docs/account/sign-in.md': [
    { text: `## One account, up to ${MAX_ACCOUNT_WALLETS} Spaces`, why: 'MAX_ACCOUNT_WALLETS (server/perps-accounts.ts)' },
    { text: `can hold **up to ${MAX_ACCOUNT_WALLETS}**`, why: 'MAX_ACCOUNT_WALLETS' },
    { text: `| Length | ${USERNAME_MIN} to ${USERNAME_MAX} characters |`, why: 'USERNAME_MIN / USERNAME_MAX (lib/usernames.ts)' },
    { text: `then once every ${USERNAME_COOLDOWN_DAYS} days`, why: 'USERNAME_COOLDOWN_DAYS' },
    { text: `stays reserved for ${USERNAME_RELEASE_DAYS} days`, why: 'USERNAME_RELEASE_DAYS' },
    { text: `It lasts ${AGENT_LIFETIME_DAYS} days`, why: 'AGENT_LIFETIME_DAYS (lib/hyperliquid.ts), the trading key' },
  ],
  'src/content/docs/getting-started/introduction.md': [
    { text: `(up to ${MAX_ACCOUNT_WALLETS} Spaces if you want more)`, why: 'MAX_ACCOUNT_WALLETS' },
    { text: `builder fee of ${pct(STANDARD.tenths)} to each trade`, why: 'PERPS_TIERS[0].tenths (fee-rules.ts)' },
    { text: `Your first ${usd(FREE_PERPS_USD)} of volume pays no Arcto fee`, why: 'FREE_PERPS_USD' },
  ],
  'src/content/docs/trust-and-security/security.md': [
    { text: `A new address is ready ${DELAY_HOURS} hours after you add it`, why: 'ADDRESS_DELAY_MS' },
    { text: `added within ${within(NEW_ACCOUNT_WINDOW_MS)} of signing up, is ready at once`, why: 'NEW_ACCOUNT_WINDOW_MS' },
    { text: `It expires after ${AGENT_LIFETIME_DAYS} days`, why: 'AGENT_LIFETIME_DAYS' },
    // The official bot (Telegram getMe said @arctomarketbot on 8 Dec 2026); the app's fallback name must be the same one.
    { text: `[@${DEFAULT_BOT}](https://t.me/${DEFAULT_BOT})`, why: 'DEFAULT_BOT (crews/telegram.tsx)' },
    { text: `Arcto's only Telegram bot is **@${DEFAULT_BOT}**`, why: 'DEFAULT_BOT (crews/telegram.tsx)' },
  ],
  'src/content/docs/help/faq.md': [
    { text: `you can have up to ${MAX_ACCOUNT_WALLETS} Spaces in all`, why: 'MAX_ACCOUNT_WALLETS' },
    { text: `The minimum is ${HL_BRIDGE_MIN_DEPOSIT_USD} USDC.`, why: 'HL_BRIDGE_MIN_DEPOSIT_USD' },
    { text: `A new address is ready ${DELAY_HOURS} hours after you add it; your first one, added within ${within(NEW_ACCOUNT_WINDOW_MS)} of signing up, is ready at once.`, why: 'ADDRESS_DELAY_MS, NEW_ACCOUNT_WINDOW_MS' },
    { text: `Hyperliquid charges ${usd(HL_WITHDRAW_FEE_USD)}.`, why: 'HL_WITHDRAW_FEE_USD' },
    { text: `A builder fee of ${pct(STANDARD.tenths)} on top of Hyperliquid's own fee`, why: 'PERPS_TIERS[0].tenths' },
    { text: `perps volume passes ${usdM(PERPS_TIERS[1].minVolumeUsd)}`, why: 'PERPS_TIERS[1].minVolumeUsd' },
    { text: `Your first ${usd(FREE_PERPS_USD)} of perps volume has no Arcto fee (${usd(FREE_PERPS_INVITED_USD)} if a friend invited you)`, why: 'FREE_PERPS_USD, FREE_PERPS_INVITED_USD' },
  ],
  'src/content/docs/trading/fees.md': [
    ...PERPS_TIERS.map((tier, index) => ({
      text: `| ${tier.name} | ${tierRange(index)} | ${pct(tier.tenths)} | ${pct(tier.aloTenths)} |`,
      why: `PERPS_TIERS ${tier.id}: volume, builder fee, post-only fee`,
    })),
    { text: `| ${pct(HIP3_TENTHS)} (${pct(HIP3_GROWTH_TENTHS)} while a market is in growth mode) |`, why: 'HIP3_TENTHS, HIP3_GROWTH_TENTHS' },
    { text: `your first ${usd(FREE_PERPS_USD)} free`, why: 'page description: FREE_PERPS_USD' },
    { text: `Your first **${usd(FREE_PERPS_USD)}** of perps volume pays no Arcto fee`, why: 'FREE_PERPS_USD' },
    { text: `the first **${usd(FREE_PERPS_INVITED_USD)}**`, why: 'FREE_PERPS_INVITED_USD' },
    { text: `${usd(HL_WITHDRAW_FEE_USD)} fee |`, why: 'HL_WITHDRAW_FEE_USD in the money in and out table' },
    { text: `trades their first ${usd(FREE_PERPS_INVITED_USD)} of perps volume with no Arcto fee`, why: 'FREE_PERPS_INVITED_USD' },
    { text: `the next tier's price for ${INVITE_PERK_DAYS} days for each friend who then trades ${usd(INVITE_QUALIFY_USD)} that paid`, why: 'INVITE_PERK_DAYS, INVITE_QUALIFY_USD' },
    { text: `Days add up to ${INVITE_PERK_MAX_DAYS} at most`, why: 'INVITE_PERK_MAX_DAYS' },
    { text: `| Arcto, your first ${usd(FREE_PERPS_USD)} | $0 |`, why: 'FREE_PERPS_USD in the comparison' },
    { text: `| Arcto, after that | $${(1_000 * STANDARD.tenths / 100_000).toFixed(2)} |`, why: 'a $1,000 trade at PERPS_TIERS[0].tenths' },
  ],
  'src/content/docs/trading/perps.md': [
    { text: `${usd(HL_WITHDRAW_FEE_USD)} fee, and needs a two-factor code`, why: 'HL_WITHDRAW_FEE_USD' },
    { text: STAKES, why: 'QUICK_STAKES (perps-app/sizing.ts)' },
    { text: LEVERAGE_ROW, why: 'PACES (perps-app/sizing.ts)' },
    { text: TARGETS, why: 'TAKE_PROFIT_PICKS (TicketParts.tsx)' },
    { text: STOPS, why: 'STOP_LOSS_PICKS (TicketParts.tsx)' },
    { text: FEE_RANGE, why: 'PERPS_TIERS, FREE_PERPS_USD, FREE_PERPS_INVITED_USD' },
  ],
  'src/content/docs/markets/trade.md': [
    { text: STAKES, why: 'QUICK_STAKES' },
    { text: LEVERAGE_ROW, why: 'PACES' },
    { text: TARGETS, why: 'TAKE_PROFIT_PICKS' },
    { text: STOPS, why: 'STOP_LOSS_PICKS' },
    { text: `spreads your trade over ${list(TWAP_DURATIONS.map((d) => `**${d.label}**`))}`, why: 'TWAP_DURATIONS (lib/markets/twap.ts)' },
    { text: `**Steps** (${STEPS_MIN} to ${STEPS_MAX})`, why: 'STEPS_MIN / STEPS_MAX (modes/steps.ts)' },
    { text: `**Down to** (${list(percents(STEP_DEPTHS, MINUS))})`, why: 'STEP_DEPTHS' },
    { text: `a leverage (${list(PACES.map((pace) => `**${pace.name}**`))})`, why: 'A vs B paces: PACES' },
    { text: FEE_RANGE, why: 'PERPS_TIERS, FREE_PERPS_USD, FREE_PERPS_INVITED_USD' },
  ],
  'src/content/docs/markets/baskets.md': [
    { text: LEVERAGE_ROW.replace('**1×**, ', ''), why: 'PACES on the basket ticket' },
    { text: `at least ${usd(MIN_TRADE_USD)} per coin trade`, why: 'MIN_TRADE_USD (perps-app/sizing.ts)' },
    { text: `from up to ${BLEND_MAX_LEGS} markets`, why: 'BLEND_MAX_LEGS (blend/rules.ts)' },
    { text: `**Leverage**: ${list(PACES.map((pace) => `**${pace.name}** ${pace.leverage}×`))}`, why: 'Build your own: PACES' },
    { text: `Hyperliquid's ${usd(MIN_TRADE_USD)} minimum`, why: 'MIN_TRADE_USD' },
  ],
  'src/content/docs/markets/automate.md': [
    // Auto trading
    { text: `**Most per trade** (${list(TRADE_LIMITS.map(usd))})`, why: 'TRADE_LIMITS (lib/server-key.ts)' },
    { text: `**Most per day** (${list(DAY_LIMITS.map(usd))})`, why: 'DAY_LIMITS (lib/server-key.ts)' },
    { text: `**Lasts**: ${list(KEY_DAYS)} days`, why: 'KEY_DAYS (lib/server-key.ts)' },
    { text: `within the same ${PUSHES_PER_HOUR} pushes an hour`, why: 'PUSHES_PER_HOUR (server/markets-ping.ts)' },
    // Autopilot
    { text: `| Market | ${AUTOPILOT_COINS.join(', ')} |`, why: 'AUTOPILOT_COINS (server/markets-autopilot.ts)' },
    { text: `| Move in a day | drops or rises ${percents(AUTOPILOT_MOVE_PCTS).join(', ')} |`, why: 'MOVE_PCTS (markets-autopilot)' },
    { text: `| Side and amount | Up or Down, ${AP_USD.map(usd).join(', ')} |`, why: 'AP_USD' },
    { text: `| **Leverage** | ${AP_PACES.map((leverage) => `**${paceName(leverage)} ${leverage}×**`).join(', ')} |`, why: 'AP_PACES' },
    { text: `| **Target** | ${percents(TAKE_PCTS, '+').join(', ')} of the amount |`, why: 'TAKE_PCTS' },
    { text: `| **Stop** | ${percents(STOP_PCTS, MINUS).join(', ')} of the amount |`, why: 'STOP_PCTS' },
    { text: `fires at most ${FIRE_GAP_MS === DAY_MS ? 'once a day' : `once every ${FIRE_GAP_MS / HOUR_MS} hours`}`, why: 'FIRE_GAP_MS' },
    { text: `At most ${AUTOPILOT_MAX_RULES} rules, one per market.`, why: 'MAX_RULES (markets-autopilot)' },
    // Moments
    { text: `up to ${MAX_AHEAD_MS / DAY_MS} days ahead`, why: 'MAX_AHEAD_MS (lib/markets/moments-calendar.ts)' },
    { text: `Amount: ${list(MOMENT_USD.map(usd))}.`, why: 'MOMENT_USD' },
    { text: `**Leverage**: ${list(MOMENT_PACES.map((pace) => `**${pace.label}**`))}.`, why: 'MOMENT_PACES' },
    { text: `**Opens before**: ${list(OPEN_BEFORE_MIN)} min. **Closes after**: ${list(CLOSE_AFTER_MIN.map(minutes))}.`, why: 'OPEN_BEFORE_MIN, CLOSE_AFTER_MIN' },
    { text: `at least ${MIN_LEAD_MS / 60_000} minutes before it would open`, why: 'MIN_LEAD_MS' },
    { text: `At most ${MAX_SCHEDULED} moments at a time`, why: 'MAX_SCHEDULED (server/markets-moments.ts)' },
    // Alerts
    { text: `moves ${list(percents(ALERT_MOVE_PCTS))} in 1h or 24h`, why: 'MOVE_PCTS (ping/rules.ts)' },
    { text: `within ${list(percents(LIQ_PCTS))} of liquidation`, why: 'LIQ_PCTS' },
    { text: `passes ${list(percents(FUNDING_APRS.filter((apr) => apr > 0)))} a year`, why: 'FUNDING_APRS' },
    { text: `stays quiet for ${list(COOLDOWNS.map(cooldown))} (${cooldown(DEFAULT_COOLDOWN)} by default)`, why: 'COOLDOWNS, DEFAULT_COOLDOWN' },
    { text: `You can have up to ${ALERT_MAX_RULES}.`, why: 'MAX_RULES (ping/rules.ts)' },
    { text: `**Trade now** for ${TAP_MAX_AGE_MS / 60_000} minutes: pick Up or Down and ${list(TAP_USD.map(usd))} at ${TAP_LEVERAGE}×`, why: 'TAP_MAX_AGE_MS, TAP_USD, TAP_LEVERAGE (server/markets-ping-tap.ts)' },
    { text: `Alerts are kept ${ALERTS_KEPT_DAYS} days.`, why: 'ALERTS_KEPT_DAYS (server/markets-ping.ts)' },
    { text: `Push is limited to ${PUSHES_PER_HOUR} an hour`, why: 'PUSHES_PER_HOUR' },
    // Lifeline
    { text: `Within: ${list(percents(NEAR_CHOICES))}. Add: ${list(ADD_CHOICES.map(usd))}. At most: ${list(PER_DAY_CHOICES.map((n) => `${n}×`))} a day.`, why: 'NEAR_CHOICES, ADD_CHOICES, PER_DAY_CHOICES (server/markets-lifeline.ts)' },
  ],
  'src/content/docs/markets/earn.md': [
    { text: `The minimum is **${usd(HARVEST_MIN_USD)}**.`, why: 'HARVEST_MIN_USD (lib/markets/hedge/harvest.ts)' },
    { text: `At least ${usd(VAULT_MIN_USD)} (Hyperliquid's minimum)`, why: 'VAULT_MIN_USD (lib/markets/vaults.ts)' },
    { text: `the ticket says "${DEPOSIT_MIN_LINE}"`, why: 'DEPOSIT_MIN_LINE, the line Join shows' },
    { text: `at most ${usd(MAX_TRANSFER_USD)} at a time`, why: 'MAX_TRANSFER_USD' },
    { text: `at least ${Math.round(LEADER_MIN_SHARE * 100)}% owned by its leader`, why: 'LEADER_MIN_SHARE' },
    { text: `can't keep less than ${usd(VAULT_MIN_USD)} of yours. If less than ${usd(VAULT_MIN_USD)} would stay`, why: 'VAULT_MIN_USD on Leave' },
    { text: `| A trader's vault | ${days(USER_VAULT_LOCKUP_DAYS)} |`, why: 'USER_VAULT_LOCKUP_DAYS' },
    { text: `| Hyperliquid's own vault (HLP) | ${days(PROTOCOL_VAULT_LOCKUP_DAYS)} |`, why: 'PROTOCOL_VAULT_LOCKUP_DAYS' },
    { text: `**Budget** (${list(COPY_BUDGETS.map(usd))}) and **Stop at a loss of** ${list(percents(LOSS_LIMITS))}`, why: 'COPY_BUDGETS, LOSS_LIMITS (server/markets-mirror-copy.ts)' },
    { text: `up to ${PER_COIN_CAP}× your budget in any one market and ${TOTAL_CAP}× in total.`, why: 'PER_COIN_CAP, TOTAL_CAP' },
    { text: COPY_SKIP, why: 'MIN_ORDER_USD, SKIP_BUDGET_SHARE (lib/markets/copy-rules.ts)' },
  ],
  'src/content/docs/markets/social.md': [
    // Crews
    { text: `(${CREW_NAME_MIN} to ${CREW_NAME_MAX} characters). You can start up to ${CREWS_OWNED_MAX} crews and be in up to ${CREWS_PER_ACCOUNT}.`, why: 'CREW_NAME_MIN/MAX, CREWS_OWNED_MAX, CREWS_PER_ACCOUNT (server/markets-crews.ts)' },
    { text: `A crew holds up to ${CREW_MAX_MEMBERS} members.`, why: 'CREW_MAX_MEMBERS' },
    { text: `trades from the last ${FEED_DAYS} days`, why: 'FEED_DAYS' },
    // Duels
    { text: `**Length**: **${length(MIN_DURATION_MS)}**,`, why: 'MIN_DURATION_MS (server/markets-showdown.ts)' },
    { text: `or **${length(MAX_DURATION_MS)}**.`, why: 'MAX_DURATION_MS' },
    { text: `An invite waits up to ${ACCEPT_WINDOW_MS / HOUR_MS} hours.`, why: 'ACCEPT_WINDOW_MS' },
    { text: `At most ${MAX_OPEN} open duels.`, why: 'MAX_OPEN' },
    // Copy trades
    { text: `**Budget**: ${list(COPY_BUDGETS.map(usd))}.`, why: 'COPY_BUDGETS' },
    { text: `**Stop if down**: ${list(percents(LOSS_LIMITS))}.`, why: 'LOSS_LIMITS' },
    { text: `Copies use up to ${TOTAL_CAP}× your budget across all markets`, why: 'TOTAL_CAP' },
    { text: COPY_SKIP, why: 'MIN_ORDER_USD, SKIP_BUDGET_SHARE (lib/markets/copy-rules.ts)' },
    { text: `at least ${TRACK_MIN_CALLS} closed trades over at least ${TRACK_MIN_DAYS} days`, why: 'TRACK_MIN_CALLS, TRACK_MIN_DAYS (server/social-follow.ts)' },
    // Gifts
    { text: new RegExp(`Pick an \\*\\*Amount\\*\\*: \\$${TREAT_MIN_USD}, (?:\\$\\d+, )*\\$\\d+ or \\$${TREAT_MAX_USD}\\.`), why: 'TREAT_MIN_USD .. TREAT_MAX_USD (lib/treat/config.ts)' },
    { text: `up to ${usd(TREAT_DAILY_CAP_USD)} a day in total`, why: 'TREAT_DAILY_CAP_USD (server/markets-treat.ts)' },
    { text: `comes back to you after ${TREAT_DAYS} days`, why: 'TREAT_DAYS' },
    { text: `A gift can be claimed for ${TREAT_DAYS} days.`, why: 'TREAT_DAYS' },
    // Profile
    { text: `${USERNAME_MIN} to ${USERNAME_MAX} characters, letters`, why: 'USERNAME_MIN / USERNAME_MAX' },
    { text: `then one change per ${USERNAME_COOLDOWN_DAYS} days`, why: 'USERNAME_COOLDOWN_DAYS' },
  ],
  'src/content/docs/help/support-tickets.md': [
    { text: `Up to **${MAX_OPEN_TICKETS} open tickets** at a time`, why: 'MAX_OPEN_TICKETS (server/support.ts)' },
    { text: `Up to **${MAX_NEW_PER_DAY} new tickets** in a day`, why: 'MAX_NEW_PER_DAY' },
    { text: `Up to **${BODY_MAX.toLocaleString('en-US')} characters** in one message`, why: 'BODY_MAX' },
    { text: `reopened for **${REOPEN_DAYS} days** after it closed`, why: 'REOPEN_DAYS' },
  ],
  'src/components/site/MainSite.tsx': [
    { text: `including <span className="num">${usd(HL_WITHDRAW_FEE_USD)}</span> per withdrawal`, why: 'HL_WITHDRAW_FEE_USD (fee note)' },
    { text: `a new one after ${DELAY_HOURS} hours. Hyperliquid charges <b className="num">${usd(HL_WITHDRAW_FEE_USD)}</b>`, why: 'ADDRESS_DELAY_MS, HL_WITHDRAW_FEE_USD (questions)' },
  ],
};

describe('docs facts: numbers in the docs and on the site equal the code', () => {
  for (const [file, facts] of Object.entries(PAGES)) {
    describe(file, () => {
      const text = read(file);
      for (const fact of facts) {
        it(`${fact.why}: ${String(fact.text)}`, () => {
          expect(pattern(fact.text).test(text), `${file} should contain ${String(fact.text)}`).toBe(true);
        });
      }
    });
  }
});

describe('docs facts: the code agrees with itself where the docs state one number', () => {
  it('the Alert one-tap card (client) offers what the server accepts', () => {
    expect(CLIENT_TAP_MAX_AGE_MS).toBe(TAP_MAX_AGE_MS);
    expect([...CLIENT_TAP_USD]).toEqual([...TAP_USD]);
    expect(read('src/components/markets/modes/ping/one-tap.tsx')).toContain(`>${TAP_LEVERAGE}×<`);
  });

  it('In steps offers every count from STEPS_MIN to STEPS_MAX', () => {
    expect([...STEP_COUNTS]).toEqual(Array.from({ length: STEPS_MAX - STEPS_MIN + 1 }, (_, i) => STEPS_MIN + i));
  });

  it('every copy skip example ("$12.50 for $250", "$25 for a $500 budget") is copySkipUsd of its budget', () => {
    const money = (text: string) => Number(text.replace(/,/g, ''));
    const examples = ['src/content/docs/markets/earn.md', 'src/content/docs/markets/social.md'].flatMap((file) => read(file).split('\n')
      .filter((line) => line.includes('whichever is more'))
      .flatMap((line) => [...line.matchAll(/\$([\d,]+(?:\.\d+)?) for (?:a )?\$([\d,]+)/g)]
        .map((match) => ({ file, budget: money(match[2]), shown: money(match[1]) }))));
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.filter(({ budget, shown }) => copySkipUsd(budget) !== shown)).toEqual([]);
  });

  it('the vault Join line names VAULT_MIN_USD', () => {
    expect(DEPOSIT_MIN_LINE).toBe(`The least is ${usd(VAULT_MIN_USD)}.`);
  });

  it('the site\'s and the Deposit page\'s "45+ networks" is no more than the networks the Deposit sheet offers', () => {
    const claim = /const NETWORKS = '(\d+)\+'/.exec(read('src/components/site/MainSite.tsx'));
    expect(claim, 'MainSite.tsx NETWORKS').not.toBeNull();
    const deposit = [...read('src/content/docs/account/deposit.md').matchAll(/(?:on |\()(\d+)\+(?: networks|\))/g)].map((match) => Number(match[1]));
    expect(deposit.length, 'account/deposit.md states a network count').toBeGreaterThan(0);
    for (const count of [Number(claim![1]), ...deposit]) expect(EVM_CHAIN_CONFIGS.length).toBeGreaterThanOrEqual(count);
  });
});
