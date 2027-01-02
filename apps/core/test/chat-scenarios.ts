import { applyPartial } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatPartial,
  ChatStop,
  ChatQuestion,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { banStatements } from "../src/auth/bans.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { model } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import type { Idp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import type { FakeProvider } from "./model-provider.ts";
import { openRpc, signedInApi } from "./sign-in.ts";

// A chat as people and outside systems see it, for the scenario tests
// (chat-scenarios-*.test.ts): each person on a connection of their own
// to `/rpc`, as a browser tab is, a tab folding the updates it is sent as
// the web app's page does (apps/web's follow-chat.ts `applyUpdate`), and
// what the model was sent read from the fake provider behind connect.
// They read nothing of the chat's own object, so they hold whatever keeps
// its transcript and however a tab follows it: only `openTab` knows the
// follow's updates, and changes with them.

export type Person = Awaited<ReturnType<typeof signedInApi>>;

/** The chats API of one connection, as a tab has it. */
export type Chats = Person["api"]["chats"];

/** A member signed in on a connection of their own. */
export const member = async (idp: Idp): Promise<Person> =>
  await signedInApi(idp, "user");

/** Suspends `person`, as the directory does. */
export const suspend = async (person: Person): Promise<void> => {
  const db = drizzle(env.DB);
  const [ban, sessions] = banStatements(
    db,
    "directory",
    sql`select ${person.userId}`,
    new Date()
  ).statements;
  await db.batch([ban, sessions]);
};

/**
 * Another connection of `person`'s, as a second tab or a reconnected one
 * opens: its chats API, and how it drops.
 */
export const connectionOf = async (person: Person) => {
  const { core } = await openRpc(person.session);
  return {
    chats: core.authenticate().chats,
    drop: () => {
      core[Symbol.dispose]();
    },
  };
};

/**
 * Starts a chat in `chats` with the question `text`, as a page starts one:
 * a chat ID and a key the page makes, the chat made as the question goes.
 * Its ID.
 */
/** What a question carries beside its words; the tests' model unless named. */
type Asked = Omit<ChatQuestion, "text" | "model"> & { model?: string };

export const startChat = async (
  chats: Chats,
  text: string,
  question: Asked = {}
): Promise<string> => {
  const chatId = crypto.randomUUID();
  const key = crypto.randomUUID();
  await chats.send(chatId, {
    key,
    text,
    model,
    start: { key, title: text.slice(0, 80) },
    ...question,
  });
  return chatId;
};

/** A question asked in a chat that is there already, with a key of its own. */
export const ask = async (
  chats: Chats,
  chatId: string,
  text: string,
  question: Asked = {}
): Promise<void> => {
  await chats.send(chatId, {
    key: crypto.randomUUID(),
    text,
    model,
    ...question,
  });
};

/**
 * Whether `message` is the recall before a question
 * (chat/assistant/turn-recall.ts names its calls `recall_…`): a step every turn
 * shows, which these tests leave to turn-recall.test.ts.
 */
const ofRecall = (message: ChatMessage): boolean =>
  (message.role === "result" && message.callId.startsWith("recall_")) ||
  (message.role === "assistant" &&
    message.text === "" &&
    message.code.length === 0 &&
    message.tools.length > 0 &&
    message.tools.every(({ callId }) => callId.startsWith("recall_")));

/** A message as the person reads it. */
export type Shown =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; end: string; failure?: string }
  | { role: "result"; text: string }
  | { role: "unanswered"; text: string };

const shownOf = (message: ChatMessage): Shown => {
  if (message.role === "assistant") {
    return {
      role: "assistant",
      text: message.text,
      end: message.end,
      ...(message.failure === undefined ? {} : { failure: message.failure }),
    };
  }
  return { role: message.role, text: message.text };
};

/** A tab's chat as the person sees it now. */
interface TabView {
  messages: ChatMessage[];
  partial: ChatPartial | null;
  running: boolean;
  stopped: ChatStop | null;
  /** Whether it offers Continue for a turn cut off. */
  cutOff: boolean;
  /** The questions it shows waiting for the agent, by their words. */
  queued: string[];
}

/** A tab that takes every update as it comes. */
const notHeld = (): void => {
  // Nothing to let go.
};

/**
 * Opens the chat `chatId` in a tab on `chats`, from its start: the chat as
 * the tab shows it, kept up to date as its updates come, folded as the web
 * app's page folds them (a window in place of what it had, a message that
 * reads otherwise in place of the one it had, new ones after). `reconnect` follows it again on another connection after the
 * last message the tab has, as the page does once its connection dropped;
 * `hold` stops it taking updates (a page busy, or slow) until `release`.
 */
export const openTab = async (chats: Chats, chatId: string) => {
  const view: TabView = {
    messages: [],
    partial: null,
    running: false,
    stopped: null,
    cutOff: false,
    queued: [],
  };
  /** Every update the tab took, as it came, oldest first. */
  const frames: ChatUpdate[] = [];
  /** Whether core let go of the tab's follow (the page's `ended`). */
  const ended = { now: false };
  const gate: { taking: Promise<unknown>; release: () => void } = {
    taking: Promise.resolve(),
    release: notHeld,
  };
  const fold = (update: ChatUpdate): void => {
    const kept = update.older === undefined ? view.messages : [];
    const last = kept.at(-1)?.id ?? 0;
    const replaced = new Map(
      (update.replaced ?? []).map((message) => [message.id, message] as const)
    );
    view.messages = [
      ...kept.map((message) => replaced.get(message.id) ?? message),
      ...update.messages.filter(({ id }) => id > last),
    ];
    view.partial = applyPartial(view.partial, update.partial);
    view.running = update.running;
    view.stopped = update.stopped;
    view.cutOff = update.cutOff;
    view.queued = (update.queued ?? []).map(({ text }) => text);
  };
  /** Takes `update` once the tab takes updates again. */
  const take = async (update: ChatUpdate): Promise<void> => {
    await gate.taking;
    frames.push(update);
    fold(update);
  };
  const follow = async (on: Chats, after: number | null) =>
    await on.watch(
      chatId,
      after,
      Object.assign(
        // SAFETY: Cap'n Web answers core's call of the page's callback once
        // what it returns settles, and core hands the page its next update
        // only after that answer (rpc/upstream.ts `deliver`): a promise the
        // test settles stands in for a page too busy to answer sooner.
        take as (update: ChatUpdate) => void,
        {
          [Symbol.dispose]: () => {
            ended.now = true;
          },
        }
      )
    );
  let subscription = await follow(chats, null);
  onTestFinished(() => {
    gate.release();
    subscription[Symbol.dispose]();
  });
  return {
    /** The messages the tab shows, by who said them and their words. */
    shown: (): Shown[] =>
      view.messages.filter((message) => !ofRecall(message)).map(shownOf),
    /** The messages it shows, whole, with the cards that come with them. */
    messages: (): readonly ChatMessage[] => view.messages,
    /** The ID of the last answer the tab shows, as its page rates it by. */
    lastAnswer: (): number => {
      const answer = view.messages.findLast(
        (message) => message.role === "assistant" && !ofRecall(message)
      );
      if (answer === undefined) {
        throw new Error("The tab shows no answer");
      }
      return answer.id;
    },
    /** What the tab shows being written now; null for nothing. */
    writing: (): string | null => view.partial?.text ?? null,
    /** The documents it shows being written now, by their words so far. */
    documentsComing: (): string[] =>
      (view.partial?.documents ?? []).map(({ markdown }) => markdown),
    /** Whether the tab shows the agent at work, and why it stopped short. */
    state: () => ({ running: view.running, stopped: view.stopped }),
    /** The questions the tab shows waiting for the agent, by their words. */
    queued: (): string[] => view.queued,
    /** Whether the tab offers Continue for a turn cut off. */
    cutOff: (): boolean => view.cutOff,
    /**
     * Every update the tab took, oldest first, as JSON: from `from`, the
     * count it had then.
     */
    received: (from = 0): string => JSON.stringify(frames.slice(from)),
    /** How many updates the tab has taken. */
    taken: (): number => frames.length,
    /** Whether core let go of the tab's follow. */
    ended: () => ended.now,
    /** The tab's follow, again on `on`, after the last message it has. */
    reconnect: async (on: Chats): Promise<void> => {
      subscription[Symbol.dispose]();
      subscription = await follow(on, view.messages.at(-1)?.id ?? null);
    },
    hold: (): void => {
      const held = Promise.withResolvers<unknown>();
      gate.taking = held.promise;
      gate.release = () => {
        held.resolve(true);
      };
    },
    release: (): void => {
      gate.release();
    },
  };
};

export type Tab = Awaited<ReturnType<typeof openTab>>;

/** `openTab`, in another tab of `person`'s, on a connection of its own. */
export const openTabElsewhere = async (
  person: Person,
  chatId: string
): Promise<Tab> => {
  const { chats } = await connectionOf(person);
  return await openTab(chats, chatId);
};

/** `person`'s chats as their list shows them: each, and whether it works. */
export const listedOf = async (person: Person) => {
  const listed = await person.api.chats.list();
  return listed.map(({ id, running }) => ({ id, running }));
};

/** Until the tab shows the turn ended, its last message an answer. */
export const settled = async (tab: Tab): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(tab.state().running).toBeFalsy();
      expect(tab.writing()).toBeNull();
      expect(tab.shown().at(-1)?.role).toBe("assistant");
    },
    { timeout: 20_000, interval: 20 }
  );
};

/**
 * Until the tab shows the turn that `question` began ended: the question,
 * then an answer after it, nothing being written.
 */
export const answered = async (tab: Tab, question: string): Promise<void> => {
  await vi.waitFor(
    () => {
      const shown = tab.shown();
      const asked = shown.findLastIndex(
        ({ role, text }) => role === "user" && text === question
      );
      expect(asked).toBeGreaterThanOrEqual(0);
      expect(shown.slice(asked + 1).at(-1)?.role).toBe("assistant");
      expect(tab.state().running).toBeFalsy();
      expect(tab.writing()).toBeNull();
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** Until the tab shows `text` being written. */
export const writing = async (tab: Tab, text: string): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(tab.writing()).toBe(text);
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** Code that sends Ben a mail through the connection `binding`. */
export const sendMailCode = (binding: string): string =>
  `return await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "mail.send", input: { to: "ben@acme.test", subject: "Invoice" } });`;

/**
 * A shared mail connection the chat's agent may send mail through as
 * `binding`, every send held for its person to decide: an admin asked
 * for it and another granted it. Its server answers its sends as `plan`
 * says (mail-server.ts); what it did is `did`. Granted to the chat's agent,
 * as connect holds a chat's calls for the subject its permission names.
 */
export const heldMail = async (
  idp: Idp,
  binding: string,
  plan: MailAnswer[] = []
) => {
  const mail = await appConnection(plan, ["mail.send"], {
    audience: "everyone",
  });
  const admin = await signedInApi(idp, "admin");
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send"],
    binding,
  });
  admin.core[Symbol.dispose]();
  return mail;
};

/**
 * The object that runs `person`'s chat `chatId`: a stub of its own each
 * time, as one an object restarted through stays broken.
 */
const objectOf = (person: Person, chatId: string) =>
  chatSession(env, {
    workspaceId: personalWorkspaceId(person.userId),
    chatId: chatIdSchema.parse(chatId),
  });

/** Why the test restarted a chat's object, as its abort says. */
const restarted = "Restarted by the test";

/**
 * Restarts the object that runs `person`'s chat `chatId`, as a deploy or
 * an eviction does, whatever it was doing: the one fault these tests put
 * into core itself.
 */
export const restartChat = async (
  person: Person,
  chatId: string
): Promise<void> => {
  try {
    await runInDurableObject(objectOf(person, chatId), (_instance, state) => {
      state.abort(restarted);
    });
  } catch (error) {
    // Aborting fails the call that aborted: that is the restart.
    if (!String(error).includes(restarted)) {
      throw error;
    }
    return;
  }
  throw new Error("The chat's object went on after its restart");
};

/**
 * Tells the agent of `person`'s chat `chatId` `text`, as core does once
 * something it asked for was decided (Workspace `#note`): no person
 * reads it, and it asks for no answer.
 */
export const noteTo = async (
  person: Person,
  chatId: string,
  text: string
): Promise<void> => {
  await objectOf(person, chatId).note(text, crypto.randomUUID());
};

/**
 * Runs the alarm of the object that runs `person`'s chat `chatId`, as the
 * runtime does once it is due: what wakes a chat nobody calls.
 */
export const wakeChat = async (
  person: Person,
  chatId: string
): Promise<void> => {
  expect(await runDurableObjectAlarm(objectOf(person, chatId))).toBe(true);
};

/** Every text a request to the model carried, as JSON. */
export const sentText = (requests: readonly { body: unknown }[]): string =>
  JSON.stringify(requests.map(({ body }) => body));

/** How a request has the model speak: in which voice, and by which shared rules. */
export const voiceOf = (request: { body: unknown } | undefined) => {
  const system = JSON.stringify(
    z.object({ system: z.unknown() }).parse(request?.body).system
  );
  return {
    voice: /Write like a (?<voice>\w+) colleague/u.exec(system)?.groups?.voice,
    // What every answer keeps to, whoever reads it and whenever.
    honest:
      system.includes("Never present a guess as fact") &&
      system.includes("Never repeat a password") &&
      system.includes("a private reason stays general"),
    // What only somebody who is there is talked with by, and how the turn
    // starts: from a `message` there, from a `question` anywhere else.
    talks: system.includes("Match the moment"),
    starts: /First see what the (?<from>\w+) is/u.exec(system)?.groups?.from,
  };
};

/**
 * What the model was sent from now on, every call of the chat's included
 * (the recall's analysis, the title): a function that reads it as JSON.
 */
export const sentFromNow = (provider: FakeProvider): (() => string) => {
  const from = {
    requests: provider.requests.length,
    analyses: provider.analyses.length,
    titles: provider.titles.length,
  };
  return () =>
    sentText([
      ...provider.requests.slice(from.requests),
      ...provider.analyses.slice(from.analyses),
      ...provider.titles.slice(from.titles),
    ]);
};
