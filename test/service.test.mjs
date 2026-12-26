import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../dist/service.js";
import { required, exchanges } from "../dist/clients.js";
const args = {
  targetExchange: "gateio",
  hedgeExchange: "gateio",
  targetSymbol: "ETH/USDT",
  hedgeSymbol: "BTC/USDT",
  targetNotional: 50,
};
const confirmed = { ...args, confirmLive: true };

test("fixture plans for every venue, default dry runs and strict arguments", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", () => {
    throw Error();
  });
  const s = createService({ fixture: true });
  for (const exchange of exchanges) {
    const r = await s.execute_two_leg_hedge({
      ...args,
      hedgeExchange: exchange,
    });
    assert.equal(r.dryRun, true);
    assert.equal(r.legs[1].notional, 50 * r.beta);
    assert.equal(r.legs[1].side, "sell");
    assert.ok(r.legs[1].payload);
  }
  assert.throws(() => createService({ fixture: true, live: true }));
  await assert.rejects(s.execute_two_leg_hedge(confirmed), /--live/);
  await assert.rejects(s.execute_two_leg_hedge({ ...args, apiKey: null }));
  await assert.rejects(
    s.execute_two_leg_hedge({ ...args, hedgeSymbol: "BTC/USD" }),
  );
  await assert.rejects(
    s.execute_two_leg_hedge({ ...args, maxCostBps: 0.1 }),
    /cost/,
  );
  const result = await s.compare_hedge_venues({
    targetSymbol: args.targetSymbol,
    hedgeSymbol: args.hedgeSymbol,
    targetNotional: 50,
  });
  assert.equal(result.target.ranked.length, 10);
  assert.equal(result.hedge.ranked[0].exchange, "gateio");
  assert.equal(mock.mock.callCount(), 0);
});
function setup(t, fail = 0) {
  const dir = mkdtempSync(join(tmpdir(), "hedge-"));
  const env = { ...process.env };
  process.env.HEDGE_JOURNAL = join(dir, "orders.sqlite");
  for (const v of [
    "MAX_ORDER_NOTIONAL",
    "MAX_SESSION_NOTIONAL",
    "MAX_DAILY_NOTIONAL",
    "MAX_OPEN_ORDERS",
  ])
    delete process.env[v];
  for (const name of required("gateio"))
    process.env[name] = randomBytes(24).toString("hex");
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const posted = [],
    deleted = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    if (!path.includes("/spot/")) throw Error("offline");
    if (init.method === "POST") {
      posted.push(JSON.parse(init.body));
      if (posted.length === fail) throw Error(process.env.GATEIO_API_SECRET);
      return Response.json({ id: String(posted.length) });
    }
    if (init.method === "DELETE") {
      const id = path.split("/").pop();
      deleted.push(id);
      return Response.json({ id });
    }
    if (path.endsWith("/candlesticks")) {
      const end = Math.floor(Date.now() / 3600000) * 3600;
      return Response.json(
        Array.from({ length: 97 }, (_, i) => [
          String(end - (i + 1) * 3600),
          "0",
          String(100 + Math.sin(i)),
        ]),
      );
    }
    if (path.endsWith("/order_book"))
      return Response.json({ asks: [["100.1", "10"]], bids: [["99.9", "10"]] });
    return Response.json({ amount_precision: 5 });
  });
  return { posted, deleted };
}
test("both credentials required before market requests", async (t) => {
  setup(t);
  delete process.env.GATEIO_API_SECRET;
  await assert.rejects(
    createService({ live: true }).execute_two_leg_hedge(confirmed),
    /credentials/,
  );
});
test("concurrent reservations, persisted ownership, selective cancellation and daily totals", async (t) => {
  const { posted, deleted } = setup(t);
  process.env.MAX_OPEN_ORDERS = "2";
  process.env.MAX_DAILY_NOTIONAL = "150";
  const s = createService({ live: true });
  assert.equal((await s.execute_two_leg_hedge(args)).dryRun, true);
  const results = await Promise.allSettled([
    s.execute_two_leg_hedge(confirmed),
    s.execute_two_leg_hedge(confirmed),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(posted.length, 2);
  s.close();
  const other = createService({ live: true });
  const { orders } = await other.cancel_owned_orders();
  assert.equal(orders.length, 2);
  assert.equal(deleted.length, 0);
  await other.cancel_owned_orders({
    confirmLive: true,
    refs: [orders[0].ref, randomUUID()],
  });
  assert.deepEqual(deleted, ["1"]);
  await other.cancel_owned_orders({ confirmLive: true });
  assert.deepEqual(deleted, ["1", "2"]);
  await assert.rejects(other.execute_two_leg_hedge(confirmed), /Daily/);
  other.close();
});
for (const [v, n, msg] of [
  ["MAX_ORDER_NOTIONAL", 49, /Per-order/],
  ["MAX_SESSION_NOTIONAL", 99, /Session/],
  ["MAX_OPEN_ORDERS", 1, /Open-order/],
  ["MAX_SESSION_NOTIONAL", -1, /Invalid/],
]) {
  test("reject before submit " + v + " " + n, async (t) => {
    const { posted } = setup(t);
    process.env[v] = String(n);
    const s = createService({ live: true });
    await assert.rejects(s.execute_two_leg_hedge(confirmed), msg);
    assert.equal(posted.length, 0);
    s.close();
  });
}
for (const fail of [1, 2])
  test(
    "uncertain submission " + fail + " retains capacity and halts",
    async (t) => {
      const { posted } = setup(t, fail);
      process.env.MAX_OPEN_ORDERS = "2";
      const s = createService({ live: true });
      const r = await s.execute_two_leg_hedge(confirmed);
      assert.equal(r.fullyAcknowledged, false);
      assert.equal(posted.length, fail);
      assert.equal((await s.cancel_owned_orders()).orders.length, fail - 1);
      assert.ok(!JSON.stringify(r).includes(process.env.GATEIO_API_SECRET));
      await assert.rejects(s.execute_two_leg_hedge(confirmed), /Open-order/);
      s.close();
    },
  );
test("bad venue does not suppress valid books or expose raw errors", async (t) => {
  setup(t);
  const r = await createService().compare_hedge_venues({
    targetSymbol: "ETH/USDT",
    hedgeSymbol: "BTC/USDT",
    targetNotional: 50,
    exchanges: ["gateio", "binance"],
  });
  assert.equal(r.target.ranked.length, 1);
  assert.equal(r.target.errors[0].exchange, "binance");
  assert.ok(!JSON.stringify(r).includes("offline"));
});
