import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type Content = CallToolResult["content"][number];

export function textResult(text: string | object, images: string[] = []): CallToolResult {
  const content: Content[] = [{ type: "text", text: typeof text === "string" ? text : JSON.stringify(text, null, 2) }];
  for (const img of images) {
    if (!fs.existsSync(img)) continue;
    const mimeType = img.toLowerCase().endsWith(".jpg") || img.toLowerCase().endsWith(".jpeg") ? "image/jpeg" : "image/png";
    content.push({ type: "image", data: fs.readFileSync(img).toString("base64"), mimeType });
  }
  return { content };
}

export function errorResult(e: unknown): CallToolResult {
  const msg = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text", text: `ERROR: ${msg}` }], isError: true };
}

/** Wraps a handler so thrown errors become MCP tool errors the model can read. */
export function safe<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (e) {
      return errorResult(e);
    }
  };
}

export function createServer(name: string, instructions: string): McpServer {
  return new McpServer({ name, version: "0.6.0" }, { instructions });
}

export async function start(server: McpServer): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
