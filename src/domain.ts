import { Decimal } from "decimal.js";

export const hour = 3600000;
export interface Candle {
  time: number;
  close: number;
}
type Level = readonly (string | number)[];
export interface Book {
  bids: readonly Level[];
  asks: readonly Level[];
  step: string;
  min?: string;
  minCost?: string;
  asset?: number;
}
export type Side = "buy" | "sell";
export class GuardError extends Error {}
export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new GuardError(reason);
}
function returns(bars: Candle[]) {
  const prices = new Map<number, number>();
  for (const { time, close } of bars) {
    check(
      Number.isSafeInteger(time) &&
        time % hour === 0 &&
        !prices.has(time) &&
        Number.isFinite(close) &&
        close > 0,
      "Invalid or duplicate candle",
    );
    prices.set(time, close);
  }
  const r = new Map<number, number>();
  for (const [t, p] of prices) {
    const prev = prices.get(t - hour);
    if (prev) r.set(t, Math.log(p / prev));
  }
  return r;
}
type Sample = { time: number; x: number; y: number };
function fit(rows: Sample[]) {
  const n = rows.length;
  const mx = rows.reduce((s, r) => s + r.x, 0) / n;
  const my = rows.reduce((s, r) => s + r.y, 0) / n;
  let xx = 0,
    yy = 0,
    xy = 0;
  for (const { x, y } of rows) {
    xx += (x - mx) ** 2;
    yy += (y - my) ** 2;
    xy += (x - mx) * (y - my);
  }
  check(
    xx > 1e-24 && yy > 1e-24 && Number.isFinite(xx + yy),
    "Undefined regression for flat or invalid returns",
  );
  const beta = xy / xx;
  const correlation = Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy)));
  const residual = rows.reduce(
    (s, { x, y }) => s + (y - my - beta * (x - mx)) ** 2,
    0,
  );
  return {
    beta,
    correlation,
    rSquared: correlation ** 2,
    intercept: my - beta * mx,
    residualAnnualizedVolatility: Math.sqrt((residual / (n - 1)) * 8760),
    unhedgedVariance: yy / (n - 1),
    hedgedVariance: residual / (n - 1),
    varianceReductionPct: 100 * (1 - residual / yy),
  };
}
export function analyze(target: Candle[], hedge: Candle[], window = 24) {
  const xs = returns(hedge);
  const rows = Array.from(returns(target), ([time, y]) => ({
    time,
    y,
    x: xs.get(time)!,
  }))
    .filter((r) => r.x !== undefined)
    .sort((a, b) => a.time - b.time);
  check(
    Number.isInteger(window) && window >= 3 && rows.length >= window,
    "Insufficient aligned hourly returns for rolling window",
  );
  const rolling = rows.slice(window - 1).map(({ time }, i) => {
    const { beta, correlation } = fit(rows.slice(i, i + window));
    return { time, beta, correlation };
  });
  return { observations: rows.length, window, ...fit(rows), rolling };
}
function levels(raw: readonly Level[], direction: number) {
  check(raw.length, "Missing order book");
  return raw
    .map(([p, q]) => {
      const price = new Decimal(p),
        size = new Decimal(q);
      check(
        price.isFinite() && price.gt(0) && size.isFinite() && size.gt(0),
        "Invalid level",
      );
      return { price, size };
    })
    .sort((a, b) => direction * a.price.cmp(b.price));
}
export function priceLeg(book: Book, side: Side, notional: number) {
  const asks = levels(book.asks, 1),
    bids = levels(book.bids, -1);
  const bid = bids[0].price,
    ask = asks[0].price;
  check(
    ask.gt(bid) && Number.isFinite(notional) && notional > 0,
    "Invalid spread or notional",
  );
  const mid = bid.plus(ask).div(2);
  const depth = side === "buy" ? asks : bids;
  const step = new Decimal(book.step);
  check(step.isFinite() && step.gt(0), "Invalid size increment");
  // Size against the limit, so the entire resting order fits the budget.
  let available = new Decimal(0);
  for (const { price, size: qty } of depth) {
    available = available.add(qty);
    // A sell may fill above the limit, so use the best bid for its size.
    const sizingPrice = side === "sell" ? bid : price;
    const size = new Decimal(notional)
      .div(sizingPrice)
      .div(step)
      .floor()
      .mul(step);
    if (size.gt(available)) continue;
    check(
      size.gt(0) &&
        size.gte(book.min ?? 0) &&
        size.mul(price).gte(book.minCost ?? 0),
      "Below venue minimum",
    );
    let remaining = size,
      cost = new Decimal(0);
    for (const level of depth) {
      const fill = Decimal.min(remaining, level.size);
      cost = cost.add(fill.mul(level.price));
      remaining = remaining.sub(fill);
      if (remaining.isZero()) break;
    }
    const vwap = cost.div(size);
    const bps = (a: Decimal, b: Decimal) =>
      a.minus(b).abs().div(b).mul(10000).toNumber();
    return {
      side,
      notional,
      price: price.toFixed(),
      size: size.toFixed(),
      limitNotional: size.mul(price).toNumber(),
      bid: bid.toNumber(),
      ask: ask.toNumber(),
      spreadBps: ask.minus(bid).div(mid).mul(10000).toNumber(),
      vwap: vwap.toNumber(),
      slippageBps: bps(vwap, depth[0].price),
      costBps: bps(vwap, mid),
      limitCostBps: bps(price, mid),
      depthNotional: depth.reduce(
        (s, l) => s + l.size.mul(l.price).toNumber(),
        0,
      ),
    };
  }
  throw new GuardError("Insufficient L2 depth");
}
