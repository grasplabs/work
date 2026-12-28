/**
 * The door chat platforms post to, `/api/channels/<platform>`: each a Chat
 * SDK adapter that checks every request it is handed as really sent by its
 * platform before anything reaches a handler (src/channels/teams.ts).
 * Every adapter here must have such a check: core's tests send each an
 * unsigned request and expect it refused.
 *
 * What comes in through it, and what stops each:
 *
 * - A platform the deployment hasn't set up answers 404, as a path core
 *   has no route for.
 * - A request its platform didn't send for the client's own bot, or from
 *   another tenant, is refused with a 401 before its body is read as
 *   anything (teams.ts).
 * - A resent message (a platform retries a delivery it thinks failed) is
 *   taken once: the door keeps each message's id for a day, before
 *   anything else, so a resend sends no second line and costs no second
 *   token. Only one whose checks failed is forgotten, for its resend to be
 *   taken; a resend during them is refused, to be sent again. The Chat
 *   SDK dedupes again for its handlers.
 * - A flood from one person. Messages are limited per sender, by the id
 *   the platform verified, before anything is looked up; past the limit
 *   they are dropped, with one line a minute to say so.
 * - Someone writing who isn't one of the client's people: who writes is
 *   only ever the platform's verified id (writer.ts), never a name, an email
 *   or a phone number. Other companies, guests, removed people and people
 *   Grasp doesn't know each get one line, in the language their app is set
 *   to, and nothing they wrote is read. The lines go out through connect
 *   like every send.
 * - Talk in a group chat or channel that isn't for Stephen: only a message
 *   that @mentions the bot is taken; the rest is dropped unread, uncounted
 *   and unanswered.
 * - Someone Settings › Chat apps doesn't let reach him, here or at all
 *   (`stephenFor`), is told so in one line, and nothing they wrote is read.
 *   Whether he does things for the others here, or only answers, isn't the
 *   door's to say: it is asked where each change begins (stephen-reach.ts
 *   `requireActs`), as it may be turned off after the message came in.
 * - One of the client's own people Grasp hasn't seen yet whom the
 *   organization's directory holds, by the object id Teams verified, is
 *   made a member from it and answered at once, with no sign-in first
 *   (auth/directory-members.ts). Someone the directory made a member, who
 *   never signed in since, is answered only while the directory still
 *   holds them, looked up again at most once an hour.
 * - One of the client's own people Grasp hasn't seen yet and the directory
 *   can't vouch for, or who signed in and is no member yet (their first
 *   sign-in under way, or an interview alone), is sent a link to the
 *   deployment's own sign-in, if Teams' roster says they are of the
 *   client's tenant and no guest, once a day: it carries no token and
 *   binds nothing, as their sign-in's ID token names them by the object
 *   id their messages carry. Their first question is kept for the hour,
 *   and answered with their next message once they have signed in.
 *   Nobody from outside the tenant is ever sent the link.
 *
 * Only a member's message reaches the Chat SDK, with who they are: in their
 * own private chat with the bot, whose conversation is kept
 * (`channel_conversations`) so a later message, and the answer, find it;
 * or one that @mentions the bot in a group chat or channel, with who is
 * in it, read from the platform's roster then (teams-webhook.ts
 * `audienceIn`). It is answered in the person's own chat for the platform,
 * or their one chat for that group or channel thread, whose agent reads
 * only what everyone in it may (answer.ts, chat/audiences.ts).
 *
 * Slack (slack.ts) comes in the same way, by its own signature and ids:
 * its people are known only by the Slack account they linked to Grasp, and
 * someone who hasn't linked one gets the link, their first question kept
 * for the hour and answered once they have, as a Teams newcomer's is. A
 * press on a card's button comes the same way too, form-encoded, and is
 * handled as a press in Teams is (slack-webhook.ts `slackPressResponse`).
 */
import { requestErrors } from "@grasp-os/shared/errors";
import { boundedText } from "@grasp-os/shared/request-body";

import { errorResponse } from "../http/errors.ts";
import { isSetUp } from "./set-up.ts";
import { slackResponse } from "./slack-webhook.ts";
import { slackAdapter } from "./slack.ts";
import { teamsResponse } from "./teams-webhook.ts";
import type { TeamsKeys } from "./teams.ts";
import { teamsAdapter } from "./teams.ts";
import type { DoorOptions } from "./webhook-steps.ts";

/**
 * Every platform's adapter, keyed by the platform's name, checking
 * against the keys this isolate fetched, or `teamsKeys` when given.
 */
export const channelAdapters = async (
  env: Env,
  { teamsKeys }: { teamsKeys?: TeamsKeys } = {}
) => ({
  teams: await teamsAdapter(env, teamsKeys),
  slack: slackAdapter(env),
});

/** Largest request a platform may post: a Teams activity is far smaller. */
const maxBodyBytes = 256 * 1024;

/**
 * Answers a request to `/api/channels/<platform>`: 404 for a platform the
 * deployment hasn't set up, 401 for one its platform didn't send, and
 * otherwise what the platform expects, the rest done in the background.
 */
export const channelResponse = async (
  request: Request,
  env: Env,
  platform: string,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">,
  { teamsKeys, handoff }: DoorOptions = {}
): Promise<Response> => {
  if (!isSetUp(env, platform)) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  if (request.method !== "POST") {
    return errorResponse(
      405,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const body = await boundedText(request.body, maxBodyBytes);
  if (body === undefined) {
    return errorResponse(
      413,
      requestErrors.create("request.too_large"),
      requestId
    );
  }
  if (platform === "slack") {
    return await slackResponse(request, env, body, ctx, handoff);
  }
  return await teamsResponse(request, env, body, ctx, { teamsKeys, handoff });
};
