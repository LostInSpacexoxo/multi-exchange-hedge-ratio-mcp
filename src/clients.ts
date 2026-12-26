import { check } from "./domain.js";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as Hyper } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as HTX } from "@siebly/htx-api";
import { MainClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient as OKX } from "okx-api";
import { RestClientV2 } from "bitget-api";

export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export function required(e: Exchange) {
  const prefix = e.toUpperCase() + "_";
  const names =
    e === "hyperliquid" ? ["PRIVATE_KEY"] : ["API_KEY", "API_SECRET"];
  if (e === "htx") names.push("ACCOUNT_ID");
  if (["kucoin", "okx", "bitget"].includes(e)) names.push("PASSPHRASE");
  return names.map((n) => prefix + n);
}
export function configured(e: Exchange) {
  return required(e).every((name) => !!process.env[name]?.trim());
}
// Keep SDK serialization and signing intact. Reject redirects on authenticated requests.
const transport = {
  customFetchFn: (url: string, init: RequestInit) =>
    fetch(url, {
      ...init,
      signal: AbortSignal.any([
        AbortSignal.timeout(12000),
        ...(init.signal ? [init.signal] : []),
      ]),
      redirect: "error",
    }),
};
// These SDK flags are read at import time and include headers in diagnostics.
const tracing = [
  "GATE",
  "KUCOIN",
  "CB",
  "HTX",
  "KRAKEN",
  "BYBIT",
  "BITGET",
].some((prefix) => process.env[prefix + "TRACE"]);
export function clients(authenticated = false) {
  check(!tracing, "Unset SDK HTTP trace flags before starting");
  function options(e: Exchange) {
    const [key, secret] = required(e).map((name) =>
      authenticated ? process.env[name] : undefined,
    );
    return { apiKey: key, apiSecret: secret };
  }
  const cb = options("coinbase");
  const binance = options("binance");
  const bybit = options("bybit");
  return {
    gateio: () => new Gate({ ...transport, ...options("gateio") }),
    kucoin: () =>
      new Kucoin({
        ...transport,
        ...options("kucoin"),
        apiPassphrase: authenticated
          ? process.env.KUCOIN_PASSPHRASE
          : undefined,
      }),
    coinbase: () =>
      new CBAdvancedTradeClient({
        ...transport,
        cdpApiKey:
          cb.apiKey && cb.apiSecret
            ? {
                name: cb.apiKey,
                privateKey: cb.apiSecret.replaceAll("\\n", "\n"),
              }
            : undefined,
      }),
    hyperliquid: () =>
      new Hyper({ ...transport, privateKey: options("hyperliquid").apiKey }),
    kraken: () => new Kraken({ ...transport, ...options("kraken") }),
    htx: () => new HTX({ ...transport, ...options("htx") }),
    binance: () =>
      new MainClient({
        ...transport,
        api_key: binance.apiKey,
        api_secret: binance.apiSecret,
        disableTimeSync: true,
      }),
    bybit: () =>
      new RestClientV5({
        ...transport,
        key: bybit.apiKey,
        secret: bybit.apiSecret,
      }),
    okx: () =>
      new OKX({
        ...transport,
        ...options("okx"),
        apiPass: authenticated ? process.env.OKX_PASSPHRASE : undefined,
      }),
    bitget: () =>
      new RestClientV2({
        ...transport,
        ...options("bitget"),
        apiPass: authenticated ? process.env.BITGET_PASSPHRASE : undefined,
      }),
  };
}
export function nativeSymbol(e: Exchange, symbol: string) {
  switch (e) {
    case "gateio":
      return symbol.replace("/", "_");
    case "kucoin":
    case "coinbase":
    case "okx":
      return symbol.replace("/", "-");
    case "kraken":
      return symbol.replace(/^BTC\//, "XBT/").replace("/", "");
    case "htx":
      return symbol.replace("/", "").toLowerCase();
    case "hyperliquid":
      return symbol;
    default:
      return symbol.replace("/", "");
  }
}
