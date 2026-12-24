import { SlackFormatConverter } from "@chat-adapter/slack";

import { endedQuotes } from "./quoted-reply.ts";

/** Reads what Slack writes, a quote no further than Slack shows it. */
export class SlackWords extends SlackFormatConverter {
  override toAst(mrkdwn: string): ReturnType<SlackFormatConverter["toAst"]> {
    return super.toAst(endedQuotes(mrkdwn));
  }
}
