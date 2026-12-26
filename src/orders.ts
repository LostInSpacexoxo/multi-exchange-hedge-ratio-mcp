import { randomUUID } from "node:crypto";
import { clients, nativeSymbol, type Exchange } from "./clients.js";
import { check, type Side } from "./domain.js";

export interface Order {
  exchange: Exchange;
  symbol: string;
  asset?: number;
  side: Side;
  price: string;
  size: string;
}
export type Owned = Pick<Order, "exchange" | "symbol" | "asset"> & {
  orderId: string;
};
function once<T>(factory: () => T) {
  let instance: T;
  return () => (instance ??= factory());
}
export function trader(live = false) {
  const sdk = clients(live);
  // Reuse signed clients for nonce, approval and referral state.
  const gate = once(sdk.gateio),
    kucoin = once(sdk.kucoin),
    coinbase = once(sdk.coinbase),
    hyper = once(sdk.hyperliquid),
    kraken = once(sdk.kraken),
    htx = once(sdk.htx),
    binance = once(sdk.binance),
    bybit = once(sdk.bybit),
    okx = once(sdk.okx),
    bitget = once(sdk.bitget);
  function prepare({
    exchange: e,
    symbol: pair,
    side,
    size,
    price,
    asset,
  }: Order) {
    // Initialize both authenticated clients during preparation, before either submission.
    if (live)
      ({
        gateio: gate,
        kucoin,
        coinbase,
        hyperliquid: hyper,
        kraken,
        htx,
        binance,
        bybit,
        okx,
        bitget,
      })[e]();
    const symbol = nativeSymbol(e, pair);
    const buy = side === "buy";
    function request<P extends object>(
      method: string,
      payload: P,
      send: (p: P) => Promise<string | number | undefined>,
    ) {
      return {
        method,
        payload,
        async submit() {
          check(live, "Live trading disabled");
          const id = await send(structuredClone(payload));
          check(
            (typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) ||
              (typeof id === "number" && Number.isSafeInteger(id) && id > 0),
            "Missing order ID",
          );
          return String(id);
        },
      };
    }
    switch (e) {
      case "gateio":
        return request(
          "submitSpotOrder",
          {
            currency_pair: symbol,
            side,
            amount: size,
            price,
            type: "limit",
            account: "spot",
          } as const,
          async (p) => (await gate().submitSpotOrder(p)).id,
        );
      case "kucoin":
        return request(
          "submitHFOrder",
          {
            symbol,
            side,
            size,
            price,
            type: "limit",
            clientOid: randomUUID(),
          } as const,
          async (p) => (await kucoin().submitHFOrder(p)).data.orderId,
        );
      case "coinbase": {
        const c = coinbase();
        return request(
          "submitOrder",
          {
            product_id: symbol,
            client_order_id: c.generateNewOrderId(),
            side: buy ? "BUY" : "SELL",
            order_configuration: {
              limit_limit_gtc: {
                base_size: size,
                limit_price: price,
                post_only: false,
              },
            },
          } as const,
          async (p) => {
            const r = await c.submitOrder(p);
            return r.success ? r.success_response?.order_id : undefined;
          },
        );
      }
      case "hyperliquid": {
        check(asset !== undefined && asset >= 10000, "Missing spot asset");
        return request(
          "submitOrder",
          {
            orders: [
              {
                a: asset,
                b: buy,
                p: price,
                s: size,
                r: false,
                t: { limit: { tif: "Gtc" as const } },
              },
            ],
          },
          async (p) => {
            const r = await hyper().submitOrder(p);
            if (r.status !== "ok") return;
            const status = r.response.data.statuses[0];
            if ("resting" in status) return status.resting.oid;
            if ("filled" in status) return status.filled.oid;
          },
        );
      }
      case "kraken":
        return request(
          "submitOrder",
          {
            pair: symbol,
            type: side,
            ordertype: "limit",
            volume: size,
            price,
          } as const,
          async (p) => (await kraken().submitOrder(p)).result.txid?.[0],
        );
      case "htx":
        return request(
          "submitOrder",
          {
            "account-id": live
              ? process.env.HTX_ACCOUNT_ID!
              : "<HTX_ACCOUNT_ID>",
            symbol,
            type: buy ? "buy-limit" : "sell-limit",
            amount: size,
            price,
          } as const,
          async (p) => (await htx().submitOrder(p)).data,
        );
      case "binance": {
        const c = binance();
        return request(
          "submitNewOrder",
          {
            symbol,
            side: buy ? "BUY" : "SELL",
            type: "LIMIT",
            timeInForce: "GTC",
            quantity: size,
            price,
            newClientOrderId: c.generateNewOrderId(),
          } as const,
          async (p) => (await c.submitNewOrder(p)).orderId,
        );
      }
      case "bybit":
        return request(
          "submitOrder",
          {
            category: "spot",
            symbol,
            side: buy ? "Buy" : "Sell",
            orderType: "Limit",
            qty: size,
            price,
          } as const,
          async (p) => {
            const r = await bybit().submitOrder(p);
            if (r.retCode === 0) return r.result.orderId;
          },
        );
      case "okx":
        return request(
          "submitOrder",
          {
            instId: symbol,
            tdMode: "cash",
            side,
            ordType: "limit",
            sz: size,
            px: price,
          } as const,
          async (p) => {
            const [r] = await okx().submitOrder(p);
            if (r.sCode === "0") return r.ordId;
          },
        );
      case "bitget":
        return request(
          "spotSubmitOrder",
          {
            symbol,
            side,
            orderType: "limit",
            force: "gtc",
            size,
            price,
          } as const,
          async (p) => (await bitget().spotSubmitOrder(p)).data.orderId,
        );
    }
  }
  async function cancel({
    exchange: e,
    symbol: pair,
    orderId,
    asset,
  }: Owned): Promise<boolean> {
    check(live, "Live trading disabled");
    const symbol = nativeSymbol(e, pair);
    switch (e) {
      case "gateio":
        return (
          (
            await gate().cancelSpotOrder({
              order_id: orderId,
              currency_pair: symbol,
            })
          ).id === orderId
        );
      case "kucoin":
        return (
          (await kucoin().cancelHFOrder({ orderId, symbol })).data.orderId ===
          orderId
        );
      case "coinbase":
        return (
          await coinbase().cancelOrders({ order_ids: [orderId] })
        ).results.some((r) => r.success && r.order_id === orderId);
      case "hyperliquid": {
        check(
          asset !== undefined && Number.isSafeInteger(+orderId),
          "Invalid journal entry",
        );
        const r = await hyper().cancelOrders({
          cancels: [{ a: asset, o: +orderId }],
        });
        return r.status === "ok" && r.response.data.statuses[0] === "success";
      }
      case "kraken":
        return (
          (await kraken().cancelOrder({ txid: orderId })).result.count === 1
        );
      case "htx":
        return (await htx().cancelOrderById({ orderId })).data === orderId;
      case "binance":
        return (
          String((await binance().cancelOrder({ orderId, symbol })).orderId) ===
          orderId
        );
      case "bybit": {
        const r = await bybit().cancelOrder({
          category: "spot",
          symbol,
          orderId,
        });
        return r.retCode === 0 && r.result.orderId === orderId;
      }
      case "okx": {
        const [r] = await okx().cancelOrder({ instId: symbol, ordId: orderId });
        return r.sCode === "0" && r.ordId === orderId;
      }
      case "bitget":
        return (
          (await bitget().spotCancelOrder({ symbol, orderId })).data.orderId ===
          orderId
        );
    }
  }
  return { prepare, cancel };
}
