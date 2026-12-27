/**
 * GENIE'S CONNECTION TO THE TOOLS
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Db } from "../db/index.js";
import { issueToken, revokeToken } from "../services/users.js";

let selfUrl = "";
export const setSelfUrl = (url: string): void => { selfUrl = url; };

export interface Outcome { ok: boolean; data: any; code?: string; message?: string }
// What a brain can do: call a tool, read a resource, list the tools.
export interface Tools {
  call(name: string, args: Record<string, unknown>): Promise<Outcome>;
  read(uri: string): Promise<any>;
  list(): Promise<Array<{ name: string; description?: string; inputSchema: any }>>;
}

/**
 * Genie is an ordinary MCP client of Twiggy's own server: real HTTP, real bearer token, the same eight tools
 * an outside assistant gets. There is no private back door, so a rule that holds for Claude holds for Genie.
 */
export async function withMcp<T>(db: Db, userId: string, run: (tools: Tools) => Promise<T>): Promise<T> {
  if (!selfUrl) throw new Error("setSelfUrl must be called once the server is listening");
  // A token just for this turn. It is deleted at the end.
  const token = await issueToken(db, userId, "agent", 600, "genie turn");
  const client = new Client({ name: "genie", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(selfUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  try {
    await client.connect(transport as any);
    return await run({
      call: async (name, args) => {
        const r: any = await client.callTool({ name, arguments: args });
        const text = r.content?.[0]?.text ?? "";
        // Success gives the data. A refusal gives the code and the reason.
        if (!r.isError) return { ok: true, data: r.structuredContent ?? JSON.parse(text) };
        try {
          const e = JSON.parse(text);
          return { ok: false, data: e, code: e.code, message: e.message };
        } catch {
          return { ok: false, data: null, code: "VALIDATION", message: text }; // the SDK's own schema errors are plain text
        }
      },
      read: async (uri) => JSON.parse(((await client.readResource({ uri })).contents[0] as any).text),
      list: async () => (await client.listTools()).tools as any,
    });
  } finally {
    await client.close().catch(() => {});
    await revokeToken(db, token);
  }
}
