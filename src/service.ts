import { z } from "zod";
import { exchanges, configured, required, type Exchange } from "./clients.js";
import {
  analyze,
  priceLeg,
  hour,
  check,
  GuardError,
  type Side,
} from "./domain.js";
import * as market from "./market.js";
import * as fixture from "./fixture.js";
import { Journal, limits } from "./journal.js";
import { trader } from "./orders.js";

const venue = z.enum(exchanges);
const pair = z.string().regex(/^[A-Z0-9]{1,20}\/[A-Z0-9]{1,12}$/);
const symbols = { targetSymbol: pair, hedgeSymbol: pair };
const analysis = {
  ...symbols,
  targetExchange: venue,
  hedgeExchange: venue,
  lookback: z.int().min(3).max(290).default(96),
  window: z.int().min(3).max(290).default(24),
};
const size = {
  targetNotional: z.number().positive().max(1e9),
  targetSide: z.enum(["buy", "sell"]).default("buy"),
};
const plan = {
  ...analysis,
  ...size,
  maxCostBps: z.number().positive().max(500).default(50),
};
const confirmLive = z.boolean().default(false);
export const schemas = {
  list_exchanges: z.strictObject({}),
  compute_hedge_ratio: z.strictObject(analysis),
  compare_hedge_venues: z.strictObject({
    ...symbols,
    ...size,
    hedgeNotional: z.number().positive().max(1e9).optional(),
    hedgeSide: z.enum(["buy", "sell"]).optional(),
    exchanges: z.array(venue).min(1).max(10).optional(),
  }),
  plan_two_leg_hedge: z.strictObject(plan),
  execute_two_leg_hedge: z.strictObject({ ...plan, confirmLive }),
  cancel_owned_orders: z.strictObject({
    confirmLive,
    refs: z.array(z.uuid()).min(1).max(100).optional(),
  }),
};
export type Tool = keyof typeof schemas;
export type Arguments<K extends Tool> = z.input<(typeof schemas)[K]>;
export interface Options {
  fixture?: boolean;
  live?: boolean;
}
function opposite(side: Side) {
  return side === "buy" ? "sell" : "buy";
}
function common(target: string, hedge: string) {
  check(target !== hedge, "Use distinct pairs");
  const quote = target.split("/")[1];
  check(quote === hedge.split("/")[1], "Quote currencies must match");
  return quote;
}
export function safeMessage(error: unknown) {
  return error instanceof GuardError
    ? error.message
    : "Operation failed. Check venue availability, symbol, credentials and journal.";
}
function keys(venues: Exchange[]) {
  for (const e of venues)
    check(configured(e), "Missing environment credentials for " + e);
}

export function createService({
  fixture: offline = false,
  live = false,
}: Options = {}) {
  check(
    typeof live === "boolean" && typeof offline === "boolean",
    "Expected boolean service flags",
  );
  check(!(offline && live), "Fixtures cannot trade live");
  const data = offline ? fixture : market;
  const mode = offline ? "fixture" : "public";
  const journal = new Journal();
  const preview = trader();
  const signed = live ? trader(true) : undefined;
  async function compute(input: Arguments<"compute_hedge_ratio">) {
    const {
      targetSymbol,
      hedgeSymbol,
      targetExchange,
      hedgeExchange,
      lookback,
      window,
    } = schemas.compute_hedge_ratio.parse(input);
    common(targetSymbol, hedgeSymbol);
    const end = Math.floor(Date.now() / hour) * hour;
    const [y, x] = await Promise.all([
      data.candles(targetExchange, targetSymbol, lookback, end),
      data.candles(hedgeExchange, hedgeSymbol, lookback, end),
    ]);
    return {
      mode,
      targetExchange,
      targetSymbol,
      hedgeExchange,
      hedgeSymbol,
      ...analyze(y, x, window),
    };
  }
  async function compare(input: Arguments<"compare_hedge_venues">) {
    const a = schemas.compare_hedge_venues.parse(input);
    common(a.targetSymbol, a.hedgeSymbol);
    async function rank(symbol: string, side: Side, amount: number) {
      const rows = await Promise.all(
        [...new Set(a.exchanges ?? exchanges)].map(async (exchange) => {
          try {
            return {
              exchange,
              ...priceLeg(await data.book(exchange, symbol), side, amount),
            };
          } catch (err) {
            return { exchange, error: safeMessage(err) };
          }
        }),
      );
      return {
        symbol,
        ranked: rows
          .filter((r) => "costBps" in r)
          .sort(
            (a, b) =>
              a.costBps - b.costBps || b.depthNotional - a.depthNotional,
          ),
        errors: rows.filter((r) => r.error),
      };
    }
    const [target, hedge] = await Promise.all([
      rank(a.targetSymbol, a.targetSide, a.targetNotional),
      rank(
        a.hedgeSymbol,
        a.hedgeSide ?? opposite(a.targetSide),
        a.hedgeNotional ?? a.targetNotional,
      ),
    ]);
    return { mode, target, hedge };
  }
  async function execute(input: Arguments<"execute_two_leg_hedge">) {
    const a = schemas.execute_two_leg_hedge.parse(input);
    const quote = common(a.targetSymbol, a.hedgeSymbol);
    const venues = [a.targetExchange, a.hedgeExchange];
    if (a.confirmLive) {
      check(signed, "Start with --live to enable execution");
      keys(venues);
      check(
        ["USD", "USDT", "USDC"].includes(quote),
        "Live quote must be USD, USDC or USDT",
      );
    }
    const { beta } = await compute(analysisArgs(a));
    const amount = Math.abs(beta) * a.targetNotional;
    check(amount > 0 && Number.isFinite(amount), "No hedge to place");
    const caps = limits();
    const withinOrderCap = Math.max(a.targetNotional, amount) <= caps.perOrder;
    if (a.confirmLive) check(withinOrderCap, "Per-order notional cap exceeded");
    const started = Date.now();
    async function sizeLeg(
      exchange: Exchange,
      symbol: string,
      side: Side,
      notional: number,
    ) {
      const b = await data.book(exchange, symbol);
      const q = priceLeg(b, side, notional);
      check(q.limitCostBps <= a.maxCostBps, "Limit cost above maxCostBps");
      return { exchange, symbol, asset: b.asset, ...q };
    }
    const legs = await Promise.all([
      sizeLeg(a.targetExchange, a.targetSymbol, a.targetSide, a.targetNotional),
      sizeLeg(
        a.hedgeExchange,
        a.hedgeSymbol,
        beta > 0 ? opposite(a.targetSide) : a.targetSide,
        amount,
      ),
    ]);
    if (!a.confirmLive || !signed)
      return {
        mode,
        dryRun: true as const,
        beta,
        caps,
        withinOrderCap,
        legs: legs.map((l) => {
          const { method, payload } = preview.prepare(l);
          return { ...l, method, payload };
        }),
      };
    const requests = legs.map((l) => signed.prepare(l));
    check(Date.now() - started < 15000, "Stale order book");
    const refs = await journal.reserve(legs);
    const results = [];
    for (const [i, req] of requests.entries()) {
      const ref = refs[i];
      if (Date.now() - started >= 15000) {
        for (const skipped of refs.slice(i)) journal.record(skipped, "skipped");
        results.push({
          ref,
          exchange: legs[i].exchange,
          status: "skipped_stale_book",
        });
        break;
      }
      let orderId;
      try {
        orderId = await req.submit();
        journal.record(ref, "open", orderId);
        results.push({
          ref,
          exchange: legs[i].exchange,
          orderId,
          status: "accepted",
        });
      } catch {
        results.push({
          ref,
          exchange: legs[i].exchange,
          orderId,
          status: "uncertain",
        });
        if (i === 0) journal.record(refs[1], "skipped");
        break;
      }
    }
    return {
      dryRun: false as const,
      beta,
      legs,
      results,
      fullyAcknowledged:
        results.length === 2 && results.every((r) => r.status === "accepted"),
    };
  }
  async function cancel(input: Arguments<"cancel_owned_orders"> = {}) {
    const { confirmLive, refs } = schemas.cancel_owned_orders.parse(input);
    if (confirmLive) check(signed, "Start with --live to enable cancellation");
    const owned = (await journal.owned()).filter(
      (r) => !refs || refs.includes(r.ref),
    );
    if (!confirmLive || !signed)
      return { dryRun: true as const, orders: owned };
    keys(owned.map((r) => r.exchange));
    const orders = [];
    for (const order of owned) {
      let accepted = false;
      try {
        accepted = await signed.cancel(order);
        if (accepted) journal.record(order.ref, "cancelled");
      } catch {
        accepted = false;
      }
      orders.push({ ...order, accepted });
    }
    return { dryRun: false as const, orders };
  }
  return {
    list_exchanges: (input: Arguments<"list_exchanges"> = {}) => {
      schemas.list_exchanges.parse(input);
      return {
        mode,
        live,
        exchanges: exchanges.map((exchange) => ({
          exchange,
          publicKeyless: true,
          authConfigured: configured(exchange),
          environment: required(exchange),
          capabilities: ["spot", "1h", "L2", "limit", "cancel"],
        })),
      };
    },
    compute_hedge_ratio: compute,
    compare_hedge_venues: compare,
    plan_two_leg_hedge: (input: Arguments<"plan_two_leg_hedge">) =>
      execute(schemas.plan_two_leg_hedge.parse(input)),
    execute_two_leg_hedge: execute,
    cancel_owned_orders: cancel,
    close: () => journal.close(),
  };
}
function analysisArgs({
  targetSymbol,
  hedgeSymbol,
  targetExchange,
  hedgeExchange,
  lookback,
  window,
}: Arguments<"compute_hedge_ratio">) {
  return {
    targetSymbol,
    hedgeSymbol,
    targetExchange,
    hedgeExchange,
    lookback,
    window,
  };
}
