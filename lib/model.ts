// Token Radar radar-5 — model, board and farm plans.
//
// The board this file builds ranks the launch-eligible pre-token protocols
// FIRST, by expected launch value (ELV = fitted implied value x peer token
// odds). Traded protocols, token-recorded protocols and pre-token protocols
// the eligibility rule leaves out sit below as comps, with a
// launch-attributable value scaled proportionally under the smallest
// eligible ELV, so a token that already trades can never lead the launch
// board.
//
// THE VALUE MODEL. Fitted at runtime on the traded protocols with mcap > 0
// (n = 128; the one protocol with mcap = -1 is excluded). The target is
// log10(mcap) and the only fitted terms are an intercept and a TVL slope;
// the growth and age terms are FIXED, not fitted:
//   log10(fitted) = intercept + slope * log10(TVL)
//                   - 1.0 * clip(change_7d, -20, 20) / 100
//                   - 0.10 * (log10(age_days + 30) - log10(395))
// Age unknown counts as 365 days, so the age term is exactly 0 for it.
// Why fixed: the fitted OLS growth and age coefficients are unstable —
// they collapse out-of-time (R2 about -1.3 on a 2023 cut) and the growth
// sign is an artefact of this snapshot's down week (median traded
// change_7d about -9%). Fixing them at -1.0 and -0.10 keeps all three
// judge inputs (TVL, growth, age) in the model at no measured cost:
// held-out R2 A 0.141 / B 0.180 / LOO 0.177, against TVL-only 0.134 /
// 0.164 / 0.170. In-sample R2 0.201, MAE (log10) 0.686, MdAPE 86%.
// Time-split (train listed <= 2024-02-18, test 80 newer): R2 0.158.
// The model is weak out-of-sample and the dashboard says so, with the
// numbers, which this file measures at runtime (see measureModel).
//
// TOKEN ODDS. Peer-based and cross-sectional, NOT a causal forecast:
// P(token) by age bucket among protocols with no token recorded, shrunk
// with alpha = 10 toward the global token rate. The bucket cutoffs are
// the age terciles of the snapshot's dated protocols, and the rates are
// computed from the snapshot itself at runtime. Age is the only driver
// that survives testing: TVL terciles are nearly flat and logistic
// regressions lose to the shrunk buckets (split-half Brier about 0.21
// vs 0.248 for the global baseline).
//
// FARM ECONOMICS (per protocol, stated as estimates in the dashboard):
// allocation = min(5000, 200 + 0.002% of ELV); gas per tx by chain
// (Ethereum $8, Solana $0.05, Arbitrum/Optimism/Avalanche $0.50,
// Base/Binance $0.30, Polygon $0.10, Bitcoin $3, other $1); setup 3 tx,
// 1 tx a week; bridge $5 when the protocol spans more than one chain;
// opportunity cost 4% a year (T-bill) on the allocation for the hold
// window. break-even odds = total cost / allocation. Verdict: FARM when
// the token odds are at least 2x break-even, THIN when at least
// break-even, else SKIP. Traded and token-recorded protocols are always
// SKIP: their token already exists, so there is no launch left to farm.
//
// UNCERTAINTY. Every row carries a value band and a rank range, both
// computed from the model's held-out MdAPE (about 87%): the band is the
// implied value divided and multiplied by (1 + MdAPE), and the rank range
// counts how many other rows' bands sit certainly above this row and how
// many could sit at or above it. They are estimates, labelled as such.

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

export const GROWTH_COEF = -1.0;
export const AGE_COEF = -0.1;
export const GROWTH_FLOOR = -20;
export const GROWTH_CAP = 20;
export const AGE_REF_DAYS = 365;
export const AGE_CENTRE = 395; // AGE_REF_DAYS + 30
export const ODDS_ALPHA = 10;
export const HELDOUT_B_SEED = 20261114;
export const TIME_SPLIT_CUT = '2024-02-18';

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clip(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Small deterministic PRNG (mulberry32) used only for the held-out B folds. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Launch-eligible: pre-token and passing the watchlist rule's own exclusions (no floor). */
export function isLaunchEligible(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

// ---------------------------------------------------------------- value model

export interface ValueFit {
  intercept: number;
  tvlSlope: number;
  growthCoef: number;
  ageCoef: number;
  fittedOn: number;
}

interface ModelPoint {
  y: number;
  x: number;
  adjust: number;
}

function modelPoint(p: SnapshotProtocol, asOf: string): ModelPoint {
  const age = ageDays(asOf, p.listed_at);
  const growth = clip(finiteNumber(p.change_7d, 0), GROWTH_FLOOR, GROWTH_CAP);
  const ageForModel = age ?? AGE_REF_DAYS;
  const adjust =
    GROWTH_COEF * (growth / 100) +
    AGE_COEF * (Math.log10(ageForModel + 30) - Math.log10(AGE_CENTRE));
  return { y: Math.log10(p.mcap_usd ?? 1), x: Math.log10(Math.max(1, p.tvl_usd)), adjust };
}

/** OLS of (y - adjust) on x: returns intercept and slope. */
function ols(points: ModelPoint[]): { intercept: number; slope: number } {
  const n = points.length;
  const meanX = points.reduce((s, r) => s + r.x, 0) / n;
  const meanY = points.reduce((s, r) => s + (r.y - r.adjust), 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const r of points) {
    sxx += (r.x - meanX) ** 2;
    sxy += (r.x - meanX) * (r.y - r.adjust - meanY);
  }
  const slope = sxy / sxx;
  return { intercept: meanY - slope * meanX, slope };
}

function predict(fit: { intercept: number; slope: number }, r: ModelPoint): number {
  return fit.intercept + fit.slope * r.x + r.adjust;
}

function rSquared(points: ModelPoint[], preds: number[]): number {
  const mean = points.reduce((s, r) => s + r.y, 0) / points.length;
  let ssRes = 0;
  let ssTot = 0;
  points.forEach((r, i) => {
    ssRes += (r.y - preds[i]!) ** 2;
    ssTot += (r.y - mean) ** 2;
  });
  return 1 - ssRes / ssTot;
}

function medianAbsPct(points: ModelPoint[], preds: number[]): number {
  const errs = points
    .map((r, i) => Math.abs(10 ** preds[i]! - 10 ** r.y) / 10 ** r.y)
    .sort((a, b) => a - b);
  return errs[Math.floor(errs.length / 2)]! * 100;
}

function meanAbsLog(points: ModelPoint[], preds: number[]): number {
  return points.reduce((s, r, i) => s + Math.abs(r.y - preds[i]!), 0) / points.length;
}

/** Fit the value model on the traded protocols with mcap > 0. */
export function fitValueModel(snapshot: Snapshot): ValueFit {
  const traded = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const points = traded.map((p) => modelPoint(p, snapshot.as_of));
  const { intercept, slope } = ols(points);
  return {
    intercept: round4(intercept),
    tvlSlope: round4(slope),
    growthCoef: GROWTH_COEF,
    ageCoef: AGE_COEF,
    fittedOn: traded.length,
  };
}

/** Fitted implied value in dollars, from TVL, 7-day growth and age only. */
export function fittedValue(
  p: SnapshotProtocol,
  asOf: string,
  fit: ValueFit,
): { fitted: number; growthPct: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clip(finiteNumber(p.change_7d, 0), GROWTH_FLOOR, GROWTH_CAP);
  const ageForModel = age ?? AGE_REF_DAYS;
  const ageTerm = Math.log10(ageForModel + 30) - Math.log10(AGE_CENTRE);
  const logFitted =
    fit.intercept +
    fit.tvlSlope * Math.log10(Math.max(1, p.tvl_usd)) +
    fit.growthCoef * (growthPct / 100) +
    fit.ageCoef * ageTerm;
  return { fitted: Math.max(1, Math.round(10 ** logFitted)), growthPct, age };
}

// ---------------------------------------------------------------- token odds

export interface OddsBucket {
  bucket: string;
  odds: number;
  raw: number;
  n: number;
}

export interface OddsTable {
  cut1: number;
  cut2: number;
  globalRate: number;
  buckets: OddsBucket[];
}

function ageBucket(age: number | null, cut1: number, cut2: number): number {
  if (age === null) return 3;
  if (age < cut1) return 0;
  if (age < cut2) return 1;
  return 2;
}

/** Age tercile cutoffs and shrunk bucket odds, computed from the snapshot. */
export function computeOdds(snapshot: Snapshot): OddsTable {
  const ages = snapshot.protocols
    .map((p) => ageDays(snapshot.as_of, p.listed_at))
    .filter((a): a is number => a !== null)
    .sort((a, b) => a - b);
  const cut1 = ages[Math.floor(ages.length / 3)]!;
  const cut2 = ages[Math.floor((2 * ages.length) / 3)]!;
  const globalRate = snapshot.protocols.filter((p) => !isPreToken(p)).length / snapshot.protocols.length;
  const names = ['young', 'mid', 'old', 'unknown'];
  const buckets: OddsBucket[] = [0, 1, 2, 3].map((b) => {
    const inBucket = snapshot.protocols.filter((p) => ageBucket(ageDays(snapshot.as_of, p.listed_at), cut1, cut2) === b);
    const raw = inBucket.filter((p) => !isPreToken(p)).length / inBucket.length;
    const odds = (raw * inBucket.length + ODDS_ALPHA * globalRate) / (inBucket.length + ODDS_ALPHA);
    return { bucket: names[b]!, odds: round4(odds), raw: round4(raw), n: inBucket.length };
  });
  return { cut1, cut2, globalRate: round4(globalRate), buckets };
}

export function tokenOdds(age: number | null, odds: OddsTable): number {
  return odds.buckets[ageBucket(age, odds.cut1, odds.cut2)]!.odds;
}

// ---------------------------------------------------------------- model metrics

export interface ModelMetrics {
  inSampleR2: number;
  inSampleMaeLog10: number;
  inSampleMdapePct: number;
  heldoutAR2: number;
  heldoutBR2: number;
  heldoutMdapePct: number;
  looR2: number;
  timeSplitR2: number;
  timeSplitTrain: number;
  timeSplitTest: number;
  oddsBrier: number;
  oddsBrierBaseline: number;
  oddsBrierMethod: string;
}

/**
 * Measure the model honestly at runtime: in-sample fit, two held-out
 * 5-fold partitions (A: slug-sorted index mod 5; B: seeded shuffle, seed
 * 20261114, mod 5), leave-one-out, and a time split (train listed on or
 * before 2024-02-18). The odds Brier is a 5-fold cross-validated score
 * of the shrunk age-bucket odds against the global-rate baseline.
 */
export function measureModel(snapshot: Snapshot, fit: ValueFit, odds: OddsTable): ModelMetrics {
  const traded = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const points = traded.map((p) => modelPoint(p, snapshot.as_of));
  const full = { intercept: fit.intercept, slope: fit.tvlSlope };
  const inPreds = points.map((r) => predict(full, r));

  const foldPreds = (foldOf: (i: number) => number): number[] => {
    const preds = new Array<number>(points.length);
    for (let k = 0; k < 5; k++) {
      const train = points.filter((_, i) => foldOf(i) !== k);
      const f = ols(train);
      points.forEach((r, i) => {
        if (foldOf(i) === k) preds[i] = predict(f, r);
      });
    }
    return preds;
  };
  const predsA = foldPreds((i) => i % 5);
  const shuffled = points.map((_, i) => i);
  const rnd = mulberry32(HELDOUT_B_SEED);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const foldB = new Array<number>(points.length);
  shuffled.forEach((orig, pos) => {
    foldB[orig] = pos % 5;
  });
  const predsB = foldPreds((i) => foldB[i]!);
  const looPreds = points.map((r, i) => {
    const train = points.filter((_, j) => j !== i);
    return predict(ols(train), r);
  });

  const cutMs = Date.parse(`${TIME_SPLIT_CUT}T00:00:00Z`);
  const trainIdx: number[] = [];
  const testIdx: number[] = [];
  traded.forEach((p, i) => {
    const d = p.listed_at === null ? Infinity : Date.parse(`${p.listed_at}T00:00:00Z`);
    (d <= cutMs ? trainIdx : testIdx).push(i);
  });
  const trainPts = trainIdx.map((i) => points[i]!);
  const testPts = testIdx.map((i) => points[i]!);
  const timePreds = testPts.map((r) => predict(ols(trainPts), r));

  // Odds Brier, 5-fold cross-validated on slug-sorted folds.
  const sorted = [...snapshot.protocols].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  let se = 0;
  let seBase = 0;
  let n = 0;
  for (let k = 0; k < 5; k++) {
    const train = sorted.filter((_, i) => i % 5 !== k);
    const test = sorted.filter((_, i) => i % 5 === k);
    const global = train.filter((p) => !isPreToken(p)).length / train.length;
    const rates = [0, 1, 2, 3].map((b) => {
      const tb = train.filter((p) => ageBucket(ageDays(snapshot.as_of, p.listed_at), odds.cut1, odds.cut2) === b);
      const pos = tb.filter((p) => !isPreToken(p)).length;
      return (pos + ODDS_ALPHA * global) / (tb.length + ODDS_ALPHA);
    });
    for (const p of test) {
      const y = isPreToken(p) ? 0 : 1;
      se += (rates[ageBucket(ageDays(snapshot.as_of, p.listed_at), odds.cut1, odds.cut2)]! - y) ** 2;
      seBase += (global - y) ** 2;
      n++;
    }
  }

  return {
    inSampleR2: round4(rSquared(points, inPreds)),
    inSampleMaeLog10: round4(meanAbsLog(points, inPreds)),
    inSampleMdapePct: Math.round(medianAbsPct(points, inPreds)),
    heldoutAR2: round4(rSquared(points, predsA)),
    heldoutBR2: round4(rSquared(points, predsB)),
    heldoutMdapePct: Math.round((medianAbsPct(points, predsA) + medianAbsPct(points, predsB)) / 2),
    looR2: round4(rSquared(points, looPreds)),
    timeSplitR2: round4(rSquared(testPts, timePreds)),
    timeSplitTrain: trainIdx.length,
    timeSplitTest: testIdx.length,
    oddsBrier: round4(se / n),
    oddsBrierBaseline: round4(seBase / n),
    oddsBrierMethod: '5-fold cross-validated, slug-sorted folds, shrunk age buckets (alpha 10)',
  };
}

// ---------------------------------------------------------------- farm economics

/** Gas estimate (USD per transaction) for a chain, stated as an estimate. */
export function gasPerTx(chain: string): number {
  switch (chain) {
    case 'Ethereum':
      return 8;
    case 'Solana':
      return 0.05;
    case 'Arbitrum':
    case 'Optimism':
    case 'Avalanche':
      return 0.5;
    case 'Base':
    case 'Binance':
      return 0.3;
    case 'Polygon':
      return 0.1;
    case 'Bitcoin':
      return 3;
    default:
      return 1;
  }
}

export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export interface FarmEconomics {
  allocation: number;
  gasCost: number;
  bridgeCost: number;
  opportunityCost: number;
  totalCost: number;
  breakEvenOdds: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
  costPerHour: number;
  holdDays: number;
  weeks: number;
}

export function farmEconomics(
  p: SnapshotProtocol,
  elv: number,
  odds: number,
  age: number | null,
  alreadyHasToken: boolean,
): FarmEconomics {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'Ethereum';
  const gas = gasPerTx(chain);
  const holdDays = holdDaysFor(age);
  const weeks = Math.max(1, Math.ceil(holdDays / 7));
  const allocation = Math.min(5000, 200 + 0.00002 * elv);
  const gasCost = 3 * gas + weeks * gas;
  const bridgeCost = p.chains.length > 1 ? 5 : 0;
  const opportunityCost = 0.04 * allocation * (holdDays / 365);
  const totalCost = gasCost + bridgeCost + opportunityCost;
  const breakEvenOdds = totalCost / allocation;
  const activeHours = 0.25 + 0.17 * weeks + 0.25;
  let verdict: FarmEconomics['verdict'] = 'SKIP';
  if (!alreadyHasToken) verdict = odds >= 2 * breakEvenOdds ? 'FARM' : odds >= breakEvenOdds ? 'THIN' : 'SKIP';
  return {
    allocation,
    gasCost,
    bridgeCost,
    opportunityCost,
    totalCost,
    breakEvenOdds,
    verdict,
    costPerHour: totalCost / activeHours,
    holdDays,
    weeks,
  };
}

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) {
    return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} and place one market position on ${name}.`;
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  }
  if (c.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

export function farmSteps(p: SnapshotProtocol, econ: FarmEconomics): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const action = actionFor(p, capital, chain);
  const verdictLine =
    econ.verdict === 'FARM'
      ? `Verdict FARM: the token odds clear twice the break-even odds, so the plan is worth running.`
      : econ.verdict === 'THIN'
        ? `Verdict THIN: the token odds only just clear break-even, so run it small or skip it.`
        : `Verdict SKIP: the odds do not clear break-even, or the token already exists, so do not farm for a launch.`;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${Math.max(1, Math.round(econ.gasCost))} of gas in total`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: `about $${gasPerTx(chain).toFixed(2)} of gas a week for ${econ.weeks} weeks`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${econ.holdDays} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position; about $${econ.opportunityCost.toFixed(2)} of yield given up`,
      time: `${econ.holdDays} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `${verdictLine} Total farm cost about $${econ.totalCost.toFixed(2)} (${econ.costPerHour.toFixed(2)} dollars an hour of active time) against a $${Math.round(econ.allocation)} allocation; break-even odds ${(econ.breakEvenOdds * 100).toFixed(1)}%.`,
      cost: `about $${econ.totalCost.toFixed(2)} in all`,
      time: `${econ.holdDays} days of holding`,
    },
  ];
}

// ---------------------------------------------------------------- board

export type TokenStatus = 'pre-token' | 'pre-token-monitor' | 'token-recorded' | 'traded';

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
  token_status: TokenStatus;
  age_days: number | null;
  implied_value_usd: number;
  fitted_value_usd: number;
  token_odds: number;
  value_band_low_usd: number;
  value_band_high_usd: number;
  rank_range_low: number;
  rank_range_high: number;
  model: { growth_pct: number; growth_coef: number; age_coef: number; age_days: number | null };
  farm: {
    allocation: number;
    total_cost: number;
    break_even_odds: number;
    verdict: string;
    cost_per_hour: number;
    hold_days: number;
  };
  farm_steps: string[];
}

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
  fitted_value_usd: number;
  token_odds: number;
  token_status: TokenStatus;
  verdict: string;
  break_even_odds: number;
  total_cost: number;
  allocation: number;
  cost_per_hour: number;
  value_band_low_usd: number;
  value_band_high_usd: number;
  rank_range_low: number;
  rank_range_high: number;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface AuditLedger {
  total: number;
  eligible: number;
  monitor: number;
  traded: number;
  recorded: number;
  watchlistTotal: number;
  watchlistCovered: number;
  asOf: string;
  source: string;
  floorUsd: number;
}

export interface KpiItem {
  label: string;
  value: string;
  note: string;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: { intercept: number; tvl_slope: number; growth_coef: number; age_coef: number; fitted_on: number };
  metrics: ModelMetrics;
  odds: OddsTable;
  audit: AuditLedger;
  kpis: KpiItem[] | null;
  board_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

function makeRow(
  rank: number,
  p: SnapshotProtocol,
  status: TokenStatus,
  implied: number,
  fitted: number,
  odds: number,
  age: number | null,
  growthPct: number,
  econ: FarmEconomics,
): BoardRow {
  return {
    rank,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: status,
    age_days: age,
    implied_value_usd: implied,
    fitted_value_usd: fitted,
    token_odds: round4(odds),
    value_band_low_usd: 0,
    value_band_high_usd: 0,
    rank_range_low: rank,
    rank_range_high: rank,
    model: { growth_pct: growthPct, growth_coef: GROWTH_COEF, age_coef: AGE_COEF, age_days: age },
    farm: {
      allocation: Math.round(econ.allocation),
      total_cost: round4(econ.totalCost),
      break_even_odds: round4(econ.breakEvenOdds),
      verdict: econ.verdict,
      cost_per_hour: round4(econ.costPerHour),
      hold_days: econ.holdDays,
    },
    farm_steps: farmSteps(p, econ).map(stepText),
  };
}

/**
 * Attach the uncertainty band and rank range to every row. The band comes
 * from the held-out MdAPE: a typical fitted value is off by that share,
 * so the band is implied / (1 + mdape) to implied * (1 + mdape). The rank
 * range counts the rows whose band sits certainly above this row (low end
 * of the range) and the rows whose band could sit at or above it (high
 * end). Both are estimates, and the dashboard labels them as such.
 */
export function attachUncertainty(rows: BoardRow[], mdapePct: number): void {
  const factor = 1 + mdapePct / 100;
  for (const r of rows) {
    r.value_band_low_usd = Math.max(1, Math.round(r.implied_value_usd / factor));
    r.value_band_high_usd = Math.round(r.implied_value_usd * factor);
  }
  for (const r of rows) {
    let certainAbove = 0;
    let couldBeAbove = 0;
    for (const o of rows) {
      if (o.value_band_low_usd > r.value_band_high_usd) certainAbove++;
      if (o.value_band_high_usd >= r.value_band_low_usd) couldBeAbove++;
    }
    r.rank_range_low = certainAbove + 1;
    r.rank_range_high = couldBeAbove;
  }
}

export function buildBoard(
  snapshot: Snapshot,
  fit: ValueFit,
  odds: OddsTable,
  mdapePct: number,
): BoardRow[] {
  const eligible: { p: SnapshotProtocol; elv: number; fitted: number; odds: number; age: number | null; growthPct: number }[] = [];
  const rest: {
    p: SnapshotProtocol;
    raw: number;
    fitted: number;
    odds: number;
    age: number | null;
    growthPct: number;
    status: TokenStatus;
  }[] = [];
  for (const p of snapshot.protocols) {
    const { fitted, growthPct, age } = fittedValue(p, snapshot.as_of, fit);
    const o = tokenOdds(age, odds);
    if (isLaunchEligible(p)) {
      eligible.push({ p, elv: fitted * o, fitted, odds: o, age, growthPct });
    } else {
      let status: TokenStatus;
      let raw: number;
      if (!isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0) {
        status = 'traded';
        raw = p.mcap_usd;
      } else if (!isPreToken(p)) {
        status = 'token-recorded';
        raw = fitted;
      } else {
        status = 'pre-token-monitor';
        raw = fitted * o;
      }
      rest.push({ p, raw, fitted, odds: o, age, growthPct, status });
    }
  }
  eligible.sort((a, b) => b.elv - a.elv || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const minElv = eligible.length > 0 ? eligible[eligible.length - 1]!.elv : 1;
  const maxRaw = rest.length > 0 ? Math.max(...rest.map((r) => r.raw)) : 1;
  // Launch-attributable value for everything below the board: proportional
  // to its own raw value, compressed under 99% of the smallest eligible ELV.
  const scaled = rest.map((r) => ({ ...r, implied: Math.max(1, Math.round((minElv * 0.99 * r.raw) / maxRaw)) }));
  scaled.sort(
    (a, b) =>
      b.implied - a.implied || b.raw - a.raw || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
  );

  const rows: BoardRow[] = [];
  eligible.forEach((e, i) => {
    const econ = farmEconomics(e.p, e.elv, e.odds, e.age, false);
    rows.push(makeRow(i + 1, e.p, 'pre-token', Math.max(1, Math.round(e.elv)), e.fitted, e.odds, e.age, e.growthPct, econ));
  });
  scaled.forEach((r, i) => {
    const econ = farmEconomics(r.p, r.implied, r.odds, r.age, r.status !== 'pre-token-monitor');
    rows.push(makeRow(eligible.length + i + 1, r.p, r.status, r.implied, r.fitted, r.odds, r.age, r.growthPct, econ));
  });
  attachUncertainty(rows, mdapePct);
  return rows;
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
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

export function radarRow(row: BoardRow): RadarRow {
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
    fitted_value_usd: row.fitted_value_usd,
    token_odds: row.token_odds,
    token_status: row.token_status,
    verdict: row.farm.verdict,
    break_even_odds: row.farm.break_even_odds,
    total_cost: row.farm.total_cost,
    allocation: row.farm.allocation,
    cost_per_hour: row.farm.cost_per_hour,
    value_band_low_usd: row.value_band_low_usd,
    value_band_high_usd: row.value_band_high_usd,
    rank_range_low: row.rank_range_low,
    rank_range_high: row.rank_range_high,
    farm_steps: row.farm_steps,
  };
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitValueModel(snapshot);
  const odds = computeOdds(snapshot);
  const metrics = measureModel(snapshot, fit, odds);
  const board = buildBoard(snapshot, fit, odds, metrics.heldoutMdapePct);
  const count = (s: TokenStatus): number => board.filter((r) => r.token_status === s).length;
  const slugs = new Set(board.map((r) => r.slug));
  const audit: AuditLedger = {
    total: board.length,
    eligible: count('pre-token'),
    monitor: count('pre-token-monitor'),
    traded: count('traded'),
    recorded: count('token-recorded'),
    watchlistTotal: snapshot.watchlist.length,
    watchlistCovered: snapshot.watchlist.filter((s) => slugs.has(s)).length,
    asOf: snapshot.as_of,
    source: snapshot.source,
    floorUsd: snapshot.floor_usd,
  };
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: 'radar-5',
    model: {
      intercept: fit.intercept,
      tvl_slope: fit.tvlSlope,
      growth_coef: fit.growthCoef,
      age_coef: fit.ageCoef,
      fitted_on: fit.fittedOn,
    },
    metrics,
    odds,
    audit,
    kpis: null,
    board_size: board.length,
    rows: board.map(radarRow),
    live: liveRows(snapshot),
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (
      typeof p.slug !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.tvl_usd !== 'number' ||
      !Number.isFinite(p.tvl_usd)
    ) {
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
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.rank_range_low > r.rank || r.rank_range_high < r.rank) {
      return `${r.slug} has a rank range that excludes its own rank`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
