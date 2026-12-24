import { signInConfig } from "../auth/config.ts";

/**
 * Whether the deployment set `platform` (its Chat SDK adapter's name) up: Teams
 * once it has the bot's id and the client's Entra tenant, Slack once it has the
 * app's signing secret, without which every request would be refused anyway.
 */
export const isSetUp = (env: Env, platform: string): boolean => {
  if (platform === "slack") {
    return (
      env.SLACK_SIGNING_SECRET !== undefined && env.SLACK_SIGNING_SECRET !== ""
    );
  }
  return (
    platform === "teams" &&
    env.TEAMS_BOT_ID !== undefined &&
    env.TEAMS_BOT_ID !== "" &&
    signInConfig(env)?.entra?.tenantId !== undefined
  );
};
