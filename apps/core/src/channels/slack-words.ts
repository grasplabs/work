import { SlackFormatConverter } from "@chat-adapter/slack";

import { endedQuotes } from "./quoted-reply.ts";

/** What Slack writes before a quoted line, and before a quote of all after it. */
const quoteMark = "&gt;";
const quotesAllAfter = quoteMark.repeat(3);

/**
 * `mrkdwn` with every line Slack shows as quoted marked as one: those of a
 * code block a quoted line opens, and all after a `>>>`.
 */
const quotedByLine = (mrkdwn: string): string => {
  let allAfter = false;
  let inFence = false;
  return mrkdwn
    .split("\n")
    .map((line) => {
      const isMarked = line.trimStart().startsWith(quoteMark);
      if (!isMarked && !allAfter && !inFence) {
        return line;
      }
      allAfter ||= line.trimStart().startsWith(quotesAllAfter);
      if (line.split("```").length % 2 === 0) {
        inFence = !inFence;
      }
      return isMarked ? line : `${quoteMark} ${line}`;
    })
    .join("\n");
};

/** Reads what Slack writes, a quote as far as Slack shows it and no further. */
export class SlackWords extends SlackFormatConverter {
  override toAst(mrkdwn: string): ReturnType<SlackFormatConverter["toAst"]> {
    return super.toAst(endedQuotes(quotedByLine(mrkdwn)));
  }
}
