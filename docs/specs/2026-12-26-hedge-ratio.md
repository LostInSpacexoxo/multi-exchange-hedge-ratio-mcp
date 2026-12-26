# Hedge ratio server 0.1.0

## Goal

Expose cross-venue hedge analysis, execution planning and guarded spot limit orders through a typed ESM package and six MCP tools over stdio and Streamable HTTP.

## Decisions

- Use ten Siebly REST clients with their default attribution. Resolve exchange spot symbols, align closed hourly candles by time and use synchronous log returns. Compare executable book prices for a common quote currency. A spot sale requires inventory.
- Provide deterministic offline fixtures. Live submissions and cancellations require server opt-in, per-call confirmation and environment credentials. Reserve capacity durably before sending, retain uncertain submissions against caps and report partial results. Never automatically retry a trade.
- Serve HTTP locally by default. Require bearer authentication off loopback. Keep diagnostics off stdout.

## Acceptance criteria

All ten adapters supply candles, BBO and depth, plan SDK payloads and support owned cancellations. Analysis includes rolling estimates, fit, residual risk and variance reduction. Both transports support discovery, calls, errors and shutdown. Ship install instructions, attribution and fee disclosures, registry manifest and MIT license.

## Test plan

Exercise statistics, books, fixture mode, failures, caps and journal persistence offline. Inspect locally intercepted signed SDK requests on all ten venues. Run JSON-RPC tests over both transports in both suites. Gate public-only integration checks behind RUN_LIVE_TESTS=1 and verify refusal without it. Run typecheck, lint, build and clean tarball installation checks. Do not contact production during development.
