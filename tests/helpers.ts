/**
 * Starts a private copy of the app before a test file runs, and stops it after.
 */
import { afterAll, beforeAll } from "vitest";
import { startTestServer } from "../scripts/testServer.js";
import { EvalClient } from "../scripts/client.js";

export function useServer() {
  const ctx = {} as Awaited<ReturnType<typeof startTestServer>> & { user: (profile: object) => Promise<EvalClient> };
  beforeAll(async () => { Object.assign(ctx, await startTestServer()); ctx.user = (profile) => EvalClient.create(ctx.url, profile); });
  afterAll(() => ctx.close());
  return ctx;
}
