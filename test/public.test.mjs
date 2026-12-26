import { test } from "node:test";
import assert from "node:assert/strict";
import { candles, book } from "../dist/market.js";
import { priceLeg, exchanges } from "../dist/index.js";
const end = Date.UTC(2026, 1, 1),
  t = end - 3600000,
  sec = t / 1000;
const bids = [["99", "2"]],
  asks = [["101", "2"]];
const depth = { asks, bids },
  rows = [[String(t), "1", "2", "3", "100"]];
const seconds = [[String(sec), "1", "100", "3", "4"]];
function stub(exchange, url, init) {
  const path = url.pathname;
  switch (exchange) {
    case "gateio":
      return path.includes("candlesticks")
        ? seconds
        : path.includes("currency_pairs")
          ? { amount_precision: 4 }
          : depth;
    case "kucoin":
      return {
        code: "200000",
        data: path.includes("candles")
          ? seconds
          : path.includes("symbols")
            ? { baseIncrement: "0.0001" }
            : depth,
      };
    case "coinbase":
      assert.match(path, /brokerage\/market\//);
      if (path.includes("candles"))
        return { candles: [{ start: String(sec), close: "100" }] };
      if (path.includes("product_book"))
        return {
          pricebook: {
            bids: [{ price: "99", size: "2" }],
            asks: [{ price: "101", size: "2" }],
          },
        };
      return { base_increment: "0.0001" };
    case "hyperliquid": {
      const body = JSON.parse(init.body);
      switch (body.type) {
        case "spotMeta":
          return {
            tokens: [
              { name: "USDC", index: 0 },
              { name: "UBTC", index: 1, szDecimals: 4 },
            ],
            universe: [{ index: 9, tokens: [1, 0], name: "@9" }],
          };
        case "perpDexs":
          return [null];
        case "allPerpMetas":
          return [{ universe: [] }];
        case "candleSnapshot":
          assert.equal(body.req.coin, "@9");
          return [{ t, c: "100" }];
        case "l2Book":
          return {
            coin: "@9",
            levels: [[{ px: "99", sz: "2" }], [{ px: "101", sz: "2" }]],
          };
      }
      break;
    }
    case "kraken":
      return {
        error: [],
        result: {
          XXBTZUSD: path.includes("OHLC")
            ? [[sec, 1, 2, 3, "100"]]
            : path.includes("AssetPairs")
              ? { lot_decimals: 4 }
              : depth,
        },
      };
    case "htx":
      assert.equal(url.searchParams.has("symbols"), false);
      return {
        status: "ok",
        tick: depth,
        data: path.includes("kline")
          ? [{ id: sec, close: 100 }]
          : [{ symbol: "btcusdt", ap: 4 }],
      };
    case "binance":
      return path.includes("klines")
        ? rows
        : path.includes("exchangeInfo")
          ? {
              symbols: [
                {
                  filters: [
                    {
                      filterType: "LOT_SIZE",
                      minQty: "0.001",
                      stepSize: "0.0001",
                    },
                  ],
                },
              ],
            }
          : depth;
    case "bybit":
      return {
        retCode: 0,
        result: path.includes("orderbook")
          ? { b: bids, a: asks }
          : {
              list: path.includes("kline")
                ? rows
                : [{ lotSizeFilter: { basePrecision: "0.0001" } }],
            },
      };
    case "okx":
      return {
        code: "0",
        msg: "",
        data: path.includes("candles")
          ? rows
          : path.includes("instruments")
            ? [{ lotSz: "0.0001" }]
            : [depth],
      };
    case "bitget":
      return {
        code: "00000",
        data: path.includes("candles")
          ? rows
          : path.includes("symbols")
            ? [{ quantityPrecision: "4" }]
            : depth,
      };
  }
  throw Error("Unexpected public method");
}
for (const exchange of exchanges)
  test("keyless SDK candles and book " + exchange, async (test) => {
    test.mock.method(globalThis, "fetch", (url, init) => {
      for (const h of Object.keys(init.headers))
        assert.doesNotMatch(h, /authorization|api-?key|signature|access-key/i);
      return Response.json(stub(exchange, new URL(url), init));
    });
    const pair = exchange === "hyperliquid" ? "UBTC/USDC" : "BTC/USDT";
    assert.deepEqual(await candles(exchange, pair, 24, end), [
      { time: t, close: 100 },
    ]);
    const b = await book(exchange, pair);
    assert.equal(priceLeg(b, "buy", 50).size, "0.495");
  });
