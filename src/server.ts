import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createService, safeMessage, schemas, type Tool } from "./service.js";
export const identity = {
  name: "multi-exchange-hedge-ratio-mcp",
  version: "0.1.0",
};
const descriptions: Record<Tool, string> = {
  list_exchanges:
    "List spot venues, keyless capabilities and whether required environment variables are set.",
  compute_hedge_ratio:
    "Fit target on hedge using aligned closed hourly log returns. Specify BASE/QUOTE pairs with a common quote and a rolling window in hours.",
  compare_hedge_venues:
    "Rank books by estimated VWAP cost from midpoint and depth. Defaults to equal notionals and opposite sides.",
  plan_two_leg_hedge:
    "Preview beta-sized spot limit orders including SDK arguments, depth and spread. No orders sent.",
  execute_two_leg_hedge:
    "Recompute and preview two spot limits. With confirmLive and --live submits sequentially. Partial execution possible. Hyperliquid referral and 0.1% builder fee may apply.",
  cancel_owned_orders:
    "Preview journal orders or select local refs. With confirmLive and --live requests cancellation. Omitting refs selects all owned open orders.",
};
export function createServer(service: ReturnType<typeof createService>) {
  const server = new Server(identity, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (Object.keys(schemas) as Tool[]).map((name) => {
      const write =
        name === "execute_two_leg_hedge" || name === "cancel_owned_orders";
      return {
        name,
        description: descriptions[name],
        inputSchema: z.toJSONSchema(schemas[name], {
          io: "input",
          target: "draft-7",
        }) as { type: "object" },
        annotations: {
          readOnlyHint: !write,
          destructiveHint: write,
          idempotentHint: !write,
          openWorldHint: name !== "list_exchanges",
        },
      };
    }),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (!Object.hasOwn(schemas, params.name))
      throw new McpError(ErrorCode.InvalidParams, "Unknown tool");
    const name = params.name as Tool;
    const parsed = schemas[name].safeParse(params.arguments ?? {});
    if (!parsed.success)
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid arguments. Check required fields, symbol format and allowed ranges.",
      );
    try {
      // The method and validated schema share the same key.
      const result = await service[name](parsed.data as never);
      const failed =
        ("fullyAcknowledged" in result && !result.fullyAcknowledged) ||
        ("orders" in result &&
          result.orders.some((r) => "accepted" in r && !r.accepted));
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        isError: failed,
      };
    } catch (error) {
      return {
        content: [{ type: "text" as const, text: safeMessage(error) }],
        isError: true,
      };
    }
  });
  return server;
}
