import { SlackFormatConverter } from "@chat-adapter/slack";

/** What Slack writes before a quoted line, and before a quote of all after it. */
const quoteMark = "&gt;";
const quotesAllAfter = quoteMark.repeat(3);

/**
 * `mrkdwn` with every line Slack shows as quoted marked as one: those of a
 * code block a quoted line opens, and all after a `>>>`. What is written
 * right under a quote starts after an empty line, as the Chat SDK reads
 * Markdown, which would take it into the quote.
 */
const quotedByLine = (mrkdwn: string): string => {
  const lines: string[] = [];
  let allAfter = false;
  /** The code block a line is in, and whether a quoted line opened it. */
  let fence: { quoted: boolean } | undefined;
  let above = false;
  for (const line of mrkdwn.split(/\r?\n/u)) {
    const isMarked = line.trimStart().startsWith(quoteMark);
    const quoted: boolean = allAfter || (fence?.quoted ?? isMarked);
    allAfter ||= quoted && line.trimStart().startsWith(quotesAllAfter);
    if (line.split("```").length % 2 === 0) {
      fence = fence === undefined ? { quoted } : undefined;
    }
    if (above && !quoted) {
      lines.push("");
    }
    lines.push(quoted && !isMarked ? `${quoteMark} ${line}` : line);
    above = quoted;
  }
  return lines.join("\n");
};

/** Reads what Slack writes, a quote as far as Slack shows it and no further. */
export class SlackWords extends SlackFormatConverter {
  override toAst(mrkdwn: string): ReturnType<SlackFormatConverter["toAst"]> {
    return super.toAst(quotedByLine(mrkdwn));
  }
}
