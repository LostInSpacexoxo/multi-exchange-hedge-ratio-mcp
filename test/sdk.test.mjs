import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { trader } from "../dist/orders.js";
import { exchanges, required } from "../dist/clients.js";

const id = "12345";
function reply(exchange, body, cancel) {
  switch (exchange) {
    case "gateio":
      return { id };
    case "kucoin":
      return { code: "200000", data: { orderId: id } };
    case "coinbase":
      return {
        success: true,
        success_response: { order_id: id },
        results: [{ success: true, order_id: id }],
      };
    case "hyperliquid":
      if (body.type === "userRole") return { role: "user" };
      if (body.type === "maxBuilderFee") return 100;
      return {
        status: "ok",
        response: {
          type: body.action.type,
          data: { statuses: [cancel ? "success" : { resting: { oid: +id } }] },
        },
      };
    case "kraken":
      return { error: [], result: { txid: [id], count: 1 } };
    case "htx":
      return { status: "ok", data: id };
    case "binance":
      return { orderId: +id };
    case "bybit":
      return { retCode: 0, result: { orderId: id } };
    case "okx":
      return { code: "0", msg: "", data: [{ sCode: "0", ordId: id }] };
    case "bitget":
      return { code: "00000", data: { orderId: id } };
  }
}
function verify(e, requests) {
  const {
    headers: h,
    body: b,
    url,
  } = requests.find(
    (r) => e !== "hyperliquid" || r.body.action?.type === "order",
  );
  switch (e) {
    case "gateio":
      assert.equal(h.get("x-gate-channel-id"), "gateapinode");
      assert.ok(h.has("sign"));
      break;
    case "kucoin":
      assert.equal(h.get("kc-api-partner"), "NODESDK");
      assert.ok(h.has("kc-api-partner-sign") && h.has("kc-api-sign"));
      break;
    case "coinbase":
      assert.match(b.client_order_id, /^cbnode/);
      assert.ok(h.has("authorization"));
      break;
    case "hyperliquid":
      assert.deepEqual(b.action.builder, {
        b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
        f: 100,
      });
      assert.ok(
        b.signature &&
          requests.some(
            (r) =>
              r.body.action?.type === "setReferrer" &&
              r.body.action.code === "SIEBLY",
          ),
      );
      break;
    case "kraken":
      assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
      assert.ok(h.has("api-sign"));
      break;
    case "htx":
      assert.equal(b.channel_code, "AA8568bd0c");
      assert.ok(url.searchParams.has("Signature"));
      break;
    case "binance":
      assert.match(
        b.newClientOrderId ?? url.searchParams.get("newClientOrderId"),
        /^x-C5MUFJUJ/,
      );
      assert.ok(b.signature || url.searchParams.has("signature"));
      break;
    case "bybit":
      assert.equal(h.get("x-referer"), "bybitapinode");
      assert.ok(h.has("x-bapi-sign"));
      break;
    case "okx":
      assert.equal(b.tag, "159881cb7207BCDE");
      assert.ok(h.has("ok-access-sign"));
      break;
    case "bitget":
      assert.equal(h.get("x-channel-api-code"), "hbnni");
      assert.ok(h.has("access-sign"));
      break;
  }
}
for (const exchange of exchanges)
  test("signed SDK limit order and cancel " + exchange, async (t) => {
    for (const name of required(exchange))
      process.env[name] = randomBytes(32).toString("base64");
    if (exchange === "coinbase")
      process.env.COINBASE_API_SECRET = generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      }).privateKey.export({ format: "pem", type: "sec1" });
    if (exchange === "hyperliquid")
      process.env.HYPERLIQUID_PRIVATE_KEY =
        "0x" + randomBytes(32).toString("hex");
    const requests = [];
    let cancel = false;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      const body = init.body?.startsWith("{")
        ? JSON.parse(init.body)
        : Object.fromEntries(new URLSearchParams(init.body));
      requests.push({
        url: new URL(url),
        body,
        headers: new Headers(init.headers),
      });
      return Response.json(reply(exchange, body, cancel));
    });
    const c = trader(true);
    const order = {
      exchange,
      symbol: "BTC/USDT",
      side: "buy",
      size: "0.01",
      price: "1000",
      asset: 10001,
    };
    const orderId = await c.prepare(order).submit();
    assert.equal(orderId, id);
    verify(exchange, requests);
    cancel = true;
    assert.equal(await c.cancel({ ...order, orderId }), true);
  });
