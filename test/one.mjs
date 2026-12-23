import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [server, tool, args, proj] = process.argv.slice(2);
const c = new Client({ name: "one", version: "1" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [`dist/servers/${server}.mjs`], env: { ...process.env, GAMEFORGE_PROJECT: proj } }));
const r = await c.callTool({ name: tool, arguments: JSON.parse(args) }, undefined, { timeout: 3600000 });
for (const x of r.content) console.log(x.type === "text" ? x.text : `[${x.type}]`);
await c.close();
