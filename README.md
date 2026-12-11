# Token Radar — Pre-Token Launch Valuation Board

Ranks pre-token protocols by implied launch value, from a sealed DefiLlama
snapshot (2026-11-14). Built for make.fun bounty `token-radar-01`.

## What it does

- Scores **178 pre-token protocols**: the full **40-protocol watchlist**
  (TVL ≥ $50M, no token on record) plus 138 early pre-token protocols below
  the floor.
- Ranks them by implied launch value and renders a static dashboard:
  ranked board, per-protocol detail (valuation derivation + 6-step farm
  plan), filters (category, chain, minimum implied value, search), and a
  live-token comparables view.
- Sets aside 24 live-token protocols as the comparables reference set.

## Model: radar-2

- Huber IRLS log-log regression of market cap on TVL over traded,
  non-CEX peers (119 peers, 33 categories), with Bayesian-shrunk
  per-category intercept/slope deviations.
- Pre-token base multiple capped at `min(fitted peer multiple, 0.25x TVL)`.
- Bounded growth (7-day TVL change), maturity (protocol age) and chain
  breadth factors; composite clamped to [0.65x, 1.45x].
- Leave-one-out backtest: median absolute log error **1.3348** (median
  factor error ~3.80x) vs **1.6017** for a flat 0.25x TVL baseline — a
  ~16.6% error reduction. Valuations are relative sizing for research, not
  price targets.

## Top of the board

| Rank | Protocol | TVL | Implied value |
| --- | --- | --- | --- |
| 1 | Steakhouse Financial | $2.75B | $82.8M |
| 2 | Gauntlet | $1.58B | $70.3M |
| 3 | USDD | $1.06B | $47.2M |
| 4 | Bittensor dTAO | $376M | $43.2M |
| 5 | RockawayX | $293M | $30.7M |

## Run it

Requires Node.js 22.18+.

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

This writes `out/board.json` (178 rows), `out/data.js`, `out/dashboard/`
(the static page), `out/screenshots/` and `out/dossier.json`. Open
`out/dashboard/index.html` in a browser — the page is static, makes no
network requests, and reads only `window.RADAR` from `data.js`.

## Layout

- `main.ts` — entrypoint (Node 22): reads the snapshot, writes the board,
  data.js, dashboard, screenshots and dossier.
- `lib/model.ts` — the radar-2 model, board builder, farm plans, backtest.
- `vendor/makefun-board.ts` — kit vendor code (board validation, dossier).
- `dashboard/` — static dashboard (`index.html`, `app.css`, `app.js`).
- `screenshots/` — board, protocol detail, and filtered views.
- `.makefun/owner.json` — entry wallet claim.

## Build note

Model and dashboard were written with Gemini (web chat) step by step;
assembly, verification, screenshots and submission were done locally.
This entry is submitted handed-over, so it is ranked where it scores but
takes no paid place.

## License

MIT — see `LICENSE`.
