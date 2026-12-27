/** Try Genie from the terminal:  npm run talk -- '{"diet":"veg","city":"Pune"}' "paneer under 300" "make it two" "yes" */
import { startTestServer } from "./testServer.js";
import { EvalClient } from "./client.js";
const [profile = "{}", ...lines] = process.argv.slice(2);
const s = await startTestServer();
const c = await EvalClient.create(s.url, JSON.parse(profile));
for (const line of lines) {
  const r = await c.say(line);
  console.log(`you:   ${line}\ngenie: ${r.reply || r.error}\n       [${r.tools.map((t) => t.tool + (t.ok ? "" : "!")).join(" > ")}] ${r.summary?.decision ?? ""} ${r.summary?.reason ?? ""}`);
}
await s.close();
process.exit(0);
