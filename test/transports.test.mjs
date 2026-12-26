import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

for (const transport of ["stdio", "http"])
  test(transport + " JSON-RPC lifecycle", { timeout: 15000 }, async (t) => {
    const token = randomUUID();
    const child = spawn(
      process.execPath,
      ["dist/cli.js", "--fixture", "--transport", transport, "--port", "0"],
      { env: { MCP_BEARER_TOKEN: token } },
    );
    const exited = once(child, "exit");
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    const reader = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    let url;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + token,
    };
    if (transport === "http") {
      const [line] = await once(child.stderr, "data");
      url = "http://127.0.0.1:" + String(line).match(/port (\d+)/)[1];
      assert.equal((await fetch(url + "/health")).status, 401);
      assert.ok((await (await fetch(url + "/health", { headers })).json()).ok);
      assert.equal((await fetch(url + "/mcp", { method: "POST" })).status, 401);
      assert.equal(
        (
          await fetch(url + "/mcp", {
            headers: { ...headers, origin: "https://example.invalid" },
          })
        ).status,
        403,
      );
      assert.equal((await fetch(url + "/mcp", { headers })).status, 405);
    }
    let index = 0;
    async function rpc(method, params = {}, notification = false) {
      const id = notification ? undefined : ++index;
      const body = JSON.stringify({ jsonrpc: "2.0", method, params, id });
      let response;
      if (url) {
        const r = await fetch(url + "/mcp", { method: "POST", headers, body });
        if (notification) {
          assert.equal(r.status, 202);
          return;
        }
        response = await r.json();
      } else {
        child.stdin.write(body + "\n");
        if (notification) return;
        response = JSON.parse((await reader.next()).value);
      }
      assert.equal(response.id, id);
      assert.equal(response.jsonrpc, "2.0");
      return response;
    }
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assert.equal(init.result.serverInfo.version, "0.1.0");
    await rpc("notifications/initialized", {}, true);
    const { tools } = (await rpc("tools/list")).result;
    assert.equal(tools.length, 6);
    for (const tool of tools) {
      assert.equal(
        tool.annotations.readOnlyHint,
        !/^(execute|cancel)/.test(tool.name),
      );
      assert.equal(tool.inputSchema.additionalProperties, false);
    }
    const call = (name, args) => rpc("tools/call", { name, arguments: args });
    const parse = (r) => JSON.parse(r.result.content[0].text);
    assert.equal(parse(await call("list_exchanges", {})).exchanges.length, 10);
    const args = {
      targetExchange: "gateio",
      hedgeExchange: "binance",
      targetSymbol: "ETH/USDT",
      hedgeSymbol: "BTC/USDT",
    };
    const a = parse(await call("compute_hedge_ratio", args));
    assert.equal(a.observations, 96);
    assert.equal(a.rolling.length, 73);
    const plan = { ...args, targetNotional: 50 };
    assert.ok(parse(await call("execute_two_leg_hedge", plan)).dryRun);
    assert.equal(
      (await call("execute_two_leg_hedge", { ...plan, confirmLive: true }))
        .result.isError,
      true,
    );
    assert.equal(
      (await call("plan_two_leg_hedge", { ...plan, apiKey: null })).error.code,
      -32602,
    );
    assert.equal((await call("close", {})).error.code, -32602);
    assert.equal((await rpc("unknown")).error.code, -32601);
    if (url) child.kill("SIGTERM");
    else child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
  });
test("non-loopback requires bearer and live mode warns on stderr", () => {
  const r = spawnSync(
    process.execPath,
    ["dist/cli.js", "--transport", "http", "--host", "0.0.0.0", "--live"],
    { env: {}, encoding: "utf8", timeout: 4000 },
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /referral.*0\.1%/);
  assert.match(r.stderr, /MCP_BEARER_TOKEN/);
  assert.equal(r.stdout, "");
});
test("refuse SDK request tracing before any tool calls", () => {
  const r = spawnSync(process.execPath, ["dist/cli.js", "--live"], {
    env: { GATETRACE: "1" },
    encoding: "utf8",
    timeout: 4000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /trace flags/);
  assert.equal(r.stdout, "");
});
