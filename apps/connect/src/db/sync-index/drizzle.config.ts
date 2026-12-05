import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/db/sync-index/schema.ts",
  out: "./src/db/sync-index/migrations",
});
