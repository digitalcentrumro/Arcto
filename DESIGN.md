# Arcto design system, v3 "Polar"

Arcto is perps and spot on Hyperliquid: calm, precise, social. v3 (owner, 6 Dec 2026) replaces the whole look. The
references are kobra.systems, transitions.dev, bencho.dev and uiarc.dev, plus the rules of the taste-skill and
ui-ux-pro-max design skills. Desktop first (1280×800 to 2560×1440); phones keep working. Both themes always.

## The idea

Night over the Arctic. The app floats on a sky: the presentation page's aurora and mountains are drawn behind every
page (`components/scenes/AmbientSky.tsx`), under a veil that keeps the middle of the screen calm. On top of the sky sit
graphite cards with a hairline and a soft top highlight. Almost everything is neutral; colour means something
(accent = live or chosen, green / red = up / down, amber = warning).

## Tokens (`src/styles/arcto.css`, loaded near the end; never raw hex in components)

| Token | Polar Night (default) | Arctic Day (`[data-theme='light']`) | Use |
|---|---|---|---|
| `--bg` | `#04070c` | `#f3f6f9` | the ground under the sky |
| `--bg-raised` / `--card-fill` | `#0b1118` / graphite gradient | `#fff` / white | cards, windows, menus |
| `--bg-sunken` | `#070b11` | `#f1f4f7` | wells: inputs, tracks |
| `--surface`, `--surface-hover` | `#111821`, `#17202b` | `#edf1f5`, `#e4eaf0` | controls on a card |
| `--line`, `--line-strong` | 9% / 16% cold white | 9% / 16% ink | hairlines |
| `--text`, `--text-2`, `--text-3` | `#eef4f8`, `#a9b7c4`, `#7b8997` | `#0a1420`, `#3b4a5a`, `#5b6b7b` | text (AA on every surface) |
| `--accent` (+`-strong`, `-soft`, `-glow`, `-ink`) | `#5fd6e6` | `#087789` | live data, the chosen thing, focus, links |
| `--btn`, `--btn-hover`, `--btn-ink` | white / ink | ink / white | the primary button |
| `--up` / `--down` / `--warn` (+`-soft`) | `#4fe0a8` / `#ff6b81` / `#f5c66b` | deeper | results and status only, always with a sign, arrow or word |
| `--card-edge`, `--card-lift` | | | the card's hairline + top highlight, and its shadow |
| `--glass`, `--glass-edge` | | | the header when scrolled, menus, popovers, toasts |

Type: **Geist** for words (`--type-display`, `--type-ui`), **Geist Mono** for every figure (`--type-data`, class
`.num`; tabular). Scale: labels 13 (`--fs-label`), meta 13.5, UI 14.5, body 15, lead 16 to 19, h3 18 to 22, h2 24 to 34,
page title `--fs-title` 36 to 56, hub `--fs-hub` 48 to 84. Titles 600 weight, tracking `-0.04em`. Labels are **sentence
case** (no tracked uppercase). Nothing under 13px.

Corners: `--r-sm` 12 (inputs), `--r-md` 16 (menus), `--r-lg` 20 (inner panels), `--r-card` 22 (cards), `--r-xl` 24
(windows), `--r-pill` (buttons, segment tracks, chips, nav).

Spacing: 4 8 12 16 24 32 48 64 96 (`--space-1..9`). Card padding 20 to 28. Section gaps 48 to 64. One page column:
`--app-max` wide with `--app-gutter`.

Motion (`--t-press` 90, `--t-fast` 150, `--t-base` 220, `--t-slow` 360; `--ease-out`, `--ease-enter`): transform,
opacity and colour only. Hover lifts 1px (fine pointers only), press sinks to .985. Chosen states slide (motion
`layoutId`). Stagger 30 to 50 ms for a list arriving once. No parallax on text, no glow sweeps, no bouncing. Everything
stops with `prefers-reduced-motion`.

## Personality

Every place has a signature hue (`--hue-trade` cyan, `--hue-baskets` amber, `--hue-positions` green, `--hue-automate`
cold blue, `--hue-earn` lichen lime, `--hue-social` polar rose, `--hue-history`, `--hue-account`); `data-hue="earn"` on an
element sets `--hue`, `--hue-soft` and `--hue-glow` for its subtree. Use the hue for the place's icon tiles, a soft corner
glow on its cards, its chart lines and its chosen states, never for body text. Basket themes have their own bespoke
duotone icons (`BucketIcon`, `tile` / `colored`) and colours (`bucketHue()` in `lib/perps-app/bucket-hues.ts`); coins
carry their brand tint (`perps-app/coin-tints.ts`). No two neighbouring cards share a composition: each shows its own
live picture (a chart, a rule sentence, a podium, a mosaic), and signed-out states are centred previews with one action.

## The kit (`src/components/ui/*`, styles `src/styles/ui.css`)

`Button` (pills: `primary` = the one solid button of a region in `--btn`; `secondary` = frosted pill with a hairline;
`quiet` / `danger` = text with a soft pill on hover), `IconButton` (round), `Card` (the material above; `interactive`
lifts), `Sheet` (centred window, 24px corners), `Menu`, `Popover`, `Tooltip` (inverted: text colour pill),
`Tabs` and `Segmented` (a pill track; the chosen item on a lit pill that slides; `tone` up / down tints it),
`Switch` (accent track when on, white thumb), `Slider`, `NumberField` (a figure in a sunken well; accent ring on focus),
`Stat` (delta in a tinted pill with an arrow), `Figure` (animated numbers, @number-flow/react: use it for balances,
prices and results that change while you look), `Empty` (icon in an aurora disc, one line, one action), `Skeleton`,
`List`/`Row` (hairlines; action rows light up on hover; row icons sit in a small tile), `Kicker` (sentence case; the
page's own kicker has an aurora dot), `PageHeader`, toasts (`toast()` / `useToast()`, drawn by sonner).

Build new screens from the kit. Page stylesheets style only their own classes and use the tokens.

## Round 3: icons, glass, selection (owner, 6 Dec 2026)

- **Icons:** never a thin outline icon in a dark square. Tiles are `GlassIcon` (ui/GlassIcon.tsx): a small app icon of
  lit glass in the item's hue with a Phosphor glyph (`solid` for headers, places and products; `soft` for dense lists).
  Glyphs per place / product: `ui/place-icons.ts`. Lucide stays only for inline controls (chevrons, arrows, close).
  Coins always show their real logo; basket themes their bespoke `BucketIcon`; people an `Orb` (ui/Orb.tsx).
- **Switchers** (`Tabs`, `Segmented`): a sunken track; the chosen option is a raised glass pill (CSS: a light fill, a top
  highlight, a hairline, a soft shadow) that slides to a new choice. No WebGL glass: a trial of a liquid-glass lens on
  every switcher showed artefacts and colour fringes and was removed (owner, 6 Dec 2026). Hand-made pill tracks are not
  allowed; use the kit.
- **Picked items** (a market, a coin, a basket, a Space, a vault): `.ui-picked` (a soft hue fill, a glowing leading bar)
  and `.ui-check-disc`; never an outlined box.
- **No sideways scrolling inside a panel.** Content wraps or fits; only the header's phone nav row scrolls sideways.
- **One home per product.** Coins and A vs B trade on Trade; themes (ready-made and your own) live on Baskets.

## Rules

1. **One surface per region.** A card holds space and hairlines; a card inside a card drops its surface.
2. **One primary button per region**, in `--btn`. Up / Down actions use `--up` / `--down` fills with dark ink.
3. **Choices are pill tracks** (Tabs, Segmented, the header nav): the chosen one on a lit pill, never just a colour.
4. **Numbers are the heroes.** Big figures in Geist 600 with tight tracking; every figure in Geist Mono, tabular.
5. **Colour has meaning.** Neutral by default; accent for live or chosen; green / red only with a sign, an arrow or a
   word; no violet, no gradients on buttons.
6. **The sky stays behind.** Never put text straight on the brightest aurora; cards carry content. Heroes (the Markets
   hub, the presentation page) may let more sky through; working screens are calmer (AmbientSky `calm`).
7. **Less text.** Icon + number + one word; one line of help at most; toasts one short line.
8. **States are designed.** Every list has an empty state, a loading skeleton and an error with retry.
9. **Focus is visible**: the 2px accent ring for keyboards; windows trap focus and close on Esc.
10. **Every money action** says what it costs and what can be lost before it is signed. Say "Space", never "wallet",
    except in Account and backup where the address matters.

## Files

`src/styles/global.css` imports everything; `arcto.css` = tokens and type; `ui.css` = the kit; `polar.css` = the shell
(sky, header, nav, menus, scrollbars), loaded last. One file per area for the rest (`trade-screen.css`, `places.css`,
`markets.css` …). No sub-folders under `src/styles`.
