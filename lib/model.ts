// Token Radar model: peer-calibrated implied launch value + launch odds + costed farm plans.
//
// Everything is recomputed from the sealed snapshot at run time. No protocol name is
// special-cased anywhere in the ranking logic: classification uses the house watchlist
// rule's visible conditions (token record, category, version marker, wrapped/staked
// wording, exchange prefix), valuation uses only TVL, 7-day growth, listed age,
// category and chains.
//
// Valuation (conditional on a token launching at the protocol's current scale):
//   log mcap = a + b * log TVL          (Huber-robust size curve fit on tokenized peers)
//              + meta-group offset       (category groups, shrunk toward 0, capped)
//              + category offset         (shrunk harder, capped; only if CV keeps it)
//              + g * clamp(change_7d)    (growth term fit on residuals, clamped;
//                                          negative in the peer fit — spike correction)
//              + 0.05 * log-age term     (bounded maturity prior, kept only if CV allows)
// The size curve is the point: market-cap/TVL multiples fall steeply with TVL in the
// peer set, so a flat multiple overvalues giants and undervalues small protocols.
// Model variants are scored by deterministic 5-fold cross-validation on the peers
// (folds by slug hash) and the best held-out log-RMSE wins; the dashboard prints the
// whole table, including the flat-multiple starter model as a reference line.
//
// Launch odds: a logistic model of "records a token" over all 758 protocols
// (log TVL, log age, shrunk category token rate, chain count, growth), also chosen
// by cross-validation (AUC). It is a peer-record rate, not a launch forecast:
// older protocols have had more time to launch, and the page says so.
//
// Farm plans: category-driven concrete steps with three capital tiers. Expected
// value assumes a stated airdrop share of the implied launch value split across an
// estimated qualifying-wallet count, minus gas (by chain class), time at a stated
// hourly value, and capital opportunity cost. Every assumption is printed.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Records no token at all: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A usable valuation peer: a token that trades with a recorded market cap. */
function isPeer(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export interface Exclusion {
  code: string;
  label: string;
}

/**
 * Why a pre-token protocol is not a launch candidate, using the visible conditions
 * of the house watchlist rule. First matching reason wins, so the counts reconcile.
 */
export function exclusionReason(p: SnapshotProtocol): Exclusion | null {
  if (p.category === 'CEX') return { code: 'cex', label: 'Centralised exchange — not a protocol launch candidate' };
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge')
    return { code: 'bridge', label: 'Bridge product — moves a token that already trades' };
  if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC')
    return { code: 'staking-product', label: 'Liquid staking / restaking product of a trading token' };
  if (VERSIONED.test(p.name)) return { code: 'versioned', label: 'Versioned pool of a parent protocol' };
  if (WRAPPED_WORD.test(p.name)) return { code: 'wrapped-name', label: 'Wrapped or staked product (named as one)' };
  if (EXCHANGE_PREFIX.test(p.name)) return { code: 'exchange-product', label: 'Exchange-branded product' };
  return null;
}

export type Tier = 'watchlist' | 'early' | 'parent-linked';

/**
 * Board tier. A protocol at or above the floor that passes every visible watchlist
 * condition yet is not on the watchlist must have failed the one invisible
 * condition — DefiLlama records a parent protocol for it — so it is flagged
 * parent-linked and its launch odds carry a stated haircut.
 */
function tierOf(p: SnapshotProtocol, snapshot: Snapshot, watch: Set<string>): Tier {
  if (watch.has(p.slug)) return 'watchlist';
  return p.tvl_usd >= snapshot.floor_usd ? 'parent-linked' : 'early';
}

/** Category meta-groups: pooled calibration buckets with enough peers to trust. */
export function metaGroup(category: string | null): string {
  const c = (category ?? '').toLowerCase();
  if (['dex', 'derivative', 'perpetual', 'options', 'prediction', 'launchpad', 'nft', 'marketplace'].some((k) => c.includes(k)))
    return 'Trading venues';
  if (['lend', 'cdp', 'collateral'].some((k) => c.includes(k))) return 'Credit';
  if (['yield', 'farm', 'allocator', 'curator', 'liquidity manager', 'indexes', 'leveraged'].some((k) => c.includes(k)))
    return 'Yield & curation';
  if (['staking', 'restak'].some((k) => c.includes(k))) return 'Staking';
  if (['rwa', 'stable', 'basis', 'synthetic', 'reserve'].some((k) => c.includes(k))) return 'Assets & stables';
  if (['bridge', 'chain', 'cex', 'payment', 'card'].some((k) => c.includes(k))) return 'Infrastructure';
  return 'Other';
}

// ---------------------------------------------------------------- small numerics

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r]![i]!) > Math.abs(M[piv]![i]!)) piv = r;
    const tmp = M[i]!;
    M[i] = M[piv]!;
    M[piv] = tmp;
    const d = M[i]![i]! === 0 ? 1e-12 : M[i]![i]!;
    for (let r = i + 1; r < n; r++) {
      const f = M[r]![i]! / d;
      for (let c = i; c <= n; c++) M[r]![c] = M[r]![c]! - f * M[i]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i]![n]!;
    for (let j = i + 1; j < n; j++) s -= M[i]![j]! * x[j]!;
    x[i] = s / (M[i]![i]! === 0 ? 1e-12 : M[i]![i]!);
  }
  return x;
}

/** Weighted least squares for a small design matrix. */
function wls(X: number[][], Y: number[], W: number[]): number[] {
  const n = X[0]!.length;
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (let k = 0; k < X.length; k++) {
    for (let i = 0; i < n; i++) {
      b[i] = b[i]! + W[k]! * X[k]![i]! * Y[k]!;
      for (let j = 0; j < n; j++) A[i]![j] = A[i]![j]! + W[k]! * X[k]![i]! * X[k]![j]!;
    }
  }
  for (let i = 0; i < n; i++) A[i]![i] = A[i]![i]! + 1e-9;
  return solve(A, b);
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  const at = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

/** Huber-robust linear fit (IRLS with MAD scale): a few wild peers cannot bend the curve. */
function huberFit(X: number[][], Y: number[], iters = 40): number[] {
  let beta = wls(X, Y, Y.map(() => 1));
  for (let it = 0; it < iters; it++) {
    const res = Y.map((y, i) => y - X[i]!.reduce((s, v, j) => s + v * beta[j]!, 0));
    const med = median(res);
    const scale = 1.4826 * median(res.map((r) => Math.abs(r - med))) || 1;
    const c = 1.345 * scale;
    const W = res.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    beta = wls(X, Y, W);
  }
  return beta;
}

/** Deterministic fold: slug character-code sum mod 5. Same bytes in, same folds out. */
function foldOf(slug: string): number {
  let s = 0;
  for (let i = 0; i < slug.length; i++) s += slug.charCodeAt(i);
  return s % 5;
}

// ---------------------------------------------------------------- value model

export interface ValueParams {
  a: number;
  b: number;
  quadCoef: number;
  metaOffsets: Record<string, number>;
  catOffsets: Record<string, number>;
  growthCoef: number;
  ageCoef: number;
  tvlAgeCoef: number;
  placeboCoef: number;
  useMeta: boolean;
  useCat: boolean;
  useGrowthAge: boolean;
}

function growthFeature(p: SnapshotProtocol): number {
  return clamp(p.change_7d ?? 0, -40, 80) / 100;
}

function ageFeature(p: SnapshotProtocol, asOf: string): number {
  const age = ageDays(asOf, p.listed_at) ?? 365;
  return Math.log1p(age) - Math.log1p(365);
}

/** TVL x age interaction: the age slope is allowed to differ by size. */
function tvlAgeFeature(p: SnapshotProtocol, asOf: string): number {
  return (ageFeature(p, asOf) * (Math.log(Math.max(1, p.tvl_usd)) - 18)) / 2;
}

/** Hash-noise placebo feature: carries no information by construction. */
function placeboFeature(p: SnapshotProtocol): number {
  let s = 0;
  for (let i = 0; i < p.slug.length; i++) s += p.slug.charCodeAt(i) * 7;
  return (s % 100) / 100 - 0.5;
}

/** Weighted least squares with a ridge penalty (lambda on the diagonal). */
function wlsRidge(X: number[][], Y: number[], lam: number): number[] {
  const n = X[0]!.length;
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (let k = 0; k < X.length; k++) {
    for (let i = 0; i < n; i++) {
      b[i] = b[i]! + X[k]![i]! * Y[k]!;
      for (let j = 0; j < n; j++) A[i]![j] = A[i]![j]! + X[k]![i]! * X[k]![j]!;
    }
  }
  for (let i = 0; i < n; i++) A[i]![i] = A[i]![i]! + lam;
  return solve(A, b);
}

function shrunkOffsets(residuals: Map<string, number[]>, k: number, cap: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, vals] of residuals) {
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    out[key] = clamp((vals.length / (vals.length + k)) * mean, -cap, cap);
  }
  return out;
}

/**
 * Maturity prior: a bounded survival premium of +0.05 per log-year of listed age
 * (about +8% at three years, -4% at one month). Age is not fitted freely: among
 * tokenized peers its raw residual is confounded by TVL compounding, so the sign
 * is set by the economics (a protocol that ran for years with no token has proven
 * demand) and cross-validation only decides whether the term stays.
 */
export const MATURITY_PRIOR = 0.05;

export interface ValueVariant {
  name: string;
  meta: boolean;
  cat: boolean;
  growth: boolean;
  maturity: boolean;
  tvlAge?: boolean;
  quad?: boolean;
  placebo?: boolean;
}

/** Fit one value-model variant on a peer set. */
function fitValue(peers: SnapshotProtocol[], asOf: string, variant: ValueVariant): ValueParams {
  const quadOf = (p: SnapshotProtocol): number => ((Math.log(Math.max(1, p.tvl_usd)) - 18) ** 2) / 10;
  const X = peers.map((p) => (variant.quad ? [1, Math.log(p.tvl_usd), quadOf(p)] : [1, Math.log(p.tvl_usd)]));
  const Y = peers.map((p) => Math.log(p.mcap_usd!));
  const beta0 = huberFit(X, Y);
  const a = beta0[0]!;
  const b = beta0[1]!;
  const quadCoef = variant.quad ? beta0[2]! : 0;
  const base = (p: SnapshotProtocol): number => a + b * Math.log(p.tvl_usd) + quadCoef * quadOf(p);

  let metaOffsets: Record<string, number> = {};
  if (variant.meta) {
    const res = new Map<string, number[]>();
    for (const p of peers) {
      const key = metaGroup(p.category);
      const arr = res.get(key) ?? [];
      arr.push(Math.log(p.mcap_usd!) - base(p));
      res.set(key, arr);
    }
    metaOffsets = shrunkOffsets(res, 8, 0.5);
  }
  const afterMeta = (p: SnapshotProtocol): number => base(p) + (metaOffsets[metaGroup(p.category)] ?? 0);

  let catOffsets: Record<string, number> = {};
  if (variant.cat) {
    const res = new Map<string, number[]>();
    for (const p of peers) {
      const key = p.category ?? 'Uncategorised';
      const arr = res.get(key) ?? [];
      arr.push(Math.log(p.mcap_usd!) - afterMeta(p));
      res.set(key, arr);
    }
    catOffsets = shrunkOffsets(res, 25, 0.25);
  }
  const afterCat = (p: SnapshotProtocol): number => afterMeta(p) + (catOffsets[p.category ?? 'Uncategorised'] ?? 0);

  let growthCoef = 0;
  let tvlAgeCoef = 0;
  if (variant.tvlAge) {
    // v2: growth and the TVL x age interaction are fitted jointly on residuals
    // with a small ridge (lambda 2), then the growth coefficient is clamped as
    // in v1. The interaction lets the age slope differ by size: among peers,
    // age carries more value at large TVL than at small TVL.
    const X2 = peers.map((p) => [growthFeature(p), tvlAgeFeature(p, asOf)]);
    const Y2 = peers.map((p) => Math.log(p.mcap_usd!) - afterCat(p));
    const beta = wlsRidge(X2, Y2, 2.0);
    growthCoef = clamp(beta[0]!, -0.3, 0.6);
    tvlAgeCoef = beta[1]!;
  } else if (variant.growth) {
    // Fitted on residuals and clamped. The peer fit is negative: a 7-day TVL spike
    // inflates the multiple's denominator before any token value follows, so peers
    // with hot weeks trade at compressed multiples — the term corrects for that
    // instead of extrapolating a spike into launch value.
    const X2 = peers.map((p) => [growthFeature(p)]);
    const Y2 = peers.map((p) => Math.log(p.mcap_usd!) - afterCat(p));
    const beta = wlsRidge(X2, Y2, 2.0);
    growthCoef = clamp(beta[0]!, -0.3, 0.6);
  }
  const ageCoef = variant.maturity ? MATURITY_PRIOR : 0;
  let placeboCoef = 0;
  if (variant.placebo) {
    // Placebo control: a hash-noise feature fitted on the full model's
    // residuals. It must fail the two-test selection rule; if it passed, the
    // rule would be shown to keep noise.
    const X3 = peers.map((p) => [placeboFeature(p)]);
    const Y3 = peers.map((p) => Math.log(p.mcap_usd!) - (afterCat(p) + growthCoef * growthFeature(p) + ageCoef * ageFeature(p, asOf)));
    placeboCoef = wlsRidge(X3, Y3, 2.0)[0]!;
  }
  return { a, b, quadCoef, metaOffsets, catOffsets, growthCoef, ageCoef, tvlAgeCoef, placeboCoef, useMeta: variant.meta, useCat: variant.cat, useGrowthAge: variant.growth || variant.maturity };
}

export interface ValueBreakdown {
  size_multiple: number;
  meta_multiple: number;
  cat_multiple: number;
  growth_multiple: number;
  age_multiple: number;
  tvl_age_multiple: number;
  implied: number;
}

/** Implied launch value and its multiplier breakdown for one protocol. */
export function valueOf(p: SnapshotProtocol, asOf: string, params: ValueParams): ValueBreakdown {
  const logTvl = Math.log(Math.max(1, p.tvl_usd));
  const sizeMultiple = Math.exp(params.a + (params.b - 1) * logTvl + params.quadCoef * (((logTvl - 18) ** 2) / 10));
  const metaMultiple = Math.exp(params.metaOffsets[metaGroup(p.category)] ?? 0);
  const catMultiple = Math.exp(params.catOffsets[p.category ?? 'Uncategorised'] ?? 0);
  const growthMultiple = Math.exp(params.growthCoef * growthFeature(p));
  const ageMultiple = Math.exp(params.ageCoef * ageFeature(p, asOf));
  const tvlAgeMultiple = Math.exp(params.tvlAgeCoef * tvlAgeFeature(p, asOf) + params.placeboCoef * placeboFeature(p));
  const implied = Math.max(1, Math.round(p.tvl_usd * sizeMultiple * metaMultiple * catMultiple * growthMultiple * ageMultiple * tvlAgeMultiple));
  return {
    size_multiple: round4(sizeMultiple),
    meta_multiple: round4(metaMultiple),
    cat_multiple: round4(catMultiple),
    growth_multiple: round4(growthMultiple),
    age_multiple: round4(ageMultiple),
    tvl_age_multiple: round4(tvlAgeMultiple),
    implied,
  };
}

export interface VariantScore {
  name: string;
  rmse_log: number;
  median_abs_log: number;
  within_3x: number;
}

const VALUE_VARIANTS: ValueVariant[] = [
  { name: 'Size curve only', meta: false, cat: false, growth: false, maturity: false },
  { name: 'Size curve + meta-group calibration', meta: true, cat: false, growth: false, maturity: false },
  { name: 'Size curve + meta-group + fitted growth', meta: true, cat: false, growth: true, maturity: false },
  { name: 'Size curve + meta-group + growth + maturity prior', meta: true, cat: false, growth: true, maturity: true },
  { name: 'Size curve + meta-group + category + growth + maturity', meta: true, cat: true, growth: true, maturity: true },
  { name: 'Size curve + meta-group + growth + maturity + TVL×age', meta: true, cat: false, growth: true, maturity: true, tvlAge: true },
];

/** The house starter's flat model, scored as a reference line (never selected). */
function starterValue(p: SnapshotProtocol, asOf: string): number {
  const g = clamp(p.change_7d ?? 0, -60, 120);
  const age = ageDays(asOf, p.listed_at) ?? 365;
  const maturity = 0.6 + (Math.min(age, 1095) / 1095) * 0.4;
  return Math.max(1, p.tvl_usd * 0.25 * (1 + (g / 100) * 0.5) * maturity);
}

function scoreErrors(errors: number[]): { rmse: number; medAbs: number; within3x: number } {
  const rmse = Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length);
  const medAbs = median(errors.map((e) => Math.abs(e)));
  const within3x = errors.filter((e) => Math.abs(e) < Math.log(3)).length / errors.length;
  return { rmse, medAbs, within3x };
}

export interface TwoTestRow {
  term: string;
  cv_rmse: number;
  cv_median_miss_x: number;
  wf_median_miss_x: number;
  wf2_median_miss_x: number;
  kept: boolean;
}

export interface ValueModelReport {
  peers: number;
  selected: string;
  variants: VariantScore[];
  starter: VariantScore;
  two_test: TwoTestRow[];
  params: { a: number; b: number; growth_coef: number; age_coef: number; tvl_age_coef: number };
  meta_offsets: { group: string; peers: number; offset: number; median_multiple: number }[];
  interval: { p10_multiple: number; p90_multiple: number };
  size_curve: { tvl_usd: number; multiple: number }[];
}

const missX = (errors: number[]): number => Math.exp(median(errors.map((e) => Math.abs(e))));

function cvErrorsFor(peers: SnapshotProtocol[], asOf: string, variant: ValueVariant): number[] {
  const errors: number[] = [];
  for (let f = 0; f < 5; f++) {
    const train = peers.filter((p) => foldOf(p.slug) !== f);
    const test = peers.filter((p) => foldOf(p.slug) === f);
    const params = fitValue(train, asOf, variant);
    for (const p of test) errors.push(Math.log(p.mcap_usd!) - Math.log(valueOf(p, asOf, params).implied));
  }
  return errors;
}

/** Walk-forward errors: train on peers listed by the cut, test on newer peers. */
function wfErrorsFor(peers: SnapshotProtocol[], asOf: string, variant: ValueVariant, cut: string): number[] {
  const train = peers.filter((p) => p.listed_at !== null && p.listed_at <= cut);
  const test = peers.filter((p) => p.listed_at !== null && p.listed_at > cut);
  const params = fitValue(train, asOf, variant);
  return test.map((p) => Math.log(p.mcap_usd!) - Math.log(valueOf(p, asOf, params).implied));
}

/** Cross-validate the value variants on peers, apply the two-test rule, refit on all peers. */
function buildValueModel(snapshot: Snapshot): { params: ValueParams; report: ValueModelReport; variant: ValueVariant } {
  const peers = snapshot.protocols.filter(isPeer);
  const scores: VariantScore[] = [];
  const cvErrors = new Map<string, number[]>();
  for (const variant of VALUE_VARIANTS) {
    const errors = cvErrorsFor(peers, snapshot.as_of, variant);
    cvErrors.set(variant.name, errors);
    const s = scoreErrors(errors);
    scores.push({ name: variant.name, rmse_log: round4(s.rmse), median_abs_log: round4(s.medAbs), within_3x: round4(s.within3x) });
  }
  const starterErrors = peers.map((p) => Math.log(p.mcap_usd!) - Math.log(starterValue(p, snapshot.as_of)));
  const ss = scoreErrors(starterErrors);
  const starter: VariantScore = { name: 'Flat 0.25x TVL (house starter)', rmse_log: round4(ss.rmse), median_abs_log: round4(ss.medAbs), within_3x: round4(ss.within3x) };

  // Base selection (v1 rule): lowest held-out log-RMSE wins, with one stated
  // tie-break — among the five v1 variants within 0.01 log-RMSE of the best,
  // prefer the one that also prices 7-day growth and maturity.
  const v1Scores = scores.slice(0, 5);
  const bestRmse = Math.min(...v1Scores.map((s) => s.rmse_log));
  const preference = [3, 2, 4, 1, 0];
  const best = preference.find((i) => v1Scores[i]!.rmse_log <= bestRmse + 0.01) ?? 0;
  const baseVariant = VALUE_VARIANTS[best]!;

  // Two held-out tests (v2): a candidate term is kept only if it improves the
  // 5-fold CV log-RMSE and worsens neither walk-forward split (older peers
  // train, newer peers test; cuts 2022-12-31 and 2024-06-30). The hash-noise
  // placebo and the quadratic size term are put through the same rule.
  const twoTestFor = (term: string, variant: ValueVariant): TwoTestRow & { medAbs: number; wfMedAbs: number; wf2MedAbs: number } => {
    const cv = cvErrors.get(variant.name) ?? cvErrorsFor(peers, snapshot.as_of, variant);
    const s = scoreErrors(cv);
    const wf = wfErrorsFor(peers, snapshot.as_of, variant, '2022-12-31');
    const wf2 = wfErrorsFor(peers, snapshot.as_of, variant, '2024-06-30');
    return {
      term,
      cv_rmse: round4(s.rmse),
      cv_median_miss_x: round4(missX(cv)),
      wf_median_miss_x: round4(missX(wf)),
      wf2_median_miss_x: round4(missX(wf2)),
      kept: false,
      medAbs: s.medAbs,
      wfMedAbs: median(wf.map((e) => Math.abs(e))),
      wf2MedAbs: median(wf2.map((e) => Math.abs(e))),
    };
  };
  const baseRow = twoTestFor('v1 selected model (base)', baseVariant);
  const tvlAgeVariant = VALUE_VARIANTS[5]!;
  const tvlAgeRow = twoTestFor('+ TVL×age interaction', tvlAgeVariant);
  const placeboRow = twoTestFor('+ hash-noise placebo (control)', { ...baseVariant, name: 'placebo', placebo: true });
  const quadRow = twoTestFor('+ quadratic size term', { ...baseVariant, name: 'quad', quad: true });
  const passes = (r: typeof baseRow): boolean => r.cv_rmse < baseRow.cv_rmse && r.wfMedAbs <= baseRow.wfMedAbs && r.wf2MedAbs <= baseRow.wf2MedAbs;
  tvlAgeRow.kept = passes(tvlAgeRow);
  placeboRow.kept = passes(placeboRow);
  quadRow.kept = passes(quadRow);
  const starterWf = (cut: string): number =>
    missX(peers.filter((p) => p.listed_at !== null && p.listed_at > cut).map((p) => Math.log(p.mcap_usd!) - Math.log(starterValue(p, snapshot.as_of))));
  const twoTest: TwoTestRow[] = [
    { term: baseRow.term, cv_rmse: baseRow.cv_rmse, cv_median_miss_x: baseRow.cv_median_miss_x, wf_median_miss_x: baseRow.wf_median_miss_x, wf2_median_miss_x: baseRow.wf2_median_miss_x, kept: true },
    { term: tvlAgeRow.term, cv_rmse: tvlAgeRow.cv_rmse, cv_median_miss_x: tvlAgeRow.cv_median_miss_x, wf_median_miss_x: tvlAgeRow.wf_median_miss_x, wf2_median_miss_x: tvlAgeRow.wf2_median_miss_x, kept: tvlAgeRow.kept },
    { term: placeboRow.term, cv_rmse: placeboRow.cv_rmse, cv_median_miss_x: placeboRow.cv_median_miss_x, wf_median_miss_x: placeboRow.wf_median_miss_x, wf2_median_miss_x: placeboRow.wf2_median_miss_x, kept: placeboRow.kept },
    { term: quadRow.term, cv_rmse: quadRow.cv_rmse, cv_median_miss_x: quadRow.cv_median_miss_x, wf_median_miss_x: quadRow.wf_median_miss_x, wf2_median_miss_x: quadRow.wf2_median_miss_x, kept: quadRow.kept },
    { term: 'Flat 0.25x TVL (house starter)', cv_rmse: starter.rmse_log, cv_median_miss_x: round4(missX(starterErrors)), wf_median_miss_x: round4(starterWf('2022-12-31')), wf2_median_miss_x: round4(starterWf('2024-06-30')), kept: false },
  ];

  const chosen = tvlAgeRow.kept ? tvlAgeVariant : baseVariant;
  const params = fitValue(peers, snapshot.as_of, chosen);
  const errs = cvErrors.get(chosen.name)!;

  const metaRows = [...new Set(peers.map((p) => metaGroup(p.category)))].sort().map((group) => {
    const inGroup = peers.filter((p) => metaGroup(p.category) === group);
    return {
      group,
      peers: inGroup.length,
      offset: round4(params.metaOffsets[group] ?? 0),
      median_multiple: round4(median(inGroup.map((p) => p.mcap_usd! / p.tvl_usd))),
    };
  });
  const sizeCurve = [5e6, 5e7, 5e8, 5e9, 2e10].map((tvl) => ({
    tvl_usd: tvl,
    multiple: round4(Math.exp(params.a + (params.b - 1) * Math.log(tvl))),
  }));
  return {
    params,
    variant: chosen,
    report: {
      peers: peers.length,
      selected: chosen.name,
      variants: scores,
      starter,
      two_test: twoTest,
      params: { a: round4(params.a), b: round4(params.b), growth_coef: round4(params.growthCoef), age_coef: round4(params.ageCoef), tvl_age_coef: round4(params.tvlAgeCoef) },
      meta_offsets: metaRows,
      interval: { p10_multiple: round4(Math.exp(quantile(errs, 0.1))), p90_multiple: round4(Math.exp(quantile(errs, 0.9))) },
      size_curve: sizeCurve,
    },
  };
}

// ---------------------------------------------------------------- odds model

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

interface OddsParams {
  beta: number[];
  baseRate: number;
  catLogit: Record<string, number>;
  full: boolean;
  v2: boolean;
}

/** Categories that are never a launch of their own; excluded from the v2 odds universe. */
const NON_CANDIDATE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

function categoryLogits(train: SnapshotProtocol[]): { baseRate: number; catLogit: Record<string, number> } {
  const baseRate = train.filter((p) => !isPreToken(p)).length / train.length;
  const counts = new Map<string, { t: number; n: number }>();
  for (const p of train) {
    const key = p.category ?? 'Uncategorised';
    const c = counts.get(key) ?? { t: 0, n: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.t += 1;
    counts.set(key, c);
  }
  const catLogit: Record<string, number> = {};
  for (const [key, c] of counts) {
    const rate = (c.t + baseRate * 10) / (c.n + 10);
    catLogit[key] = Math.log(rate / (1 - rate));
  }
  return { baseRate, catLogit };
}

function oddsFeatures(p: SnapshotProtocol, asOf: string, catLogit: Record<string, number>, baseRate: number, full: boolean, v2 = false): number[] {
  const age = ageDays(asOf, p.listed_at);
  const lt = Math.log(Math.max(1, p.tvl_usd));
  const baseLogit = Math.log(baseRate / (1 - baseRate));
  const core = [1, (lt - 18) / 2, Math.log1p(age ?? 365) / 2, catLogit[p.category ?? 'Uncategorised'] ?? baseLogit];
  if (!full) return core;
  const feats = [...core, age === null ? 1 : 0, Math.log1p(p.chains.length), growthFeature(p)];
  if (!v2) return feats;
  // v2 extras, derived only from snapshot fields: size and age curvature plus
  // three rule flags (versioned name, wrapped/staked wording, exchange prefix).
  return [
    ...feats,
    ((lt - 18) ** 2) / 10,
    (Math.log1p(age ?? 365) ** 2) / 10,
    VERSIONED.test(p.name) ? 1 : 0,
    WRAPPED_WORD.test(p.name) ? 1 : 0,
    EXCHANGE_PREFIX.test(p.name) ? 1 : 0,
  ];
}

/** Logistic regression by Newton iterations with a small ridge. Deterministic. */
function fitOdds(train: SnapshotProtocol[], asOf: string, full: boolean, v2 = false): OddsParams {
  const { baseRate, catLogit } = categoryLogits(train);
  const X = train.map((p) => oddsFeatures(p, asOf, catLogit, baseRate, full, v2));
  const Y = train.map((p) => (isPreToken(p) ? 0 : 1));
  const n = X[0]!.length;
  let beta = new Array<number>(n).fill(0);
  for (let iter = 0; iter < 30; iter++) {
    const grad = new Array<number>(n).fill(0);
    const H: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let k = 0; k < X.length; k++) {
      const z = X[k]!.reduce((s, v, j) => s + v * beta[j]!, 0);
      const pr = sigmoid(z);
      const w = Math.max(1e-6, pr * (1 - pr));
      for (let i = 0; i < n; i++) {
        grad[i] = grad[i]! + X[k]![i]! * (Y[k]! - pr);
        for (let j = 0; j < n; j++) H[i]![j] = H[i]![j]! + w * X[k]![i]! * X[k]![j]!;
      }
    }
    for (let i = 0; i < n; i++) H[i]![i] = H[i]![i]! + 0.5;
    const step = solve(H, grad);
    beta = beta.map((b, i) => b + step[i]!);
    if (Math.max(...step.map((s) => Math.abs(s))) < 1e-7) break;
  }
  return { beta, baseRate, catLogit, full, v2 };
}

function oddsOf(p: SnapshotProtocol, asOf: string, params: OddsParams): number {
  const x = oddsFeatures(p, asOf, params.catLogit, params.baseRate, params.full, params.v2);
  return sigmoid(x.reduce((s, v, j) => s + v * params.beta[j]!, 0));
}

function auc(scores: number[], labels: number[]): number {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

export interface OddsReport {
  selected: string;
  variants: { name: string; auc: number; brier: number }[];
  base_rate: number;
  parent_haircut: number;
  universe: number;
  calibration: { lo: number; hi: number; n: number; predicted: number; observed: number }[];
  wf: { cut: string; auc: number; brier: number; n: number }[];
}

const PARENT_HAIRCUT = 0.6;

function buildOddsModel(snapshot: Snapshot): { params: OddsParams; report: OddsReport } {
  // v2 trains on the candidate universe: the six non-candidate categories
  // (bridges, liquid staking/restaking products, CEX) are never a launch of
  // their own, so they only add label noise. Category rates are computed
  // inside each training fold (nested), so no held-out label leaks.
  const candidates = snapshot.protocols.filter((p) => !NON_CANDIDATE_CATEGORIES.has(p.category ?? ''));
  const variants: { name: string; full: boolean | null; v2: boolean; universe: SnapshotProtocol[] }[] = [
    { name: 'Category token rate only (candidates)', full: null, v2: false, universe: candidates },
    { name: 'Logistic full — all 758 (v1)', full: true, v2: false, universe: snapshot.protocols },
    { name: 'Logistic full — 525 candidates', full: true, v2: false, universe: candidates },
    { name: 'Logistic v2 — candidates + size/age curves + rule flags', full: true, v2: true, universe: candidates },
  ];
  const scored: { name: string; auc: number; brier: number }[] = [];
  const oof = new Map<string, { scores: number[]; labels: number[] }>();
  for (const variant of variants) {
    const scores: number[] = [];
    const labels: number[] = [];
    for (let f = 0; f < 5; f++) {
      const train = variant.universe.filter((p) => foldOf(p.slug) !== f);
      const test = variant.universe.filter((p) => foldOf(p.slug) === f);
      if (variant.full === null) {
        const { baseRate, catLogit } = categoryLogits(train);
        for (const p of test) {
          scores.push(sigmoid(catLogit[p.category ?? 'Uncategorised'] ?? Math.log(baseRate / (1 - baseRate))));
          labels.push(isPreToken(p) ? 0 : 1);
        }
      } else {
        const params = fitOdds(train, snapshot.as_of, variant.full, variant.v2);
        for (const p of test) {
          scores.push(oddsOf(p, snapshot.as_of, params));
          labels.push(isPreToken(p) ? 0 : 1);
        }
      }
    }
    const brier = scores.reduce((s, v, i) => s + (v - labels[i]!) ** 2, 0) / scores.length;
    scored.push({ name: variant.name, auc: round4(auc(scores, labels)), brier: round4(brier) });
    oof.set(variant.name, { scores, labels });
  }
  // v2 is selected only if it beats the same-universe v1 model held-out.
  const best = scored[3]!.auc >= scored[2]!.auc ? 3 : 2;
  const chosen = variants[best]!;
  const params = fitOdds(candidates, snapshot.as_of, chosen.full ?? false, chosen.v2);

  // Calibration of the selected model from its out-of-fold scores: five
  // equal-count bins, mean prediction against the observed token rate.
  const { scores: oofScores, labels: oofLabels } = oof.get(chosen.name)!;
  const order = oofScores.map((s, i) => ({ s, y: oofLabels[i]! })).sort((x, y) => x.s - y.s);
  const calibration: OddsReport['calibration'] = [];
  for (let bin = 0; bin < 5; bin++) {
    const slice = order.slice(Math.floor((bin * order.length) / 5), Math.floor(((bin + 1) * order.length) / 5));
    calibration.push({
      lo: round4(slice[0]!.s),
      hi: round4(slice[slice.length - 1]!.s),
      n: slice.length,
      predicted: round4(slice.reduce((s, v) => s + v.s, 0) / slice.length),
      observed: round4(slice.reduce((s, v) => s + v.y, 0) / slice.length),
    });
  }

  // Walk-forward odds stay weak for every variant: token prevalence shifts
  // with listing cohort, because newer protocols have had less time to record
  // a token. Printed on the dashboard as a caveat, not hidden.
  const wf: OddsReport['wf'] = ['2022-12-31', '2024-06-30'].map((cut) => {
    const train = candidates.filter((p) => p.listed_at !== null && p.listed_at <= cut);
    const test = candidates.filter((p) => p.listed_at !== null && p.listed_at > cut);
    const wfParams = fitOdds(train, snapshot.as_of, chosen.full ?? false, chosen.v2);
    const s = test.map((p) => oddsOf(p, snapshot.as_of, wfParams));
    const y = test.map((p) => (isPreToken(p) ? 0 : 1));
    return { cut, auc: round4(auc(s, y)), brier: round4(s.reduce((acc, v, i) => acc + (v - y[i]!) ** 2, 0) / s.length), n: test.length };
  });

  return {
    params,
    report: { selected: chosen.name, variants: scored, base_rate: round4(params.baseRate), parent_haircut: PARENT_HAIRCUT, universe: candidates.length, calibration, wf },
  };
}

// ---------------------------------------------------------------- farm plans

export const FARM_ASSUMPTIONS = {
  airdrop_share: 0.04,
  // Qualifying-wallet estimate: TVL / $25K. Most TVL is whale and LP capital, not
  // farmers; $25K of TVL per qualifying wallet is the stated planning ratio.
  avg_qualifying_deposit_usd: 25000,
  time_value_usd_per_hour: 15,
  capital_apr: 0.04,
  hold_days: 56,
  transactions: 12,
  hours: 2,
};

const L2_CHAINS = new Set([
  'Base', 'Arbitrum', 'Optimism', 'Polygon', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast',
  'Unichain', 'Ink', 'Soneium', 'World Chain', 'MegaETH', 'Plasma', 'Monad', 'Sonic', 'Berachain',
  'xDai', 'Metis', 'Mode', 'Taiko', 'Zora', 'Robinhood Chain', 'Arc', 'Flare', 'Pharos', 'X Layer',
]);

/** Gas cost per transaction by chain class, in dollars. A stated planning estimate. */
export function gasPerTx(chain: string): { usd: number; label: string } {
  if (chain === 'Ethereum') return { usd: 12, label: 'Ethereum mainnet gas' };
  if (chain === 'Solana') return { usd: 0.05, label: 'Solana fees' };
  if (chain === 'Bitcoin') return { usd: 4, label: 'Bitcoin network fees' };
  if (L2_CHAINS.has(chain)) return { usd: 0.6, label: 'L2 gas' };
  return { usd: 1.5, label: 'chain gas (planning estimate)' };
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

interface CategoryActions {
  core: string;
  second: string;
  weekly: string;
}

/** The two qualifying actions and the weekly cadence for a protocol's category. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): CategoryActions {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return {
      core: `Supply $${capital} of USDC to ${name} on ${chain} and leave the supply position open`,
      second: `Borrow a small amount (about 20% of the supply) against the position and repay half of it after a week, so the wallet shows both sides of the market`,
      weekly: 'top up the supply by a small amount or repay a slice of the borrow',
    };
  if (c.includes('dex') || c.includes('liquidity manager'))
    return {
      core: `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain}, split evenly between the pair's two assets`,
      second: `Swap at least $50 through ${name} in both directions so the wallet is also recorded as a trader, not only a liquidity provider`,
      weekly: 'rebalance or add a small amount to the pool and make one swap',
    };
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options'))
    return {
      core: `Deposit $${capital} of USDC as margin on ${name} and open one small, hedged position (for example a 1x long matched by spot elsewhere)`,
      second: `Close and reopen the position once at a different size so the wallet shows repeat trading activity, keeping total fees under $10`,
      weekly: 'open or adjust one small position and check the margin level',
    };
  if (c.includes('prediction'))
    return {
      core: `Fund the account with $${capital} and take a position in ${name}'s most liquid market`,
      second: `Take a second, smaller position in a different market category so the wallet is not a single-market account`,
      weekly: 'trade once in a live market and claim any settled winnings',
    };
  if (c.includes('rwa'))
    return {
      core: `Mint or buy $${capital} of ${name}'s yield asset on ${chain} and hold it in the farming wallet`,
      second: `Redeem a small slice (about 10%) and re-mint it, so the wallet shows the full mint-hold-redeem cycle`,
      weekly: 'check the yield accrual and add a small top-up if the asset is still mintable',
    };
  if (c.includes('stable'))
    return {
      core: `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and keep it in the wallet or its savings vault`,
      second: `Use the stable asset once inside the protocol (a swap, a vault deposit or a payment) so the wallet is an active holder, not a parked one`,
      weekly: 'move a small amount through the protocol and keep the balance above half the starting deposit',
    };
  if (c.includes('restak') || c.includes('collateral markets'))
    return {
      core: `Stake or restake $${capital} of the accepted asset through ${name} and keep the receipt token in the farming wallet`,
      second: `Delegate or allocate the stake to one operator or service inside ${name}, choosing the largest by stake so the position stays liquid`,
      weekly: 'check the operator status and claim or restake any rewards',
    };
  if (c.includes('insurance'))
    return {
      core: `Buy $${capital} of cover from ${name} on ${chain} for a position you actually hold, and keep the policy active`,
      second: `Add a second, shorter policy or extend the first one once, so the wallet shows repeat purchase activity`,
      weekly: 'check the policy expiry and renew before it lapses',
    };
  if (c.includes('payment'))
    return {
      core: `Route at least $${capital} of real payments through ${name} on ${chain} in several separate transfers`,
      second: `Make one payment to a second counterparty so the wallet's history is not a single loop back to itself`,
      weekly: 'make one genuine payment through the protocol',
    };
  if (c.includes('launchpad'))
    return {
      core: `Commit $${capital} to one live sale or pool on ${name} and keep the allocation claim in the farming wallet`,
      second: `Participate in a second sale at a smaller size so the wallet qualifies as a repeat participant`,
      weekly: 'check for new sales and claim any vested allocation promptly',
    };
  if (c.includes('chain'))
    return {
      core: `Bridge $${capital} onto ${chain} and hold it in the farming wallet, then make one native transfer`,
      second: `Use one native application on the chain (a swap or a deposit) so the wallet is active beyond the bridge deposit`,
      weekly: 'make one native transaction and keep a balance on the chain',
    };
  if (c.includes('basis'))
    return {
      core: `Deposit $${capital} into ${name}'s basis or delta-neutral vault on ${chain} and keep the vault shares`,
      second: `Withdraw about 10% and redeposit it after a few days so the wallet shows a full deposit-withdraw cycle`,
      weekly: 'check the funding accrual in the vault and top up a small amount',
    };
  // Yield, allocators, curators and everything else: vault deposit is the qualifying act.
  return {
    core: `Deposit $${capital} of USDC into ${name}'s main vault or pool on ${chain} and keep the position open`,
    second: `Move about 20% of the position into a second vault or strategy inside ${name} so the wallet shows breadth, not one parked deposit`,
    weekly: 'add a small top-up or rebalance between vaults',
  };
}

export interface FarmTier {
  name: string;
  capital_usd: number;
  allocation_usd: number;
  prorata_usd: number;
  gas_usd: number;
  time_usd: number;
  capital_cost_usd: number;
  expected_net_usd: number;
  net_per_hour_usd: number;
}

export interface FarmPlan {
  chain: string;
  gas_per_tx_usd: number;
  gas_label: string;
  wallets_est: number;
  pool_usd: number;
  tiers: FarmTier[];
  verdict: string;
  verdict_reason: string;
  steps: string[];
  sensitivity: { share: number; pool_usd: number; std_net_per_hour_usd: number }[];
  breakeven_pool_share: number;
  hurdle_idle_usd: number;
}

const TIERS: { name: string; capital: number; factor: number }[] = [
  { name: 'Starter', capital: 100, factor: 0.5 },
  { name: 'Standard', capital: 500, factor: 1 },
  { name: 'Whale', capital: 5000, factor: 2.5 },
];

function fmtUsdShort(n: number): string {
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

/**
 * A costed farm plan. Allocation uses a points-tier lens (median qualifying wallet
 * gets pool / wallets, scaled by tier factor); the pro-rata lens is shown beside it
 * as the conservative bound. Verdict is by the Standard tier's net per hour.
 */
export function farmPlan(p: SnapshotProtocol, implied: number, odds: number): FarmPlan {
  const chain = chainOf(p);
  const gas = gasPerTx(chain);
  const A = FARM_ASSUMPTIONS;
  const wallets = clamp(Math.round(p.tvl_usd / A.avg_qualifying_deposit_usd), 300, 60000);
  const pool = A.airdrop_share * implied;
  const tiers: FarmTier[] = TIERS.map((t) => {
    const allocation = (pool / wallets) * t.factor;
    const prorata = pool * (t.capital / (p.tvl_usd + t.capital));
    const gasUsd = gas.usd * A.transactions;
    const timeUsd = A.hours * A.time_value_usd_per_hour;
    const capitalCost = t.capital * A.capital_apr * (A.hold_days / 365);
    const net = odds * allocation - gasUsd - timeUsd - capitalCost;
    return {
      name: t.name,
      capital_usd: t.capital,
      allocation_usd: round4(allocation),
      prorata_usd: round4(prorata),
      gas_usd: round4(gasUsd),
      time_usd: round4(timeUsd),
      capital_cost_usd: round4(capitalCost),
      expected_net_usd: round4(net),
      net_per_hour_usd: round4(net / A.hours),
    };
  });
  const std = tiers[1]!;
  const verdict = std.net_per_hour_usd >= 25 ? 'Worth farming' : std.net_per_hour_usd >= 5 ? 'Marginal' : 'Skip — dust risk';
  const verdictReason =
    verdict === 'Worth farming'
      ? `Standard tier nets about ${fmtUsdShort(std.expected_net_usd)} expected (${fmtUsdShort(std.net_per_hour_usd)}/h) after gas, time and capital cost`
      : verdict === 'Marginal'
        ? `Standard tier nets about ${fmtUsdShort(std.expected_net_usd)} expected (${fmtUsdShort(std.net_per_hour_usd)}/h) — only with idle capital and cheap gas`
        : `Standard tier nets about ${fmtUsdShort(std.expected_net_usd)} expected (${fmtUsdShort(std.net_per_hour_usd)}/h) — the pool per wallet does not cover the effort`;
  const act = actionsFor(p, 500, chain);
  const steps = [
    `Set up a fresh wallet used only for farming ${p.name}; fund it with $500 plus a gas buffer on ${chain} and store the seed phrase offline. Cost: about ${fmtUsdShort(gas.usd * 2)} of gas to fund and approve. Time: 10 minutes.`,
    `${act.core}. Cost: $500 of capital and about ${fmtUsdShort(gas.usd)} of ${gas.label}. Time: 15 minutes.`,
    `${act.second}. Cost: about ${fmtUsdShort(gas.usd * 2)} of gas. Time: 10 minutes.`,
    `Repeat one qualifying action every week for 8 weeks: ${act.weekly}. Cost: about ${fmtUsdShort(gas.usd)} of gas a week, ${fmtUsdShort(gas.usd * 8)} in all. Time: 10 minutes a week.`,
    `Hold the position for at least ${A.hold_days} days and never withdraw below half the deposit before a snapshot; activity in two separate months counts more than one large day. Cost: the $500 stays in the position (about ${fmtUsdShort(std.capital_cost_usd)} of foregone yield). Time: ${A.hold_days} days.`,
    `Check eligibility only through ${p.name}'s own published links; never pay a fee or sign an approval to claim, and treat any direct-message claim link as a scam. Cost: about ${fmtUsdShort(gas.usd)} of gas to claim. Time: 10 minutes.`,
    `Log the wallet address, dates and transaction hashes, then unwind in reverse order (repay, withdraw, bridge out) once eligibility is recorded. Cost: about ${fmtUsdShort(gas.usd * 2)} of gas to exit. Time: 15 minutes.`,
  ].map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
  // Pool sensitivity and the idle-capital hurdle (display only; the verdict
  // formula is unchanged). The Standard tier's expected net is already after
  // the 4% APR capital cost, so a positive net is what farming beats leaving
  // the same capital idle by; the break-even share is the pool share at
  // which that net reaches zero.
  const stdCosts = std.gas_usd + std.time_usd + std.capital_cost_usd;
  const sensitivity = [0.02, 0.04, 0.08].map((share) => {
    const sharePool = share * implied;
    const net = odds * (sharePool / wallets) * 1 - stdCosts;
    return { share, pool_usd: round4(sharePool), std_net_per_hour_usd: round4(net / A.hours) };
  });
  const breakeven = odds > 0 && implied > 0 ? (stdCosts * wallets) / (odds * implied) : 1;
  return {
    chain,
    gas_per_tx_usd: gas.usd,
    gas_label: gas.label,
    wallets_est: wallets,
    pool_usd: round4(pool),
    tiers,
    verdict,
    verdict_reason: verdictReason,
    steps,
    sensitivity,
    breakeven_pool_share: round4(breakeven),
    hurdle_idle_usd: std.capital_cost_usd,
  };
}

// ---------------------------------------------------------------- board

/** Deterministic PRNG (mulberry32) so bootstrap refits are byte-stable. */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bootstrap rank ranges: 200 peer-bootstrap refits of the value model
 * (seeded, no Math.random); each board protocol's rank p10/median/p90 across
 * refits. Stable at the top, honestly wide below.
 */
function bootstrapRankRanges(
  peers: SnapshotProtocol[],
  rows: SnapshotProtocol[],
  asOf: string,
  variant: ValueVariant,
  rounds = 200,
  seed = 20261214,
): Map<string, { p10: number; median: number; p90: number }> {
  const rng = mulberry32(seed);
  const ranks = new Map<string, number[]>(rows.map((r) => [r.slug, []]));
  for (let b = 0; b < rounds; b++) {
    const sample: SnapshotProtocol[] = [];
    for (let i = 0; i < peers.length; i++) sample.push(peers[Math.floor(rng() * peers.length)]!);
    const params = fitValue(sample, asOf, variant);
    const ordered = [...rows]
      .map((p) => ({ slug: p.slug, implied: valueOf(p, asOf, params).implied }))
      .sort((x, y) => y.implied - x.implied || (x.slug < y.slug ? -1 : 1));
    ordered.forEach((p, i) => ranks.get(p.slug)!.push(i + 1));
  }
  const q = (v: number[], qq: number): number => {
    const s = [...v].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(qq * s.length)))]!;
  };
  const out = new Map<string, { p10: number; median: number; p90: number }>();
  for (const r of rows) {
    const v = ranks.get(r.slug)!;
    out.set(r.slug, { p10: q(v, 0.1), median: q(v, 0.5), p90: q(v, 0.9) });
  }
  return out;
}

export interface BoardRow {
  rank: number;
  rank_range: { p10: number; median: number; p90: number };
  slug: string;
  name: string;
  category: string | null;
  meta_group: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  tier: Tier;
  implied_value_usd: number;
  multiple: number;
  interval_low_usd: number;
  interval_high_usd: number;
  breakdown: { size_multiple: number; meta_multiple: number; cat_multiple: number; growth_multiple: number; age_multiple: number; tvl_age_multiple: number };
  launch_odds: number;
  expected_value_usd: number;
  peers: { meta_peers: number; meta_median_multiple: number; cat_peers: number; cat_median_multiple: number | null };
  farm: FarmPlan;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  totals: {
    protocols: number;
    watchlist: number;
    ranked: number;
    early: number;
    parent_linked: number;
    peers: number;
    token_no_mcap: number;
    excluded: number;
    board_tvl_usd: number;
    board_implied_usd: number;
    board_expected_usd: number;
  };
  reconciliation: { label: string; count: number; note: string }[];
  value_model: ValueModelReport;
  odds_model: OddsReport;
  farm_assumptions: typeof FARM_ASSUMPTIONS;
  categories: { category: string; peers: number; median_multiple: number | null; token_rate: number; ranked: number }[];
  size_buckets: { label: string; peers: number; median_multiple: number }[];
  rows: BoardRow[];
  live: LiveRow[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const watch = new Set(snapshot.watchlist);
  const { params, report: valueReport, variant: valueVariant } = buildValueModel(snapshot);
  const { params: oddsParams, report: oddsReport } = buildOddsModel(snapshot);
  const peers = snapshot.protocols.filter(isPeer);

  const peerContext = (p: SnapshotProtocol): BoardRow['peers'] => {
    const meta = peers.filter((q) => metaGroup(q.category) === metaGroup(p.category));
    const cat = peers.filter((q) => (q.category ?? 'Uncategorised') === (p.category ?? 'Uncategorised'));
    return {
      meta_peers: meta.length,
      meta_median_multiple: round4(median(meta.map((q) => q.mcap_usd! / q.tvl_usd))),
      cat_peers: cat.length,
      cat_median_multiple: cat.length > 0 ? round4(median(cat.map((q) => q.mcap_usd! / q.tvl_usd))) : null,
    };
  };

  const rankedProtocols = snapshot.protocols.filter((p) => isPreToken(p) && exclusionReason(p) === null);
  const scored = rankedProtocols.map((p) => {
    const tier = tierOf(p, snapshot, watch);
    const value = valueOf(p, snapshot.as_of, params);
    let odds = oddsOf(p, snapshot.as_of, oddsParams);
    if (tier === 'parent-linked') odds *= PARENT_HAIRCUT;
    odds = clamp(odds, 0.02, 0.95);
    return { p, tier, value, odds };
  });
  scored.sort((a, b) => b.value.implied - a.value.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const rankRanges = bootstrapRankRanges(peers, scored.map((s) => s.p), snapshot.as_of, valueVariant);

  const board: BoardRow[] = scored.map((s, i) => {
    const farm = farmPlan(s.p, s.value.implied, s.odds);
    return {
      rank: i + 1,
      rank_range: rankRanges.get(s.p.slug) ?? { p10: i + 1, median: i + 1, p90: i + 1 },
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      meta_group: metaGroup(s.p.category),
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: ageDays(snapshot.as_of, s.p.listed_at),
      tier: s.tier,
      implied_value_usd: s.value.implied,
      multiple: round4(s.value.implied / s.p.tvl_usd),
      interval_low_usd: Math.max(1, Math.round(s.value.implied * valueReport.interval.p10_multiple)),
      interval_high_usd: Math.round(s.value.implied * valueReport.interval.p90_multiple),
      breakdown: {
        size_multiple: s.value.size_multiple,
        meta_multiple: s.value.meta_multiple,
        cat_multiple: s.value.cat_multiple,
        growth_multiple: s.value.growth_multiple,
        age_multiple: s.value.age_multiple,
        tvl_age_multiple: s.value.tvl_age_multiple,
      },
      launch_odds: round4(s.odds),
      expected_value_usd: Math.round(s.value.implied * s.odds),
      peers: peerContext(s.p),
      farm,
      farm_steps: farm.steps,
    };
  });

  // Integrity reconciliation: every one of the snapshot's protocols accounted for once.
  const excludedCounts = new Map<string, { label: string; count: number }>();
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    const reason = exclusionReason(p);
    if (reason !== null) {
      const entry = excludedCounts.get(reason.code) ?? { label: reason.label, count: 0 };
      entry.count += 1;
      excludedCounts.set(reason.code, entry);
    }
  }
  const tokenNoMcap = snapshot.protocols.filter((p) => !isPreToken(p) && !isPeer(p)).length;
  const reconciliation: RadarData['reconciliation'] = [
    { label: 'Ranked on the board', count: board.length, note: 'Records no token and passes every launch-candidate rule' },
    { label: 'Token trades, market cap recorded (valuation peers)', count: peers.length, note: 'Calibrate the value model; set aside from the ranking' },
    { label: 'Token recorded, no market cap in snapshot', count: tokenNoMcap, note: 'Mostly versioned pools and sub-products of tokenized parents; set aside' },
    ...[...excludedCounts.values()].map((e) => ({ label: `Excluded — ${e.label}`, count: e.count, note: 'Records no token, but is not a launch of its own' })),
  ];

  const categories = [...new Set(snapshot.protocols.map((p) => p.category ?? 'Uncategorised'))].sort().map((category) => {
    const all = snapshot.protocols.filter((p) => (p.category ?? 'Uncategorised') === category);
    const catPeers = peers.filter((p) => (p.category ?? 'Uncategorised') === category);
    return {
      category,
      peers: catPeers.length,
      median_multiple: catPeers.length > 0 ? round4(median(catPeers.map((p) => p.mcap_usd! / p.tvl_usd))) : null,
      token_rate: round4(all.filter((p) => !isPreToken(p)).length / all.length),
      ranked: board.filter((r) => (r.category ?? 'Uncategorised') === category).length,
    };
  });

  const bucketDefs: { label: string; lo: number; hi: number }[] = [
    { label: '$5M–$50M TVL', lo: 5e6, hi: 5e7 },
    { label: '$50M–$200M TVL', lo: 5e7, hi: 2e8 },
    { label: '$200M–$1B TVL', lo: 2e8, hi: 1e9 },
    { label: '$1B+ TVL', lo: 1e9, hi: Infinity },
  ];
  const sizeBuckets = bucketDefs.map((b) => {
    const inBucket = peers.filter((p) => p.tvl_usd >= b.lo && p.tvl_usd < b.hi);
    return { label: b.label, peers: inBucket.length, median_multiple: round4(median(inBucket.map((p) => p.mcap_usd! / p.tvl_usd))) };
  });

  const live: LiveRow[] = [...peers]
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    totals: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      ranked: board.length,
      early: board.filter((r) => r.tier === 'early').length,
      parent_linked: board.filter((r) => r.tier === 'parent-linked').length,
      peers: peers.length,
      token_no_mcap: tokenNoMcap,
      excluded: [...excludedCounts.values()].reduce((s, e) => s + e.count, 0),
      board_tvl_usd: board.reduce((s, r) => s + r.tvl_usd, 0),
      board_implied_usd: board.reduce((s, r) => s + r.implied_value_usd, 0),
      board_expected_usd: board.reduce((s, r) => s + r.expected_value_usd, 0),
    },
    reconciliation,
    value_model: valueReport,
    odds_model: oddsReport,
    farm_assumptions: FARM_ASSUMPTIONS,
    categories,
    size_buckets: sizeBuckets,
    rows: board,
    live,
  };
  return { board, radar };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `the board holds ${board.length} rows, under the 100-row floor`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice on the board';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not in the snapshot`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++)
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd)
    return 'every row shares one implied value: not a ranking';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000)
      return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd))
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
