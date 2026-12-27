import { z } from "zod";

/** What Slack's Web API refused a call with (`ok: false`), as its client throws it. */
const slackRefusedSchema = z.looseObject({
  code: z.literal("slack_webapi_platform_error"),
  data: z.looseObject({ error: z.string() }),
});

/** Slack's own code for why it refused a call, if `error` is its refusal. */
export const slackRefusalCode = (error: unknown): string | undefined =>
  slackRefusedSchema.safeParse(error).data?.data.error;

/** Slack's codes for a token its workspace took back, as removing the app does. */
export const slackUninstalled: ReadonlySet<string> = new Set([
  "account_inactive",
  "token_revoked",
]);
