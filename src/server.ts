/**
 * START HERE
 * The first file that runs on "npm start". It switches everything on, in order.
 */
import type { AddressInfo } from "node:net";
import { buildApp } from "./app.js";
import { setSelfUrl } from "./agent/mcpClient.js";
import { config, llmEnabled } from "./config.js";
import { openDb } from "./db/index.js";
import { seed } from "./db/seed.js";
import { startSimulator } from "./services/orders.js";


// 1. Open the database. Missing tables are created.
const db = await openDb();
// 2. Load the restaurants and dishes, with hidden instructions cut out.
const loaded = await seed(db);
// 3. Start the timer that moves orders from Placed to Delivered.
const stopSimulator = startSimulator(db);
// 4. Start the web server.
const server = buildApp(db).listen(config.port, () => {
  const { port } = server.address() as AddressInfo;
  // Genie uses our own /mcp, just like Claude does, so it needs the address.
  setSelfUrl(`http://127.0.0.1:${port}/mcp`);
  console.log(`Twiggy is running on http://localhost:${port}`);
  console.log(`  data:  ${loaded.restaurants} restaurants, ${loaded.dishes} dishes, ${loaded.flagged} descriptions had hidden instructions removed`);
  console.log(`  store: ${config.databaseUrl ? "Postgres" : "embedded Postgres in " + config.pgliteDir}`);
  console.log(`  Genie: ${llmEnabled() ? config.llm.model : "built-in rules (set LLM_* to use a model)"}`);
});

// When the app is stopped: close the timer, the server and the database cleanly.
const shutdown = () => { stopSimulator(); server.close(() => void db.close().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
