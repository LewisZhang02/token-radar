# Token Radar — peer-calibrated launch values, odds and farm plans

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/LewisZhang02/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/LewisZhang02/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

Entry for the make.fun bounty **Build the best token launch radar**
(token-radar-01).

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama snapshot
at `/input/snapshot.json`, ranks every protocol that records no token by a
peer-calibrated implied launch value, and writes `/output/board.json`, the
dashboard dataset, the static dashboard and `/output/dossier.json`.

## Model

- **Classification.** A protocol is ranked only if it records no token (no
  market cap, CoinGecko id or symbol) and passes the house watchlist rule's
  visible conditions: not a CEX, bridge or liquid-staking/restaking product,
  not a versioned pool, no wrapped/staked wording, no exchange prefix. All 758
  snapshot protocols are accounted for exactly once on the dashboard's
  integrity strip (ranked / valuation peers / token-without-mcap / excluded by
  reason). Protocols above the $50M floor that pass every visible condition
  yet are off the watchlist are flagged *parent-linked* (the one invisible
  condition — a recorded parent protocol — must have failed) and carry a
  stated odds haircut.
- **Implied value.** `log mcap = a + b·log TVL + meta-group offset + category
  offset + g·clamp(7d growth) + 0.05·log-age maturity prior`, fitted on the
  snapshot's own 128 tokenized peers. The Huber-robust size curve captures the
  snapshot's central fact: mcap/TVL multiples fall steeply as TVL grows. The
  growth coefficient is fitted negative — a 7-day TVL spike inflates the
  multiple's denominator before token value follows, so hot weeks are corrected
  down rather than extrapolated. Offsets are shrunk toward zero and capped.
  Variants are selected by deterministic 5-fold cross-validation on held-out
  peers (within 0.01 log-RMSE of the best, the variant pricing growth and
  maturity is preferred; both terms are bounded); the dashboard prints the full
  table next to the flat 0.25×TVL starter model, plus 10–90% prediction
  intervals from held-out residuals.
- **Launch odds.** A logistic model of "records a token" over all 758
  protocols (size, age, shrunk category token rate, chains, growth), also
  selected by held-out AUC. It is a peer-record rate, not a launch forecast.
- **Farm plans.** Category-driven concrete steps with three capital tiers
  ($100 / $500 / $5,000). Expected value uses a stated airdrop-pool scenario
  (4% of implied value across an estimated qualifying-wallet count), a
  points-tier allocation lens with a pro-rata bound beside it, gas by chain
  class, time at $15/h and capital at 4% APR — every assumption printed, with
  a net-per-hour verdict per protocol.

No protocol name is special-cased: one function scores every row from the
snapshot's own figures, and the page recomputes each row from its printed
multiplier breakdown to check it against `board.json`.

## Run locally

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Two runs on the same snapshot write identical bytes (deterministic folds, no
clock, no randomness).
