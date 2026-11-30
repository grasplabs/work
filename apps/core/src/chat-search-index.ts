import { errorFields, log } from "@grasp-os/shared/log";

// The person's search across their chats, in their own object: an FTS5
// index of what was said in each message (chat-search.ts `saidOf`, folded),
// contentless, so it holds no text a read could give back, only what
// finds it: SQLite's trigram tokenizer, which matches any stretch of three
// characters or more in any script, as the search always did. Each row is
// named by its chat and message in `chat_search_rows`, by which a chat's
// rows go with it. The transcript itself is the chat's own object's
// (chat-transcript.ts), which shows where a search was said.
//
// The index is made as the object starts, apart from its migrations,
// because a migration that fails stops the whole object: every migration
// runs in one transaction as it wakes (db/migrate.ts), so a runtime
// without FTS5's trigram tokenizer or `contentless_delete` would leave the
// person with no chats at all. Made here, it leaves the object working
// without search, which says so (`available`), and logs it once per start.
// Every object gets it the same way its migrations reach it: on its first
// wake on this code, and again once its storage is new (`erasePerson`).
// Its rows' names are a migration's table (`chatSearchRows`), which the
// migration checks see. Its shape never changes in place: a new index
// takes a new name, made and filled here from the transcripts, and a
// later migration drops the old one.
//
// Cloudflare documents FTS5 among the SQLite extensions a Durable Object
// has (https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

/** The index; the names of its rows are a table of the object's own (`chatSearchRows`). */
const createIndex =
  "CREATE VIRTUAL TABLE IF NOT EXISTS chat_search USING fts5(said, content='', contentless_delete=1, tokenize='trigram')";

/** Fewest characters a word may have for the index to find it (trigram). */
export const indexedWordMin = 3;

/** `word` as an FTS5 phrase: in quotes, a quote in it doubled. */
const phraseOf = (word: string): string => `"${word.replaceAll('"', '""')}"`;

/** The search index of the object whose SQL is `sql`. */
export class ChatSearchIndex {
  readonly #sql: Pick<SqlStorage, "exec">;
  readonly #object: string | undefined;

  /** Whether the index could be made: search works only with it. */
  available = false;

  constructor(sql: Pick<SqlStorage, "exec">, object: string | undefined) {
    this.#sql = sql;
    this.#object = object;
    this.ensure();
  }

  /** Makes the index, as the object starts and once its storage is new again. */
  ensure(): void {
    try {
      this.#sql.exec(createIndex);
      this.available = true;
    } catch (error) {
      this.available = false;
      log.error("chat.search_unavailable", {
        object: this.#object,
        ...errorFields(error),
      });
    }
  }

  /**
   * Indexes what message `messageId` of chat `chatId` said (`folded`),
   * once: a message indexed again changes nothing.
   */
  add(chatId: string, messageId: number, folded: string): void {
    if (!this.available || folded === "") {
      return;
    }
    const [named] = this.#sql
      .exec<{ rowid: number }>(
        "INSERT INTO chat_search_rows (chat_id, message_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING rowid",
        chatId,
        messageId
      )
      .toArray();
    if (named !== undefined) {
      this.#sql.exec(
        "INSERT INTO chat_search (rowid, said) VALUES (?, ?)",
        named.rowid,
        folded
      );
    }
  }

  /** Drops every row of chat `chatId`. */
  dropChat(chatId: string): void {
    if (!this.available) {
      return;
    }
    this.#sql.exec(
      "DELETE FROM chat_search WHERE rowid IN (SELECT rowid FROM chat_search_rows WHERE chat_id = ?)",
      chatId
    );
    this.#sql.exec("DELETE FROM chat_search_rows WHERE chat_id = ?", chatId);
  }

  /**
   * The chats something said holds folded `word` in, each with the first
   * message that does; none for a word too short to look for.
   */
  saying(word: string): Map<string, number> {
    const found = new Map<string, number>();
    if (!this.available || word.length < indexedWordMin) {
      return found;
    }
    for (const { chatId, messageId } of this.#sql
      .exec<{ chatId: string; messageId: number }>(
        "SELECT r.chat_id AS chatId, min(r.message_id) AS messageId FROM chat_search JOIN chat_search_rows r ON r.rowid = chat_search.rowid WHERE chat_search MATCH ? GROUP BY r.chat_id",
        phraseOf(word)
      )
      .toArray()) {
      found.set(chatId, messageId);
    }
    return found;
  }
}
