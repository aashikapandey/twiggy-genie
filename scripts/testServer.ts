/**
 * A PRIVATE COPY OF THE APP FOR TESTS AND EVALS
 * The real app on any free port, with a throwaway database in memory. Gone when the test ends.
 */
import type { AddressInfo } from "node:net";
import { setSelfUrl } from "../src/agent/mcpClient.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { openDb } from "../src/db/index.js";
import { seed } from "../src/db/seed.js";
import { startSimulator } from "../src/services/orders.js";

export async function startTestServer() {
  config.databaseUrl = process.env.TEST_DATABASE_URL ?? "";
  config.pgliteDir = "memory";
  const db = await openDb();
  await seed(db);
  const stop = startSimulator(db);
  const server = buildApp(db).listen(0);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setSelfUrl(`${url}/mcp`);
  return { url, db, close: async () => { stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await db.close(); } };
}
