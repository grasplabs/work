import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { ChatSearchIndex } from "../src/chat-search-index.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/platform/durable-objects.ts";

// The person's search index (chat-search-index.ts): contentless FTS5 with
// the trigram tokenizer, in their own object, made apart from its
// migrations so a runtime without it leaves the object working.

describe("a person's search index", () => {
  it("finds any stretch of three characters said, holds none of the text, and drops a chat's rows with it", async () => {
    const stub = workspace(env, personalWorkspaceId(crypto.randomUUID()));
    const found = await runInDurableObject(stub, (_instance, state) => {
      const index = new ChatSearchIndex(state.storage.sql, "test");
      index.add("chat-a", 1, "the quarterly forecast");
      index.add("chat-a", 2, "forecasting again");
      index.add("chat-b", 3, "nothing like it");
      // Indexed again: nothing changes.
      index.add("chat-a", 1, "the quarterly forecast");
      const before = Object.fromEntries(index.saying("recast"));
      const short = index.saying("it").size;
      const text = state.storage.sql
        .exec<{ said: string | null }>("SELECT said FROM chat_search")
        .toArray()
        .map(({ said }) => said);
      index.dropChat("chat-a");
      return {
        available: index.available,
        before,
        short,
        text,
        after: index.saying("recast").size,
        rows: state.storage.sql
          .exec<{ count: number }>(
            "SELECT count(*) AS count FROM chat_search_rows"
          )
          .one().count,
      };
    });
    expect(found).toStrictEqual({
      available: true,
      before: { "chat-a": 1 },
      short: 0,
      text: [null, null, null],
      after: 0,
      rows: 1,
    });
  });

  it("leaves search unavailable, and says so once, where the index can't be made", () => {
    const failing: Pick<SqlStorage, "exec"> = {
      exec: () => {
        throw new Error("no such tokenizer: trigram");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const index = new ChatSearchIndex(failing, "test");
    index.add("chat-a", 1, "words");
    expect({
      available: index.available,
      found: index.saying("words").size,
      logged: logged.mock.calls.length,
    }).toStrictEqual({ available: false, found: 0, logged: 1 });
    logged.mockRestore();
  });
});
