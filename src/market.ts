import { clients, nativeSymbol, type Exchange } from "./clients.js";
import { check, hour, type Candle, type Book } from "./domain.js";

const sdk = clients();
function increment(precision: number | string | undefined) {
  check(
    precision != null &&
      Number.isInteger(+precision) &&
      +precision >= 0 &&
      +precision <= 20,
    "Invalid venue precision",
  );
  return "1e-" + precision;
}
function bar(time: string | number, close: string | number): Candle {
  return { time: Number(time), close: Number(close) };
}
async function spot(pair: string) {
  const client = sdk.hyperliquid();
  const { universe, tokens } = await client.getSpotMetadata();
  const match = universe.find(
    (m) =>
      m.tokens.map((i) => tokens.find((t) => t.index === i)?.name).join("/") ===
      pair,
  );
  check(
    match,
    "Unknown Hyperliquid spot pair. Use native token names such as UBTC/USDC",
  );
  return {
    client,
    coin: match.name,
    asset: 10000 + match.index,
    step: increment(
      tokens.find((t) => t.index === match.tokens[0])?.szDecimals,
    ),
  };
}

async function history(
  e: Exchange,
  pair: string,
  start: number,
  end: number,
  count: number,
): Promise<Candle[]> {
  const symbol = nativeSymbol(e, pair);
  switch (e) {
    case "gateio":
      return (
        await sdk
          .gateio()
          .getSpotCandles({
            currency_pair: symbol,
            interval: "1h",
            limit: count,
          })
      ).map((r) => bar(+r[0] * 1000, r[2]));
    case "kucoin":
      return (
        await sdk
          .kucoin()
          .getKlines({
            symbol,
            type: "1hour",
            startAt: start / 1000,
            endAt: end / 1000,
          })
      ).data.map((r) => bar(+r[0] * 1000, r[2]));
    case "coinbase":
      return (
        await sdk
          .coinbase()
          .getPublicProductCandles({
            product_id: symbol,
            start: String(start / 1000),
            end: String(end / 1000),
            granularity: "ONE_HOUR",
          })
      ).candles.map((r) => bar(+r.start * 1000, r.close));
    case "hyperliquid": {
      const { client, coin } = await spot(pair);
      return (
        await client.getCandles({
          coin,
          interval: "1h",
          startTime: start,
          endTime: end,
        })
      ).map((r) => bar(r.t, r.c));
    }
    case "kraken": {
      const rows = Object.values(
        (
          await sdk
            .kraken()
            .getCandles({ pair: symbol, interval: 60, since: start / 1000 })
        ).result,
      ).find(Array.isArray);
      check(rows, "Missing Kraken OHLC");
      return rows.map((r) => bar(+r[0] * 1000, r[4]));
    }
    case "htx":
      return (
        await sdk.htx().getKlines({ symbol, period: "60min", size: count })
      ).data.map((r) => bar(r.id * 1000, r.close));
    case "binance":
      return (
        await sdk.binance().getKlines({ symbol, interval: "1h", limit: count })
      ).map((r) => bar(r[0], r[4]));
    case "bybit":
      return (
        await sdk
          .bybit()
          .getKline({ category: "spot", symbol, interval: "60", limit: count })
      ).result.list.map((r) => bar(r[0], r[4]));
    case "okx":
      return (
        await sdk
          .okx()
          .getCandles({ instId: symbol, bar: "1H", limit: String(count) })
      ).map((r) => bar(r[0], r[4]));
    case "bitget":
      return (
        await sdk
          .bitget()
          .getSpotCandles({ symbol, granularity: "1h", limit: String(count) })
      ).data.map((r) => bar(r[0], r[4]));
  }
}

export async function candles(
  e: Exchange,
  pair: string,
  lookback: number,
  end: number,
) {
  const start = end - (lookback + 1) * hour;
  const bars = (await history(e, pair, start, end, lookback + 2)).filter(
    (r) => r.time >= start && r.time < end,
  );
  check(
    bars.some((r) => r.time === end - hour),
    "Missing latest closed candle",
  );
  return bars;
}
export async function book(e: Exchange, pair: string): Promise<Book> {
  const symbol = nativeSymbol(e, pair);
  switch (e) {
    case "gateio": {
      const c = sdk.gateio(),
        currency_pair = symbol;
      const [b, m] = await Promise.all([
        c.getSpotOrderBook({ currency_pair, limit: 20 }),
        c.getSpotCurrencyPair({ currency_pair }),
      ]);
      return {
        ...b,
        step: increment(m.amount_precision),
        min: m.min_base_amount,
        minCost: m.min_quote_amount,
      };
    }
    case "kucoin": {
      const c = sdk.kucoin();
      const [{ data: b }, { data: m }] = await Promise.all([
        c.getOrderBookLevel20({ symbol }),
        c.getSymbol({ symbol }),
      ]);
      return {
        ...b,
        step: m.baseIncrement,
        min: m.baseMinSize,
        minCost: m.minFunds,
      };
    }
    case "coinbase": {
      const c = sdk.coinbase(),
        product_id = symbol;
      const [{ pricebook: b }, m] = await Promise.all([
        c.getPublicProductBook({ product_id, limit: 20 }),
        c.getPublicProduct({ product_id }),
      ]);
      const levels = (l: typeof b.bids) => l.map((r) => [r.price, r.size]);
      return {
        bids: levels(b.bids),
        asks: levels(b.asks),
        step: m.base_increment,
        min: m.base_min_size,
        minCost: m.quote_min_size,
      };
    }
    case "hyperliquid": {
      const { client, coin, asset, step } = await spot(pair);
      const { levels } = await client.getOrderBook({ coin });
      const [bids, asks] = levels.map((l) => l.map((r) => [r.px, r.sz]));
      return { bids, asks, asset, step, minCost: "10" };
    }
    case "kraken": {
      const c = sdk.kraken();
      const [b, m] = await Promise.all([
        c.getOrderBook({ pair: symbol, count: 20 }),
        c.getAssetPairs({ pair: symbol }),
      ]);
      const info = Object.values(m.result)[0];
      return {
        ...Object.values(b.result)[0],
        step: increment(info.lot_decimals),
        min: info.ordermin,
        minCost: info.costmin,
      };
    }
    case "htx": {
      const c = sdk.htx();
      const [b, m] = await Promise.all([
        c.getMarketDepth({ symbol, type: "step0", depth: 20 }),
        c.getMarketSymbolsSettings(),
      ]);
      const info = m.data.find((r) => r.symbol === symbol);
      return {
        ...b.tick,
        step: increment(info?.ap),
        min: String(info?.lominoa ?? 0),
        minCost: String(info?.minov ?? 0),
      };
    }
    case "binance": {
      const c = sdk.binance();
      const [b, m] = await Promise.all([
        c.getOrderBook({ symbol, limit: 20 }),
        c.getExchangeInfo({ symbol }),
      ]);
      const filters = m.symbols[0].filters;
      const lot = filters.find((f) => f.filterType === "LOT_SIZE");
      const cost = filters.find(
        (f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL",
      );
      check(lot, "Missing Binance lot size");
      return {
        ...b,
        step: String(lot.stepSize),
        min: String(lot.minQty),
        minCost: String(cost?.minNotional ?? 0),
      };
    }
    case "bybit": {
      const c = sdk.bybit();
      const [{ result: b }, { result: m }] = await Promise.all([
        c.getOrderbook({ symbol, category: "spot", limit: 20 }),
        c.getInstrumentsInfo({ category: "spot", symbol }),
      ]);
      const lot = m.list[0].lotSizeFilter;
      return {
        bids: b.b,
        asks: b.a,
        step: lot.basePrecision,
        minCost: lot.minOrderAmt,
      };
    }
    case "okx": {
      const c = sdk.okx();
      const [[b], [m]] = await Promise.all([
        c.getOrderBook({ instId: symbol, sz: "20" }),
        c.getInstruments({ instType: "SPOT", instId: symbol }),
      ]);
      return { ...b, step: m.lotSz, min: m.minSz };
    }
    case "bitget": {
      const c = sdk.bitget();
      const [
        { data: b },
        {
          data: [m],
        },
      ] = await Promise.all([
        c.getSpotOrderBookDepth({ symbol, limit: "20" }),
        c.getSpotSymbolInfo({ symbol }),
      ]);
      return {
        ...b,
        step: increment(m.quantityPrecision),
        min: m.minTradeAmount,
        minCost: pair.endsWith("/USDT") ? m.minTradeUSDT : undefined,
      };
    }
  }
}
