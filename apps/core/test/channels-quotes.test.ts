import { describe, expect, it } from "vite-plus/test";

import { wordsWithQuotes } from "../src/channels/quoted-reply.ts";
import { SlackWords } from "../src/channels/slack-words.ts";
import { unquoted } from "../src/chat-addresses.ts";

/** What of Slack's own `mrkdwn` counts as the words of who wrote it. */
const ownWords = (mrkdwn: string): string =>
  unquoted(wordsWithQuotes(new SlackWords().toAst(mrkdwn))).trim();

describe("what counts as someone's own words in Slack", () => {
  it.each([
    ["a line under a quote", "&gt; Theirs\nMine", "Mine"],
    ["a quote of several lines", "&gt; Theirs\n&gt; too\nMine", "Mine"],
    ["a quoted code block", "&gt; ```\nTheirs\ntoo```\nMine", "Mine"],
    ["a quote of all after it", "Mine\n&gt;&gt;&gt; Theirs\n\ntoo", "Mine"],
    [
      "a code block with a `>` line in it",
      "```$ cat\n&gt; EOF```\nMine",
      "$ cat\n\nMine",
    ],
    ["lines that end as Windows'", "&gt; Theirs\r\nMine", "Mine"],
    ["no quote", "Is 3 &gt; 2?\nMine", "Is 3 > 2?\nMine"],
  ])("are read right from %s", (_name, mrkdwn, own) => {
    expect(ownWords(mrkdwn)).toBe(own);
  });
});
