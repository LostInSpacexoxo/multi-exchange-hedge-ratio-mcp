import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, priceLeg } from "../dist/domain.js";
const candles = (values) =>
  values.map((v, i) => ({ time: i * 3600000, close: Math.exp(v) }));
const x = candles([0, 0.01, 0.04, 0.03, 0.05, 0.01, 0.03]);
test("OLS uses aligned adjacent closed bars, handles gaps, order and intercept", () => {
  const y = candles([0, 0.021, 0.082, 0.063, 0.104, 0.025, 0.066]);
  y.splice(3, 1);
  const a = analyze(y.reverse(), x, 3);
  assert.equal(a.observations, 4);
  assert.ok(Math.abs(a.beta - 2) < 1e-10);
  assert.ok(a.residualAnnualizedVolatility < 1e-10);
  assert.equal(a.rolling.length, 2);
  assert.ok(
    a.rSquared > 0.999999 &&
      a.correlation > 0.999999 &&
      a.varianceReductionPct > 99.99,
  );
});
test("inverse pair, degenerate series and inadequate data", () => {
  assert.ok(
    analyze(candles([0, -0.01, -0.04, -0.03, -0.05, -0.01, -0.03]), x, 3)
      .correlation < -0.999,
  );
  assert.throws(() => analyze(x, candles([1, 1, 1, 1, 1, 1, 1]), 3));
  assert.throws(() => analyze(x, x, 7));
  assert.throws(() => analyze([...x, x[0]], x, 3));
});
const book = {
  bids: [["99", "2"]],
  asks: [
    ["102", "2"],
    ["101", "1"],
  ],
  step: "0.01",
  min: "0.1",
};
test("worst executable limit, VWAP, lot rounding and book guards", () => {
  const q = priceLeg(book, "buy", 200);
  assert.equal(q.price, "102");
  assert.equal(q.size, "1.96");
  assert.ok(q.vwap > 101 && q.vwap < 102 && q.slippageBps > 0);
  assert.equal(priceLeg(book, "sell", 100).price, "99");
  assert.throws(() => priceLeg(book, "buy", 500));
  assert.throws(() => priceLeg(book, "sell", 1));
  assert.throws(() => priceLeg({ ...book, bids: [[101, 1]] }, "sell", 100));
});
test("sell sizing bounds proceeds even with price improvement", () => {
  const q = priceLeg(
    {
      ...book,
      bids: [
        [99, 1],
        [90, 2],
      ],
    },
    "sell",
    200,
  );
  assert.equal(q.price, "90");
  assert.ok(q.vwap * Number(q.size) <= 200);
  assert.ok(q.limitCostBps > q.costBps);
});
test("nonzero residual and sample variances for orthogonal noise", () => {
  // x = [-1,1,-1,1]%, y = 2*x + [1,1,-1,-1]%
  const a = analyze(
    candles([0, -0.01, 0.02, -0.01, 0]),
    candles([0, -0.01, 0, -0.01, 0]),
    4,
  );
  assert.ok(Math.abs(a.beta - 2) < 1e-10);
  assert.ok(Math.abs(a.unhedgedVariance - 0.002 / 3) < 1e-10);
  assert.ok(
    Math.abs(a.residualAnnualizedVolatility - Math.sqrt((0.0004 / 3) * 8760)) <
      1e-10,
  );
  assert.ok(Math.abs(a.varianceReductionPct - 80) < 1e-10);
});
