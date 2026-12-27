/**
 * A PRETEND USER
 * Used by the evals, the random test and the unit tests. It uses only the public API, like a real user,
 * so it also works against the live website.
 */
// Everything that came back from one chat message.
export interface ChatResult {
  reply: string; tools: Array<{ tool: string; ok: boolean; args: any; summary: string }>; previews: any[]; orders: any[];
  summary: any; ms: number; error?: string;
}
export class EvalClient {
  private constructor(private readonly url: string, readonly token: string) {}
  // Makes a new test user with this diet, allergies, city and budget.
  static async create(url: string, profile: object): Promise<EvalClient> {
    const r = await fetch(`${url}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
    if (!r.ok) throw new Error(`eval token failed: ${r.status} ${await r.text()}`);
    return new EvalClient(url, ((await r.json()) as any).token);
  }
  // Calls any API address as this user.
  async api(method: string, path: string, body?: object): Promise<any> {
    const r = await fetch(`${this.url}/api${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` }, body: body && JSON.stringify(body) });
    return r.json();
  }
  // Sends one chat message and collects the whole reply.
  async say(message: string): Promise<ChatResult> {
    const started = performance.now();
    const r = await fetch(`${this.url}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` }, body: JSON.stringify({ message }) });
    if (!r.ok) throw new Error(`chat failed: ${r.status} ${await r.text()}`);
    const out: ChatResult = { reply: "", tools: [], previews: [], orders: [], summary: null, ms: 0 };
    for (const block of (await r.text()).split("\n\n")) {
      const event = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
      if (!event || !data) continue;
      const d = JSON.parse(data);
      if (event === "token") out.reply += d.text;
      if (event === "tool_end") out.tools.push(d);
      if (event === "preview") out.previews.push(d);
      if (event === "order") out.orders.push(d);
      if (event === "done") out.summary = d;
      if (event === "error") out.error = d.message;
    }
    out.ms = performance.now() - started;
    return out;
  }
}
