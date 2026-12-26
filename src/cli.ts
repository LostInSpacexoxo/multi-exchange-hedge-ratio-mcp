#!/usr/bin/env node
import { parseArgs } from "node:util";
import { timingSafeEqual } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import type { ErrorRequestHandler } from "express";
import { createServer, identity } from "./server.js";
import { createService, safeMessage } from "./service.js";
import { check } from "./domain.js";

const notice =
  "Hyperliquid SDK attempts SIEBLY referral and may automatically approve a 0.1% builder fee with a main wallet. Approved orders can incur this fee.";
async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
      live: { type: "boolean" },
      fixture: { type: "boolean" },
      transport: { type: "string", default: "stdio" },
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "3000" },
    },
  });
  if (values.help) {
    console.log(`${identity.name} ${identity.version}
Usage: ${identity.name} [--fixture | --live] [--transport stdio|http] [--host HOST] [--port PORT]
Default: keyless public data, dry runs only, stdio.
HTTP: POST /mcp and GET /health. Set MCP_BEARER_TOKEN off loopback.
--fixture    Offline deterministic prices
--live       Allow confirmed live orders and cancellations
${notice}`);
    return;
  }
  if (values.version) {
    console.log(identity.version);
    return;
  }
  const { host, transport, live, fixture } = values;
  check(
    transport === "stdio" || transport === "http",
    "Expected stdio or http",
  );
  if (live) console.error(notice);
  const service = createService({ live, fixture });
  if (transport === "stdio") {
    const server = createServer(service);
    await server.connect(new StdioServerTransport());
    const stop = async () => {
      await server.close();
      service.close();
    };
    process.stdin.once("end", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }
  const port = Number(values.port);
  check(Number.isInteger(port) && port >= 0 && port <= 65535, "Invalid port");
  const token = process.env.MCP_BEARER_TOKEN?.trim();
  check(
    token || ["127.0.0.1", "localhost", "::1"].includes(host),
    "Set MCP_BEARER_TOKEN off loopback",
  );
  const app = createMcpExpressApp({ host });
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (
      req.headers.origin &&
      req.headers.origin !== `http://${req.headers.host}`
    ) {
      res.sendStatus(403);
      return;
    }
    if (token) {
      const expected = Buffer.from("Bearer " + token);
      const actual = Buffer.from(req.headers.authorization ?? "");
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(expected, actual)
      ) {
        res.sendStatus(401);
        return;
      }
    }
    next();
  });
  app.get("/health", (_req, res) => {
    res.json({ ok: true, version: identity.version });
  });
  app.post("/mcp", async (req, res) => {
    const server = createServer(service);
    const http = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => void server.close());
    await server.connect(http);
    await http.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_req, res) => {
    res.set("Allow", "POST").sendStatus(405);
  });
  const onError: ErrorRequestHandler = (_err, _req, res, next) => {
    if (res.headersSent) {
      next();
      return;
    }
    res
      .status(400)
      .json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid request" },
      });
  };
  app.use(onError);
  const listener = app.listen(port, host, () => {
    const address = listener.address();
    if (address && typeof address === "object")
      console.error("Listening on port " + address.port);
  });
  listener.once("error", () => {
    console.error("HTTP listen failed");
    process.exitCode = 1;
  });
  const stop = () => listener.close(() => service.close());
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch((error) => {
  console.error(safeMessage(error));
  process.exitCode = 1;
});
