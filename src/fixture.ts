import { exchanges, type Exchange } from "./clients.js";
import { hour, type Book } from "./domain.js";
const end = Date.UTC(2026, 0, 1);
function base(pair: string) {
  return pair.startsWith("BTC/") || pair.startsWith("UBTC/") ? 60000 : 3000;
}
export async function candles(e: Exchange, pair: string, lookback: number) {
  const scale = base(pair);
  const phase = exchanges.indexOf(e) / 10;
  return Array.from({ length: lookback + 1 }, (_, i) => {
    const t = i - lookback;
    const common = 0.02 * Math.sin(t * 0.38) + 0.01 * Math.cos(t * 0.17);
    return {
      time: end + (t - 1) * hour,
      close:
        scale *
        Math.exp(
          (scale === 60000 ? 1 : 1.35) * common +
            0.003 * Math.sin(t * 1.1 + phase + scale / 3000),
        ),
    };
  });
}
export async function book(e: Exchange, pair: string): Promise<Book> {
  const mid = base(pair),
    tick = (mid * (1 + exchanges.indexOf(e))) / 10000;
  const side = (sign: number) =>
    [1, 2, 3].map((n) => [
      (mid + sign * tick * n).toFixed(2),
      String((1000 * n) / mid),
    ]);
  return {
    bids: side(-1),
    asks: side(1),
    step: "0.000001",
    asset: e === "hyperliquid" ? (mid === 60000 ? 10001 : 10002) : undefined,
  };
}
