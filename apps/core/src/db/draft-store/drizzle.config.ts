import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/db/draft-store/schema.ts",
  out: "./src/db/draft-store/migrations",
});
