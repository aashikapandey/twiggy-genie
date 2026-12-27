/**
 * Part of "npm run build": copies schema.sql next to the built code, because the compiler copies only code.
 */
import { copyFileSync } from "node:fs";
copyFileSync("src/db/schema.sql", "dist/db/schema.sql");
