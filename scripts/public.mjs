import { exchanges, priceLeg } from "../dist/index.js";
import { candles, book } from "../dist/market.js";
if (process.env.RUN_LIVE_TESTS !== "1") process.exit(1);
const end = Math.floor(Date.now() / 3600000) * 3600000;
let passed = 0;
for (const e of exchanges) {
  const pair =
    e === "hyperliquid"
      ? "UBTC/USDC"
      : ["kraken", "coinbase"].includes(e)
        ? "BTC/USD"
        : "BTC/USDT";
  let stage = "hourly candles";
  try {
    const bars = await candles(e, pair, 48, end);
    if (
      bars.length < 24 ||
      bars.some((b) => !(b.close > 0 && Number.isFinite(b.close)))
    )
      throw Error();
    stage = "spot metadata and depth";
    const b = await book(e, pair);
    stage = "BBO sizing";
    const { bid, ask } = priceLeg(b, "buy", 100);
    console.log(
      "PASS",
      e,
      pair,
      bars.length,
      "closed bars, bid",
      bid,
      "ask",
      ask,
    );
    passed++;
  } catch {
    console.error("FAIL", e, pair, stage);
    process.exitCode = 1;
  }
}
console.log(passed + "/" + exchanges.length, "keyless venue checks passed");
