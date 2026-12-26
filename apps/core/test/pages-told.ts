import { env } from "cloudflare:workers";

/**
 * The Apps whose every open page is told to look again
 * (permissions/access-revocations.ts, a revocation for everyone) by what `run`
 * does, by ID, each once. Read as each revocation is kept, in the change's own
 * batch: its row goes once it is told.
 */
export const toldDuring = async (
  run: () => Promise<unknown>
): Promise<string[]> => {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE told_apps (id TEXT PRIMARY KEY)"),
    env.DB.prepare(
      `CREATE TRIGGER told_apps_kept AFTER INSERT ON access_revocations
       WHEN NEW.app_id IS NOT NULL AND NEW.user_ids IS NULL
       BEGIN INSERT OR IGNORE INTO told_apps (id) VALUES (NEW.app_id); END`
    ),
  ]);
  try {
    await run();
    const told = await env.DB.prepare(
      "SELECT id FROM told_apps ORDER BY id"
    ).all<{ id: string }>();
    return told.results.map(({ id }) => id);
  } finally {
    await env.DB.batch([
      env.DB.prepare("DROP TRIGGER told_apps_kept"),
      env.DB.prepare("DROP TABLE told_apps"),
    ]);
  }
};
