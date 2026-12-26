# multi-exchange-hedge-ratio-mcp

Estimate a spot hedge from two price histories, compare order books and preview both limit orders. The TypeScript ESM library and MCP server use the same engine. Public data needs no API keys. Orders and cancellations default to dry runs.

> **Hyperliquid referral and 0.1% builder fee**
> On the first trading action, including cancellation, the SDK attempts to set the `SIEBLY` referral. It can automatically request **0.1% builder fee approval** in the background when given a main-wallet key. API wallets cannot grant that approval. Once the SDK confirms approval it includes the builder code on orders. Applicable fills can incur the fee. Read the [SDK disclosure](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) and [Hyperliquid builder rules](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes) before enabling trading.

## Install and run

Use Node.js 22.13+ and npm. For the npm release, install the library or launch the server directly.

```sh
npm install multi-exchange-hedge-ratio-mcp@0.1.0
npx -y multi-exchange-hedge-ratio-mcp@0.1.0 --help
npx -y multi-exchange-hedge-ratio-mcp@0.1.0 --fixture
```

The last command waits for MCP messages on stdin. Remove `--fixture` for current keyless market data. Before publication, install from GitHub after the change lands on the default branch.

```sh
npm install github:LostInSpacexoxo/multi-exchange-hedge-ratio-mcp
npx multi-exchange-hedge-ratio-mcp --fixture
```

From a source checkout, run `npm ci && npm run build`, then `node dist/cli.js --fixture`.

## Try an offline hedge

Run this in a project with the package installed or in the built checkout.

```sh
node --input-type=module <<'JS'
import { createService } from 'multi-exchange-hedge-ratio-mcp'
const service = createService({ fixture: true })
const args = {
  targetExchange: 'gateio', targetSymbol: 'ETH/USDT',
  hedgeExchange: 'binance', hedgeSymbol: 'BTC/USDT'
}
const a = await service.compute_hedge_ratio(args)
const plan = await service.plan_two_leg_hedge({ ...args, targetNotional: 50 })
console.log(JSON.stringify({
  beta: a.beta, correlation: a.correlation, rSquared: a.rSquared,
  varianceReductionPct: a.varianceReductionPct,
  legs: plan.legs.map(({ side, price, size }) => ({ side, price, size }))
}, null, 2))
service.close()
JS
```

**Fixture output** from the example above, using synthetic hourly prices and books.

```json
{
  "beta": 1.2606293966380206,
  "correlation": 0.9670808061414405,
  "rSquared": 0.9352452856071785,
  "varianceReductionPct": 93.52452856071785,
  "legs": [
    {
      "side": "buy",
      "price": "3000.3",
      "size": "0.016665"
    },
    {
      "side": "sell",
      "price": "59958",
      "size": "0.001051"
    }
  ]
}
```

## MCP clients

These configurations use stdio and public data with live trading disabled. Append `"--fixture"` to the argument array for offline use.

### Claude Code

```sh
claude mcp add --transport stdio hedge -- npx -y multi-exchange-hedge-ratio-mcp@0.1.0
```

### Claude Desktop and Cursor

Merge into Claude Desktop's `claude_desktop_config.json` or Cursor's `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "hedge": {
      "command": "npx",
      "args": ["-y", "multi-exchange-hedge-ratio-mcp@0.1.0"]
    }
  }
}
```

### Codex

Add to `~/.codex/config.toml`.

```toml
[mcp_servers.hedge]
command = "npx"
args = ["-y", "multi-exchange-hedge-ratio-mcp@0.1.0"]
```

### Streamable HTTP

```sh
npx -y multi-exchange-hedge-ratio-mcp@0.1.0 --transport http --port 3000 --fixture
```

Point the client at `http://127.0.0.1:3000/mcp`. The [stateless HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) accepts POST and returns JSON. It has no separate SSE stream. Check readiness in a second terminal.

```sh
curl -fsS http://127.0.0.1:3000/health
```

Set `MCP_BEARER_TOKEN` to require an Authorization header with the Bearer scheme on both routes. A token is mandatory for a non-loopback `--host`. Use a private network and TLS termination for remote access. The server rejects cross-origin browser requests. All callers share credentials, journal and session limits. Only grant access to trusted clients. Diagnostics go to stderr.

## Tools and library

`createService()` exposes each tool by its MCP name. The package also exports `analyze`, `priceLeg`, `schemas`, `exchanges`, `createServer` and TypeScript types including `Arguments<'compute_hedge_ratio'>`, `Candle`, `Book` and `Exchange`. Tool results are JSON in text content. Unknown arguments are rejected. Never supply credentials to a tool.

| Tool | Inputs and behavior |
| --- | --- |
| `list_exchanges` | Pass `{}` for venue IDs, spot capabilities, data mode, required variable names and credential presence. Presence does not verify permissions. |
| `compute_hedge_ratio` | Use the four fields in `args` above. Optional `lookback` defaults to 96 hourly returns and `window` to 24 aligned observations. Both accept 3–290. |
| `compare_hedge_venues` | Supply `targetSymbol`, `hedgeSymbol` and `targetNotional`. Optional `exchanges` selects venues. The default compares equal amounts on opposite sides. Override with `targetSide`, `hedgeSide` or `hedgeNotional`. Each leg has ranked quotes and isolated errors. |
| `plan_two_leg_hedge` | Add `targetNotional` in quote units to the regression inputs. Optional `targetSide` defaults to `buy`. `maxCostBps` limits each leg's worst price distance from midpoint, default 50, maximum 500. Returns prices, quantities, SDK methods and arguments. |
| `execute_two_leg_hedge` | Same inputs as planning. Defaults to preview. `confirmLive: true` requests a fresh calculation and sequential submission under the gates below. |
| `cancel_owned_orders` | Pass `{}` to preview all recorded open orders. Optional `refs` selects local UUIDs from that preview. `confirmLive: true` requests cancellation. Omitting `refs` selects all owned open orders. |

Use uppercase `BASE/QUOTE` pairs with different bases and the same quote currency. Either venue can supply both legs. Hyperliquid uses native spot token names such as `UBTC/USDC`. Kraken maps BTC to XBT. The best bid and ask come from the same L2 snapshot used to estimate slippage.

### Reading the results

The engine takes consecutive closed hourly candles, computes log returns, then intersects return timestamps in UTC. Gaps are never bridged. Duplicate candles, flat returns, missing latest closes and insufficient aligned samples fail the calculation. The rolling series gives the ending candle's start time in Unix milliseconds, beta and Pearson correlation for each window.

For target returns y and hedge returns x, the OLS slope with an intercept is `Cov(y,x) / Var(x)`. The engine reports the intercept, correlation, R², hourly sample variances of y and y − βx, and the residual sample standard deviation multiplied by √8760. Variance reduction is `100 × (1 − hedgedVariance / unhedgedVariance)`. These in-sample estimates exclude costs and can change over time.

The hedge uses `abs(beta) × targetNotional`. Positive beta reverses the side and negative beta keeps the same side. Spot sells require inventory. Quantities round down to venue increments. A buy sizes at the limit and a sell at the best bid. The planner walks depth to estimate volume-weighted average price (VWAP). It reports spread relative to midpoint and slippage relative to the best price on that side. Rankings favor lower VWAP cost from midpoint, then greater displayed quote depth. Fees, balances and fill probability are outside these estimates.

## Execution safeguards

**Orders can fill separately.** An accepted order can rest, fill partially or fill before the other leg fails. Verify venue state before retrying. There is no automatic unwind or retry.

1. Review the dry run and set credentials only in the server environment. Use dedicated accounts with the minimum permissions required. Keep one stable journal per set of accounts.
2. Start with `npx -y multi-exchange-hedge-ratio-mcp@0.1.0 --live` or create the library service with `{ live: true }`. Fixture mode refuses live operation. The server refuses SDK HTTP tracing that could expose headers.
3. Explicitly set `confirmLive` to the JSON boolean `true` for each action. Both venues must have credentials before submission. Live trading accepts USD, USDC or USDT quotes. Limits aggregate these units one for one, without FX conversion.

| Environment variable | Default | Scope |
| --- | ---: | --- |
| `MAX_ORDER_NOTIONAL` | 100 | Each requested leg |
| `MAX_SESSION_NOTIONAL` | 500 | Gross requested amount per service instance |
| `MAX_DAILY_NOTIONAL` | 1000 | Gross requested amount per journal per UTC day |
| `MAX_OPEN_ORDERS` | 4 | Pending and acknowledged orders in the journal |

Caps accept positive integers up to 1 billion. Both legs reserve capacity atomically in SQLite before submission, rounding each budget up to cents. The default journal is `~/.hedge-ratio/orders.sqlite`. Set `HEDGE_JOURNAL` to choose another persistent local file. Protect this file from modification. Cancellation uses stored venue, symbol and ID only. It releases the open slot on a successful cancellation response and preserves spent budget. Exchange acknowledgements can precede final settlement.

Check `fullyAcknowledged` and each leg's `status`. A timeout or missing ID leaves an uncertain reservation. Submission stops on failure or stale quotes. The journal conservatively counts filled orders until reconciled and does not poll fills. Uncertain orders without IDs cannot be cancelled by this tool. Reconcile such entries against venue records offline before adjusting the journal. Orders outside the journal are outside its limits.

### Environment and SDKs

The Siebly SDKs are easy to use because they provide typed requests and responses, handle venue signing and add their broker identifiers. Their WebSocket clients also provide reconnect support. This server uses their REST clients. Plan payloads are the SDK input objects before signing and automatic attribution. IDs generated for a fresh plan change on execution. The HTX account field uses a placeholder in previews. No telemetry or postinstall scripts are included in this package.

For each venue except Hyperliquid use the uppercase venue ID followed by `_API_KEY` and `_API_SECRET`, for example `GATEIO_API_KEY` and `GATEIO_API_SECRET`. The table lists special requirements.

| Venue | npm | GitHub | Extra settings |
| --- | --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [source](https://github.com/sieblyio/gateio-api) | — |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [source](https://github.com/sieblyio/kucoin-api) | `KUCOIN_PASSPHRASE` |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [source](https://github.com/sieblyio/coinbase-api) | CDP key name and PEM private key |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [source](https://github.com/sieblyio/hyperliquid-api) | Only `HYPERLIQUID_PRIVATE_KEY`. See fee notice above. |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [source](https://github.com/sieblyio/kraken-api) | — |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [source](https://github.com/sieblyio/htx-api) | `HTX_ACCOUNT_ID` |
| binance | [binance](https://www.npmjs.com/package/binance) | [source](https://github.com/sieblyio/binance) | — |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [source](https://github.com/sieblyio/bybit-api) | — |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [source](https://github.com/sieblyio/okx-api) | `OKX_PASSPHRASE` |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [source](https://github.com/sieblyio/bitget-api) | `BITGET_PASSPHRASE` |

## Verification

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests mock SDK network calls with ephemeral signing inputs and exercise both real MCP transports. Package verification packs, scans and installs a temporary tarball. For an explicitly authorized public-network check, `RUN_LIVE_TESTS=1 npm run test:live` runs both transport tests and checks public candles and depth on all ten venues with no exchange credentials or orders. The command fails without opt-in or if a venue fails.

[MIT license](LICENSE)
