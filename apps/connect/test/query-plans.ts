import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";

/**
 * How SQLite carries out each statement `run` binds values to on connect's
 * database, a list of steps for each: what a query reads, and by which index.
 */
export const queryPlansOf = async (
  run: () => Promise<unknown>
): Promise<string[][]> => {
  const prepare = env.DB.prepare.bind(env.DB);
  const statements: { query: string; values: unknown[] }[] = [];
  const spy = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    const statement = prepare(query);
    return new Proxy(statement, {
      get: (target, property) => {
        if (property === "bind") {
          return (...values: unknown[]) => {
            statements.push({ query, values });
            return target.bind(...values);
          };
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return await Promise.all(
    statements.map(async ({ query, values }) => {
      const { results } = await prepare(`EXPLAIN QUERY PLAN ${query}`)
        .bind(...values)
        .all<{ detail: string }>();
      return results.map(({ detail }) => detail);
    })
  );
};
