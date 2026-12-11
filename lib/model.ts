// The token radar's valuation model (radar-2): one frozen DefiLlama snapshot in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds
// pre-token protocols below the snapshot's floor_usd: the early rows the radar exists to find.
// A protocol is pre-token when its index entry records no token (no market cap, no CoinGecko id,
// no symbol); live-token protocols are kept apart in the Live token view and used as comparables.
//
// Valuation core:
//   1. Global log-log anchor: ln(mcap) = alpha + beta * (ln(tvl) - meanX), fitted by Huber IRLS
//      across non-CEX traded peers with strictly positive TVL and market cap.
//   2. Category-specific shrinkage: 2x2 Bayesian ridge IRLS shrinking per-category (dAlpha, dBeta)
//      toward the global fit when a category has few traded peers.
//   3. Bounded secondary factors (explicit null handling, composite clamped to [0.65, 1.45]):
//        - growthMult:   winsorised change_7d in [-35, 60] via exp(0.22 * tanh(g / 40)) -> [0.856, 1.22]
//        - maturityMult: concave log curve on age_days (unknown: 365, cap: 1095)        -> [0.80, 1.12]
//        - breadthMult:  concave log curve on distinct chains (cap: 16, empty: 1.0)     -> [0.94, 1.16]
//   4. Implied value:
//        baseMultiple      = pre-token ? min(peerMult, model.base_multiple) : peerMult
//        multiple          = baseMultiple * composite
//        implied_value_usd = max(1, round(tvl_usd * multiple))
//   5. Leak-free leave-one-out backtest across all eligible traded peers, attached to RadarData.backtest.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them and the sandbox may change them. */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.22,
  growth_floor: -35,
  growth_cap: 60,
  maturity_floor: 0.8,
  maturity_range: 0.32,
  maturity_days: 1095,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 160;

/** Minimum target rows for board.json when enough pre-token protocols exist in the snapshot. */
export const MIN_ROWS = 100;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** Leave-one-out backtest summary across the traded peers pool. */
export interface BacktestReport {
  n: number;
  peer_count: number;
  category_count: number;
  median_abs_log_error: number;
  baseline_median_abs_log_error: number;
  mean_abs_log_error: number;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    peer_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    composite_multiplier: number;
    age_days: number | null;
    null_fields: string[];
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  base_multiple: number;
  peer_multiple: number;
  growth_pct: number;
  breadth_multiplier: number;
  composite_multiplier: number;
  null_fields: string[];
  farm_steps: string[];
  in_watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, the model it runs, and LOO backtest metrics. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  backtest: BacktestReport;
  rows: RadarRow[];
  live: LiveRow[];
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const NEUTRAL = 1;

// Comparables regression and factor bounds (radar-2 core).
const SLOPE_MIN = 0.15;
const SLOPE_MAX = 1.1;
const HUBER_ITERATIONS = 12;
const HUBER_DELTA = 1.345;
const LAMBDA_ALPHA = 5;
const LAMBDA_BETA = 20;
const MAX_CATEGORY_SHIFT = 1.25;
const COMPOSITE_FLOOR = 0.65;
const COMPOSITE_CAP = 1.45;
const GROWTH_SCALE = 40;
const MATURITY_HALF_LIFE_DAYS = 90;
const BREADTH_FLOOR = 0.94;
const BREADTH_RANGE = 0.22;
const BREADTH_CAP_CHAINS = 16;

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Product markers for wrapped or staked derivatives of already-traded tokens. */
const WRAPPED_OR_STAKED = /\b(wrapped|staked|staking)\b/i;

/** Exchange prefixes excluded from pre-token launch candidates. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Categories representing bridges, CEXs, or LST/LRT wrappers rather than standalone pre-token launches. */
const EXCLUDED_CATEGORIES = new Set<string>([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

interface PeerPoint {
  x: number; // ln(TVL)
  y: number; // ln(mcap)
  category: string | null;
}

interface GlobalFit {
  alpha: number;
  beta: number;
  meanX: number;
  peerCount: number;
}

interface CategoryFit {
  dAlpha: number;
  dBeta: number;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));
const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Median of a numeric array (does not mutate input). */
function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Robust MAD standard-deviation estimator. */
function madSigma(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const med = median(values);
  const deviations = values.map((v) => Math.abs(v - med));
  return 1.4826 * median(deviations);
}

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is a clean pre-token candidate for the early radar. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.tvl_usd <= 0 || !Number.isFinite(p.tvl_usd)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_OR_STAKED.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** Eligible non-CEX token-bearing peer for comparables regression. */
function isPeer(p: SnapshotProtocol): boolean {
  return (
    p.category !== 'CEX' &&
    p.tvl_usd > 0 &&
    Number.isFinite(p.tvl_usd) &&
    p.mcap_usd !== null &&
    Number.isFinite(p.mcap_usd) &&
    p.mcap_usd > 0
  );
}

function toPeerPoints(protocols: readonly SnapshotProtocol[]): PeerPoint[] {
  const peers: PeerPoint[] = [];
  for (const p of protocols) {
    if (!isPeer(p)) continue;
    peers.push({
      x: Math.log(p.tvl_usd),
      y: Math.log(p.mcap_usd as number),
      category: p.category,
    });
  }
  return peers;
}

/** Huber IRLS log-log global fit on traded peers. */
function fitGlobal(peers: readonly PeerPoint[], fallbackMultiple: number = MODEL.base_multiple): GlobalFit {
  if (peers.length === 0) {
    const meanX = Math.log(50_000_000);
    return {
      alpha: meanX + Math.log(Math.max(fallbackMultiple, 1e-6)),
      beta: 1,
      meanX,
      peerCount: 0,
    };
  }
  const meanX = peers.reduce((sum, p) => sum + p.x, 0) / peers.length;
  let alpha = median(peers.map((p) => p.y));
  let beta = 0.5;
  if (peers.length === 1) {
    return { alpha, beta, meanX, peerCount: 1 };
  }

  for (let iter = 0; iter < HUBER_ITERATIONS; iter++) {
    const residuals = peers.map((p) => p.y - (alpha + beta * (p.x - meanX)));
    const sigma = madSigma(residuals);
    const cutoff = sigma > 0 ? HUBER_DELTA * sigma : Number.POSITIVE_INFINITY;
    let sw = 0;
    let swx = 0;
    let swy = 0;
    let swxx = 0;
    let swxy = 0;
    for (let i = 0; i < peers.length; i++) {
      const dx = peers[i]!.x - meanX;
      const absR = Math.abs(residuals[i]!);
      const w = absR <= cutoff ? 1 : cutoff / absR;
      sw += w;
      swx += w * dx;
      swy += w * peers[i]!.y;
      swxx += w * dx * dx;
      swxy += w * dx * peers[i]!.y;
    }
    const denom = sw * swxx - swx * swx;
    if (Math.abs(denom) < 1e-12 || sw === 0) break;
    const nextBeta = clamp((sw * swxy - swx * swy) / denom, SLOPE_MIN, SLOPE_MAX);
    const nextAlpha = (swy - nextBeta * swx) / sw;
    const converged = Math.abs(nextAlpha - alpha) < 1e-10 && Math.abs(nextBeta - beta) < 1e-10;
    alpha = nextAlpha;
    beta = nextBeta;
    if (converged) break;
  }

  return { alpha, beta, meanX, peerCount: peers.length };
}

/** Bayesian-shrunk per-category deviations (dAlpha, dBeta) via Huber-weighted 2x2 ridge IRLS. */
function fitCategories(peers: readonly PeerPoint[], global: GlobalFit): Map<string, CategoryFit> {
  const byCategory = new Map<string, PeerPoint[]>();
  for (const peer of peers) {
    if (peer.category === null) continue;
    const bucket = byCategory.get(peer.category);
    if (bucket !== undefined) bucket.push(peer);
    else byCategory.set(peer.category, [peer]);
  }

  const fits = new Map<string, CategoryFit>();
  for (const [category, members] of byCategory) {
    const allResiduals = members.map((m) => m.y - (global.alpha + global.beta * (m.x - global.meanX)));
    const sigma = madSigma(allResiduals);
    const cutoff = sigma > 0 ? HUBER_DELTA * sigma : Number.POSITIVE_INFINITY;

    for (let iter = 0; iter < HUBER_ITERATIONS; iter++) {
      let sw = 0;
      let swx = 0;
      let swr = 0;
      let swxx = 0;
      let swxr = 0;
      const currentFit = fits.get(category);
      for (const member of members) {
        const dx = member.x - global.meanX;
        const fittedGlobal = global.alpha + global.beta * dx;
        const residual = member.y - fittedGlobal;
        const currentPred =
          currentFit !== undefined
            ? fittedGlobal + currentFit.dAlpha + currentFit.dBeta * dx
            : fittedGlobal;
        const absErr = Math.abs(member.y - currentPred);
        const w = absErr <= cutoff ? 1 : cutoff / absErr;
        sw += w;
        swx += w * dx;
        swr += w * residual;
        swxx += w * dx * dx;
        swxr += w * dx * residual;
      }
      const a11 = sw + LAMBDA_ALPHA;
      const a12 = swx;
      const a22 = swxx + LAMBDA_BETA;
      const det = a11 * a22 - a12 * a12;
      if (Math.abs(det) < 1e-12) break;
      const dAlpha = clamp((a22 * swr - a12 * swxr) / det, -MAX_CATEGORY_SHIFT, MAX_CATEGORY_SHIFT);
      const rawDBeta = (a11 * swxr - a12 * swr) / det;
      const dBeta = clamp(global.beta + rawDBeta, SLOPE_MIN, SLOPE_MAX) - global.beta;
      fits.set(category, { dAlpha, dBeta });
      if (
        currentFit !== undefined &&
        Math.abs(currentFit.dAlpha - dAlpha) < 1e-10 &&
        Math.abs(currentFit.dBeta - dBeta) < 1e-10
      ) {
        break;
      }
    }
  }
  return fits;
}

function predictedLogMcap(
  x: number,
  category: string | null,
  global: GlobalFit,
  catFit: Map<string, CategoryFit>,
): number {
  const dx = x - global.meanX;
  const fit = category !== null ? catFit.get(category) : undefined;
  const dAlpha = fit !== undefined ? fit.dAlpha : 0;
  const dBeta = fit !== undefined ? fit.dBeta : 0;
  return global.alpha + global.beta * dx + dAlpha + dBeta * dx;
}

/** Bounded 7-day TVL momentum factor in [0.856, 1.22]; null imputes to neutral (1.0). */
function growthFactor(change7d: number | null, model: ModelConstants): { growthPct: number; growthMult: number } {
  if (change7d === null || !Number.isFinite(change7d)) {
    return { growthPct: 0, growthMult: NEUTRAL };
  }
  const winsorised = clamp(change7d, model.growth_floor, model.growth_cap);
  const growthMult = clamp(Math.exp(model.growth_weight * Math.tanh(winsorised / GROWTH_SCALE)), 0.856, 1.22);
  return { growthPct: winsorised, growthMult };
}

/** Concave log maturity factor in [0.80, 1.12]; unknown age imputes to unknown_age_days (365). */
function maturityFactor(age: number | null, model: ModelConstants): number {
  const effectiveAge = clamp(age ?? model.unknown_age_days, 0, model.maturity_days);
  const raw =
    model.maturity_floor +
    (model.maturity_range * Math.log(1 + effectiveAge / MATURITY_HALF_LIFE_DAYS)) /
      Math.log(1 + model.maturity_days / MATURITY_HALF_LIFE_DAYS);
  return clamp(raw, model.maturity_floor, model.maturity_floor + model.maturity_range);
}

/** Concave log chain-breadth factor in [0.94, 1.16]; empty chain array imputes to neutral (1.0). */
function breadthFactor(chains: readonly string[]): number {
  if (chains.length === 0) return NEUTRAL;
  const distinct = new Set(chains).size;
  if (distinct === 0) return NEUTRAL;
  const capped = clamp(distinct, 1, BREADTH_CAP_CHAINS);
  const raw = BREADTH_FLOOR + (BREADTH_RANGE * Math.log(capped)) / Math.log(BREADTH_CAP_CHAINS);
  return clamp(raw, BREADTH_FLOOR, BREADTH_FLOOR + BREADTH_RANGE);
}

/**
 * The factors and implied value one protocol gets under `model` and the fitted comparables model.
 * Pre-token rows use min(peerMult, model.base_multiple) as the base multiple.
 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  global?: GlobalFit,
  catFit?: Map<string, CategoryFit>,
): {
  implied: number;
  baseMultiple: number;
  peerMult: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  compositeMult: number;
  age: number | null;
  nullFields: string[];
} {
  const age = ageDays(asOf, protocol.listed_at);
  const { growthPct, growthMult } = growthFactor(protocol.change_7d, model);
  const maturityMult = maturityFactor(age, model);
  const breadthMult = breadthFactor(protocol.chains);
  const compositeMult = clamp(growthMult * maturityMult * breadthMult, COMPOSITE_FLOOR, COMPOSITE_CAP);

  const safeTvl = Math.max(Number.isFinite(protocol.tvl_usd) ? protocol.tvl_usd : 1, 1);
  let peerMult = model.base_multiple;
  if (global !== undefined && catFit !== undefined && global.peerCount > 0) {
    const x = Math.log(safeTvl);
    const logMult = clamp(predictedLogMcap(x, protocol.category, global, catFit) - x, -12, 6);
    peerMult = Math.exp(logMult);
  }
  const baseMultiple = isPreToken(protocol) ? Math.min(peerMult, model.base_multiple) : peerMult;
  const multiple = baseMultiple * compositeMult;
  const rawImplied = safeTvl * multiple;
  const implied = Number.isFinite(rawImplied)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.round(rawImplied)))
    : 1;

  const nullFields: string[] = [];
  if (protocol.category === null) nullFields.push('category');
  if (protocol.change_7d === null) nullFields.push('change_7d');
  if (age === null) nullFields.push('listed_at');
  if (protocol.chains.length === 0) nullFields.push('chains');

  return {
    implied,
    baseMultiple,
    peerMult,
    growthPct,
    growthMult,
    maturityMult,
    breadthMult,
    compositeMult,
    age,
    nullFields,
  };
}

/**
 * Leak-free leave-one-out backtest across all eligible traded peers: both the global Huber IRLS
 * fit and the per-category ridge fits are refit on the remaining N - 1 peers for each held-out peer.
 */
export function runBacktest(snapshot: Snapshot, model: ModelConstants = MODEL): BacktestReport {
  const peers = toPeerPoints(snapshot.protocols);
  const n = peers.length;
  const fullGlobal = fitGlobal(peers, model.base_multiple);
  const fullCatFit = fitCategories(peers, fullGlobal);
  const categoryCount = fullCatFit.size;

  if (n < 3) {
    return {
      n,
      peer_count: n,
      category_count: categoryCount,
      median_abs_log_error: 0,
      baseline_median_abs_log_error: 0,
      mean_abs_log_error: 0,
    };
  }

  const baselineLog = Math.log(Math.max(model.base_multiple, 1e-6));
  const errors: number[] = [];
  const baselineErrors: number[] = [];
  for (let i = 0; i < n; i++) {
    const heldOut = peers[i]!;
    const train = peers.filter((_, j) => j !== i);
    const global = fitGlobal(train, model.base_multiple);
    const catFit = fitCategories(train, global);
    const predicted = predictedLogMcap(heldOut.x, heldOut.category, global, catFit);
    errors.push(Math.abs(heldOut.y - predicted));
    baselineErrors.push(Math.abs(heldOut.y - (baselineLog + heldOut.x)));
  }
  const meanAbsLogError = errors.reduce((sum, e) => sum + e, 0) / errors.length;
  return {
    n,
    peer_count: n,
    category_count: categoryCount,
    median_abs_log_error: round4(median(errors)),
    baseline_median_abs_log_error: round4(median(baselineErrors)),
    mean_abs_log_error: round4(meanAbsLogError),
  };
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: readonly SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
  preFitted?: { global: GlobalFit; catFit: Map<string, CategoryFit> },
): BoardRow[] {
  const peers = preFitted === undefined ? toPeerPoints(snapshot.protocols) : [];
  const global = preFitted !== undefined ? preFitted.global : fitGlobal(peers, model.base_multiple);
  const catFit = preFitted !== undefined ? preFitted.catFit : fitCategories(peers, global);

  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();

  // The watchlist is the floor: every slug in snapshot.watchlist is always included.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  // The early radar: clean pre-token protocols below snapshot.floor_usd, by TVL, up to EARLY_ROWS.
  const earlyBelow = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug))
    .slice(0, EARLY_ROWS);
  for (const p of earlyBelow) chosen.set(p.slug, p);

  // Fallback top-up if a smaller snapshot leaves fewer than MIN_ROWS after below-floor selection.
  if (chosen.size < MIN_ROWS) {
    const cleanAbove = snapshot.protocols
      .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd >= snapshot.floor_usd)
      .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug));
    for (const p of cleanAbove) {
      if (chosen.size >= MIN_ROWS) break;
      chosen.set(p.slug, p);
    }
  }
  if (chosen.size < MIN_ROWS) {
    const relaxed = snapshot.protocols
      .filter((p) => !chosen.has(p.slug) && isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name))
      .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug));
    for (const p of relaxed) {
      if (chosen.size >= MIN_ROWS) break;
      chosen.set(p.slug, p);
    }
  }

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model, global, catFit);
    return { p, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || bySlugAsc(a.p.slug, b.p.slug));

  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      base_multiple: round4(s.v.baseMultiple),
      peer_multiple: round4(s.v.peerMult),
      growth_pct: round4(s.v.growthPct),
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      breadth_multiplier: round4(s.v.breadthMult),
      composite_multiplier: round4(s.v.compositeMult),
      age_days: s.v.age,
      null_fields: s.v.nullFields,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The second distinct chain if a protocol is multi-chain, else null. */
function secondaryChainOf(p: SnapshotProtocol): string | null {
  const seen = new Set<string>();
  for (const c of p.chains) {
    if (!seen.has(c)) {
      seen.add(c);
      if (seen.size === 2) return c;
    }
  }
  return null;
}

/** Chain-aware gas tier estimate. */
function gasTier(chain: string): { label: string; init: string; setup: string; weekly: string } {
  const lower = chain.toLowerCase();
  if (lower.includes('ethereum')) {
    return {
      label: 'Ethereum mainnet gas',
      init: '$3-$6 of ETH gas',
      setup: '$6-$12 of ETH gas',
      weekly: '$2-$4 of ETH gas a week',
    };
  }
  if (
    lower.includes('solana') ||
    lower.includes('base') ||
    lower.includes('arbitrum') ||
    lower.includes('optimism') ||
    lower.includes('polygon') ||
    lower.includes('sui') ||
    lower.includes('stellar') ||
    lower.includes('algorand') ||
    lower.includes('avalanche') ||
    lower.includes('binance') ||
    lower.includes('monad') ||
    lower.includes('hyperliquid') ||
    lower.includes('ink') ||
    lower.includes('plasma')
  ) {
    return {
      label: `${chain} low-fee gas`,
      init: 'under $0.50 of gas',
      setup: 'under $1 of gas',
      weekly: 'under $0.50 of gas a week',
    };
  }
  return {
    label: `${chain} network gas`,
    init: 'under $2 of gas',
    setup: '$2-$4 of gas',
    weekly: 'about $1 of gas a week',
  };
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Category-specific peer benchmark note for verifying organic TVL before committing capital. */
function categoryBenchmark(category: string | null): string {
  switch (category) {
    case 'Risk Curators':
      return 'Curator TVL can rotate quickly across partner vaults; check vault caps and whether points accrue to depositors.';
    case 'Onchain Capital Allocator':
      return 'Allocator vaults route across underlying pools; confirm receipt shares remain eligible for protocol points.';
    case 'RWA':
      return 'Verify issuer disclosures, KYC gates, and redemption liquidity before holding RWA yield tokens.';
    case 'Basis Trading':
      return 'Check funding-rate history and synthetic dollar redemption queues, since basis yields fluctuate with perp demand.';
    case 'Collateral Markets':
      return 'Confirm which restaking collateral vaults earn active points and review slashing or unbonding rules.';
    case 'Stablecoin Wrapper':
      return 'Verify reserve backing and peg liquidity before parking stablecoin capital in wrapper pools.';
    case 'CeDeFi':
      return 'Review custody disclosures and withdrawal windows before depositing into CeDeFi yield strategies.';
    case 'Governance Incentives':
      return 'Check epoch lock durations and vote-incentive schedules so capital is not trapped past TGE.';
    default:
      return 'Verify organic TVL versus short-lived mercenary incentives on the protocol analytics page.';
  }
}

/** The category's core farming action, in concrete words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('curator')) return `Deposit $${capital} of USDC or ETH into ${name}'s deepest curated vault on ${chain} and hold the vault shares.`;
  if (c.includes('allocator')) return `Deposit $${capital} into ${name}'s flagship allocator vault on ${chain} and keep the receipt shares open.`;
  if (c.includes('rwa')) return `Mint or buy $${capital} of ${name}'s yield-bearing RWA asset on ${chain} and hold it in your farming wallet.`;
  if (c.includes('basis')) return `Mint or stake $${capital} into ${name}'s delta-neutral yield asset on ${chain} and hold across funding epochs.`;
  if (c.includes('collateral')) return `Deposit $${capital} of an accepted LST or stablecoin into a ${name} collateral vault on ${chain}.`;
  if (c.includes('lend') || c.includes('cdp')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep a low-risk position open.`;
  if (c.includes('dex') || c.includes('liquidity manager')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and execute two organic swaps.`;
  if (c.includes('yield') || c.includes('leveraged farm') || c.includes('farm')) return `Deposit $${capital} into ${name}'s core yield strategy on ${chain} and keep the position compounding.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option')) return `Deposit $${capital} of USDC margin on ${name} (${chain}) and open one small delta-hedged trade.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of ${chain}'s native staking asset through ${name} and keep the staking receipt.`;
  if (c.includes('stable')) return `Mint or wrap $${capital} of ${name}'s stable asset on ${chain} and hold or supply it in its native pool.`;
  if (c.includes('cedefi')) return `Deposit $${capital} into ${name}'s CeDeFi yield vault on ${chain} and hold the receipt token.`;
  if (c.includes('governance')) return `Deposit $${capital} into ${name}'s incentive vault on ${chain} to build epoch voting weight.`;
  if (c.includes('payment')) return `Fund $${capital} in ${name} on ${chain} and run recurring transfers across separate weeks.`;
  if (c.includes('chain')) return `Bridge $${capital} onto ${name} (${chain}), keep a native balance, and use two ecosystem apps.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} (${chain}) and place small positions across three distinct markets.`;
  if (c.includes('insurance')) return `Provide $${capital} to an underwriting pool or buy small cover on ${name} (${chain}) and hold to maturity.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in a destination app.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six category- and chain-aware steps, each an action with a cost and a time.
 * Derived solely from protocol metadata (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const secondary = secondaryChainOf(p);
  const gas = gasTier(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.max(4, Math.ceil(hold / 7));
  const action = actionFor(p, capital, chain);
  const benchmark = categoryBenchmark(p.category);
  const tvlStr = `$${Math.round(p.tvl_usd).toLocaleString('en-US')}`;

  const cadenceStep: FarmStep =
    secondary !== null
      ? {
          text: `Make one qualifying action weekly on ${chain} (top-up, rebalance, or swap) and mirror a $${Math.round(capital * 0.25)} touchpoint on ${secondary} for multi-chain coverage.`,
          cost: `${gas.weekly} plus $${Math.round(capital * 0.25)} secondary float`,
          time: `10 minutes a week (~${weeks * 10} minutes total)`,
        }
      : {
          text: `Make one qualifying on-chain action each week on ${chain} (deposit, borrow, swap, or vote) to build an active multi-week streak.`,
          cost: gas.weekly,
          time: `10 minutes a week (~${weeks * 10} minutes total)`,
        };

  return [
    {
      text: `Set up a fresh farming wallet funded on ${chain} (${gas.label}) holding only your planned allocation, with the seed phrase stored offline.`,
      cost: gas.init,
      time: '10 minutes one-time',
    },
    {
      text: action,
      cost: `$${capital} of capital and ${gas.setup}`,
      time: '15 minutes to set up',
    },
    cadenceStep,
    {
      text: `Hold the position for at least ${hold} days across snapshots while verifying ${p.name}'s ${tvlStr} TVL stays healthy. ${benchmark}`,
      cost: `the $${capital} stays deployed during the hold`,
      time: `${hold} days passive hold`,
    },
    {
      text: `Before withdrawing, check ${p.name}'s official points or rewards page for snapshot and eligibility notices, and claim only from verified links.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes before exit',
    },
    {
      text: `Record the wallet address, deposit tx hashes, chains, and hold dates in a farm log so you can track airdrop eligibility or unwind cleanly.`,
      cost: 'nothing beyond the tracking log',
      time: '5 minutes setup plus 2 minutes a week',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow, inWatchlist = false): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    base_multiple: row.model.base_multiple,
    peer_multiple: row.model.peer_multiple,
    growth_pct: row.model.growth_pct,
    breadth_multiplier: row.model.breadth_multiplier,
    composite_multiplier: row.model.composite_multiplier,
    null_fields: row.model.null_fields,
    farm_steps: row.farm_steps,
    in_watchlist: inWatchlist,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const peers = toPeerPoints(snapshot.protocols);
  const global = fitGlobal(peers, model.base_multiple);
  const catFit = fitCategories(peers, global);
  const board = buildBoard(snapshot, model, { global, catFit });
  const live = liveRows(snapshot);
  const watchlistSet = new Set<string>(snapshot.watchlist);
  const early = board.filter((r) => !watchlistSet.has(r.slug)).length;
  const backtest = runBacktest(snapshot, model);
  backtest.peer_count = peers.length;
  backtest.category_count = catFit.size;

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    backtest,
    rows: board.map((r) => radarRow(r, watchlistSet.has(r.slug))),
    live,
  };
  return { board, radar };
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
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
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
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}