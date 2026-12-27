/** Checks the AI settings in .env with one small call:  npm run check:ai */
import { config, llmEnabled } from "../src/config.js";

const { baseUrl, apiKey, model } = config.llm;
const stop = (text: string): never => { console.log(`\nNOT WORKING: ${text}`); process.exit(1); };

if (!llmEnabled()) stop("LLM_BASE_URL, LLM_MODEL and LLM_API_KEY are not all filled in. Open the file named .env in this folder. Genie uses its built-in brain until then.");
console.log(`Asking ${model} ...`);
const started = Date.now();
// Ask the model one small question that needs a tool.
const res = await fetch(`${baseUrl}/chat/completions`, {
  method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30_000),
  body: JSON.stringify({
    model, messages: [{ role: "user", content: "Find me a masala dosa. Use the tool." }], tool_choice: "auto",
    tools: [{ type: "function", function: { name: "search_restaurants", description: "Find dishes", parameters: { type: "object", properties: { query: { type: "string" } } } } }],
  }),
}).catch((err): never => stop(`could not reach ${baseUrl}. Check your internet connection. (${err.message})`));
const text = await res.text();
// Turn each kind of failure into plain advice.
if (res.status === 401 || res.status === 403 || /API key not valid/i.test(text)) stop("the key was refused. Copy it again from the provider, with no spaces before or after it.");
if (res.status === 404) stop(`the provider does not know the model "${model}". Check the spelling of LLM_MODEL.`);
if (res.status === 429) stop("the key works, but its limit is used up for now. Wait a minute. If it keeps happening, the daily limit is reached.");
if (!res.ok) stop(`the provider answered ${res.status}: ${text.slice(0, 300)}`);
const call = JSON.parse(text).choices?.[0]?.message?.tool_calls?.[0];
if (!call) stop("the model answered but did not use the tool. Pick a model that supports tool calling.");
console.log(`\nWORKING: ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)} seconds and can use tools (${call.function.name} ${call.function.arguments}).`);
