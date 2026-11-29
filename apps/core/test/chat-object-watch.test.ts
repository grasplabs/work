import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { watchEnds } from "../src/socket-watchers.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import { followChat as follow } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// A page's follow of a chat on the chat's own object (chat-sockets.ts):
// a socket of core's Worker's that hibernates with it, sent the chat's
// messages by position from its own transcript. Starts from the ways it
// can fail: someone else's page, a follow opened again from where the
// page got to, a chat gone under it, and one person's pages filling it.

const idp = mockIdp();

/** Whole turns take a while on CI. */
const slow = { timeout: 120_000 };

/** How long a test waits for what a socket carries, a slow machine too. */
const carried = { timeout: 10_000, interval: 50 };

/** A chat of a person's of its own, asked in once, with its object. */
const askedChat = async () => {
  const { userId } = await signedInWithRole(idp, "user");
  const chats = await personalChatsOf(userId, says("Noted."));
  const { chat, ask } = await chats.newChat();
  await ask("Remember the gate code.");
  const object = chatSession(env, {
    workspaceId: chats.id,
    chatId: chatIdSchema.parse(chat.id),
  });
  return { userId, object, ask, chats, chatId: chat.id };
};

describe("a chat followed on its own object", () => {
  it(
    "sends the chat's first page at once, then each message kept after, and from where the page got to only what came after",
    slow,
    async () => {
      const { userId, object, ask } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = watch.frames;
      const before = watch.messages().map(({ role }) => role);
      const last = watch.messages().at(-1)?.id ?? 0;

      await ask("And the depot?");
      await vi.waitFor(() => {
        expect(watch.messages().length).toBeGreaterThan(before.length + 1);
      }, carried);
      const again = await follow(object, userId, last);
      if ("refused" in again) {
        throw new Error(`Refused: ${again.refused}`);
      }
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);
      const ids = watch.messages().map(({ id }) => id);

      expect({
        first: { older: first?.older, seenUpTo: first?.seenUpTo },
        // The question and, last, its answer.
        before: { first: before.at(0), last: before.at(-1) },
        ordered: ids.toSorted((a, b) => a - b),
        again: again.messages().map(({ id }) => id),
      }).toStrictEqual({
        first: { older: false, seenUpTo: null },
        before: { first: "user", last: "assistant" },
        ordered: ids,
        again: ids.filter((id) => id > last),
      });
    }
  );

  it(
    "sends with the messages what the chat shows besides: whether it runs, its provenance once, and the counts a page reads again on",
    slow,
    async () => {
      const { userId, object, ask } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = watch.frames;
      await ask("And the depot?");
      await object.heldChanged(userId);
      await object.draftWritten(userId);
      await object.turnChecking(userId, true);
      await vi.waitFor(() => {
        expect(watch.frames.at(-1)).toMatchObject({
          running: false,
          held: 1,
          worked: 1,
          checking: true,
        });
      }, carried);

      expect({
        first: {
          running: first?.running,
          provenance: first?.provenance,
          answeredBuilds: first?.answeredBuilds,
        },
        // A turn over within one flush shows as its end alone.
        answered: watch.messages().at(-1)?.role,
        // Sent again only when it changed: never after the first here.
        provenanceAgain: watch.frames
          .slice(1)
          .some(({ provenance }) => provenance !== undefined),
        stranger: await outcome(object.heldChanged("someone-else")),
      }).toStrictEqual({
        first: {
          running: false,
          provenance: { sources: [] },
          answeredBuilds: [],
        },
        answered: "assistant",
        provenanceAgain: false,
        stranger: "agent.chat_not_found",
      });
    }
  );

  it(
    "tells its followers each App write held for its person and each decided, to read what waits again",
    slow,
    async () => {
      const { userId, object, chats } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
      }, carried);
      const heldNow = () => watch.frames.at(-1)?.held;
      const before = heldNow() ?? 0;
      const request = JSON.stringify({ title: "Gate code" });
      const now = Date.now();
      const held = await object.holdAppCall(
        userId,
        {
          agentId: chats.agent.agentId,
          appId: crypto.randomUUID(),
          function: "notes.create",
          kind: "mutation",
          request,
          requestHash: await sha256Hex(request),
        },
        now
      );
      await vi.waitFor(() => {
        expect(heldNow()).toBe(before + 1);
      }, carried);
      await object.decideHeldAppCall(
        userId,
        "web",
        held.id,
        { confirm: false },
        now
      );
      await vi.waitFor(() => {
        expect(heldNow()).toBe(before + 2);
      }, carried);

      expect({
        held: heldNow(),
        messages: watch.messages().length,
      }).toStrictEqual({
        held: before + 2,
        messages: watch.frames[0]?.messages.length,
      });
    }
  );

  it(
    "refuses anyone's page but its person's, and ends its follows once the chat is gone, refusing new ones",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const { userId: other } = await signedInWithRole(idp, "user");
      const stranger = await follow(object, other);
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await object.erase();
      await vi.waitFor(() => {
        expect(watch.closed.code).toBeDefined();
      }, carried);
      const after = await follow(object, userId);

      expect({ stranger, closed: watch.closed.code, after }).toStrictEqual({
        stranger: { refused: 404 },
        closed: watchEnds.gone,
        after: { refused: 404 },
      });
    }
  );

  it(
    "lets go of a person's oldest page once their pages fill it, and of none of anyone else's",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const pages = [];
      // One more than a person may hold, opened one after the other.
      for (let page = 0; page < 21; page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order: the first is the oldest
        pages.push(await follow(object, userId));
      }
      const [oldest, next] = pages;
      if (
        oldest === undefined ||
        "refused" in oldest ||
        next === undefined ||
        "refused" in next
      ) {
        throw new Error("Refused");
      }
      await vi.waitFor(() => {
        expect(oldest.closed.code).toBeDefined();
      }, carried);

      expect({
        oldest: oldest.closed.code,
        next: next.closed.code,
      }).toStrictEqual({ oldest: watchEnds.displaced, next: undefined });
    }
  );
});
