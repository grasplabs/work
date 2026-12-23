import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/db/teammate/schema.ts",
  out: "./src/db/teammate/migrations",
});
