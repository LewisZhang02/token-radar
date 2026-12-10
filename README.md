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
- **Implied value.** `log mcap = a + b·log TVL + meta-group offset +
  g·clamp(7d growth) + 0.05·log-age maturity prior + d·(log-age × size)`,
  fitted on the snapshot's own 128 tokenized peers. The Huber-robust size
  curve captures the snapshot's central fact: mcap/TVL multiples fall steeply
  as TVL grows. The growth coefficient is fitted negative — a 7-day TVL spike
  inflates the multiple's denominator before token value follows, so hot weeks
  are corrected down rather than extrapolated. Offsets are shrunk toward zero
  and capped. Terms are selected by **two held-out tests**: a candidate term
  is kept only if it improves deterministic 5-fold CV log-RMSE and worsens
  neither walk-forward split (train on peers listed by 2022 / mid-2024, test
  on newer ones). The TVL×age interaction passes (median miss ×3.37 CV /
  ×3.08 walk-forward vs ×5.11 / ×5.24 for the flat 0.25×TVL starter); a
  hash-noise placebo and a quadratic size term fail the same rule and are
  dropped, with the table printed on the dashboard. Rank ranges come from 200
  seeded peer-bootstrap refits (p10–p90 whiskers on the board).
- **Launch odds.** A logistic model of "records a token" over the 525
  candidate protocols (the six non-candidate categories excluded from
  training), with category rates computed inside each training fold so no
  held-out label leaks. v2 adds size/age curvature and three snapshot rule
  flags (held-out AUC 0.81, Brier 0.18; calibration bins printed). It is a
  peer-record rate, not a launch forecast; walk-forward odds are weak for
  every variant and the dashboard says so.
- **Farm plans.** Category-driven concrete steps with three capital tiers
  ($100 / $500 / $5,000). Expected value uses a stated airdrop-pool scenario
  (4% of implied value across an estimated qualifying-wallet count), a
  points-tier allocation lens with a pro-rata bound beside it, gas by chain
  class, time at $15/h and capital at 4% APR — every assumption printed, with
  a net-per-hour verdict per protocol, pool sensitivity at 2% / 4% / 8% and
  the break-even pool share against leaving the capital idle.

No protocol name is special-cased: one function scores every row from the
snapshot's own figures, and the page recomputes each row from its printed
multiplier breakdown to check it against `board.json`.

## Run locally

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Two runs on the same snapshot write identical bytes (deterministic folds, no
clock, no randomness).
