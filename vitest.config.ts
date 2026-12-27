/**
 * Settings for the test runner.
 * Test files run one at a time: each starts its own copy of the app, and five at once
 * timed out on a busy laptop. One at a time takes under a minute and always finishes.
 */
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { testTimeout: 60_000, hookTimeout: 60_000, include: ["tests/**/*.test.ts"], fileParallelism: false } });
