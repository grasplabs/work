/**
 * A client's own Teams bot, as staff set it on its page: the bot's app id
 * and the tenant it's registered in, both from the bot's registration in
 * the client's own Entra, and the day its client secret expires. The
 * secret itself is sealed apart (src/deploy/sealed-secrets.ts) and never
 * kept here. None of it is secret: it's what the client's IT puts in
 * Teams.
 *
 * Kept on the client's record (`clients.teams_bot`, JSON), as its
 * sign-in is. Every deploy gives its connect `TEAMS_BOT_ID` and
 * `TEAMS_BOT_TENANT_ID`, which it sends as the bot with (connect's
 * src/channels.ts), and its core `TEAMS_BOT_ID`, the audience of every
 * request Teams sends it (core's src/channels/teams.ts). A client without
 * a bot gets neither, and deploys as before.
 */
import "@tanstack/react-start/server-only";
import { teamsBotSchema } from "@grasp-os/shared/deployer/organizations";
import type { TeamsBot } from "@grasp-os/shared/deployer/organizations";

const dayMs = 24 * 60 * 60 * 1000;

/** Whole days from `now`'s UTC day to `day` (`YYYY-MM-DD`): negative once it's past. */
export const daysUntil = (day: string, now: Date): number => {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  return Math.round((Date.parse(`${day}T00:00:00Z`) - today) / dayMs);
};

/**
 * The bot a client's record keeps (`clients.teams_bot`, JSON), or null for
 * one without: a record that doesn't parse is none, so it can't put
 * anything on a Worker that isn't a bot's id.
 */
export const teamsBotOf = (stored: string | null): TeamsBot | null => {
  if (stored === null) {
    return null;
  }
  let parsed: unknown = undefined;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  const bot = teamsBotSchema.safeParse(parsed);
  return bot.success ? bot.data : null;
};

/**
 * The vars a deploy gives the Worker `app` for client's bot `bot`: connect
 * sends as it, core checks what Teams sends it is for it. None without a
 * bot, and none for any other Worker.
 */
export const teamsBotVars = (
  app: string,
  bot: TeamsBot | null
): Record<string, string> => {
  if (bot === null) {
    return {};
  }
  if (app === "connect") {
    return { TEAMS_BOT_ID: bot.appId, TEAMS_BOT_TENANT_ID: bot.tenantId };
  }
  if (app === "core") {
    return { TEAMS_BOT_ID: bot.appId };
  }
  return {};
};
