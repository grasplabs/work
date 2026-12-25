import type { ChatUpdate } from "@grasp-os/shared/chat";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  chatObjectOf,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
  restartObject,
  says,
  toolStep,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// What a person has open beside a chat as they ask (`ChatQuestion.viewing`):
// told the agent with that question alone. The ways it can fail: it stays
// in what the chat keeps (its transcript, its turn's record, the prompt's
// stable start), so a later question is answered as if the same were open;
// a restart mid-turn loses it, or goes on with another's; a question asked
// with something else open is answered within a turn told of the first;
// the agent is told of an App the person may not open, or lost since; or
// having one open is taken for leave to change it.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const app = (id: string): ChatSubject => ({ kind: "app", id });

/** Waits for the agent's turn in `chatId` to end. */
const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 30_000 }
  );
};

/** A builder's chat about nothing, and two Apps of theirs. */
const twoApps = async () => {
  const builder = await signedInApi(idp, "builder");
  const [desk, ledger] = await Promise.all(
    ["Desk", "Ledger"].map(async (name) => {
      const { id } = await builder.api.apps.create({
        name: `${name} ${unique()}`,
      });
      return id;
    })
  );
  if (desk === undefined || ledger === undefined) {
    throw new TypeError("Expected two Apps");
  }
  const { stub, newChat } = await personalChatsOf(builder.userId);
  const { chat } = await newChat();
  const ask = async (text: string, viewing?: ChatSubject) => {
    await builder.api.chats.send(chat.id, {
      text,
      model,
      ...(viewing === undefined ? {} : { viewing }),
    });
  };
  /** Which of the two request `sent` names. */
  const told = (sent: SentRequest | undefined) => {
    const body = JSON.stringify(sent?.body ?? null);
    return [
      ...(body.includes(desk) ? ["desk"] : []),
      ...(body.includes(ledger) ? ["ledger"] : []),
    ];
  };
  /** How many rows of the chat's own object name either, in any table. */
  const kept = async (): Promise<number> =>
    await runInDurableObject(chatObjectOf(stub, chat.id), (_object, state) => {
      const { sql } = state.storage;
      const tables = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
        )
        .toArray();
      return tables
        .flatMap(({ name }) => sql.exec(`SELECT * FROM "${name}"`).toArray())
        .filter((row) =>
          [desk, ledger].some((id) =>
            Object.values(row).some((value) =>
              (value instanceof ArrayBuffer
                ? new TextDecoder().decode(value)
                : String(value)
              ).includes(id)
            )
          )
        ).length;
    });
  return { builder, desk, ledger, stub, chat, ask, told, kept };
};

const blockSchema = z.looseObject({ cache_control: z.unknown().optional() });

const cachedSchema = z.object({
  tools: z.array(blockSchema),
  system: z.array(blockSchema),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.union([z.string(), z.array(blockSchema)]),
    })
  ),
});

/** What each cache breakpoint of a request to Anthropic has it keep: all that is sent up to there. */
const keptBy = (sent: SentRequest | undefined): string[] => {
  const { tools, system, messages } = cachedSchema.parse(sent?.body);
  let before = "";
  return [
    ...tools,
    ...system,
    ...messages.flatMap(({ role, content }): z.infer<typeof blockSchema>[] =>
      typeof content === "string"
        ? [{ role, content }]
        : content.map((block) => ({ role, ...block }))
    ),
  ].flatMap((block) => {
    const { cache_control: breakpoint, ...rest } = blockSchema.parse(block);
    before += JSON.stringify(rest);
    return breakpoint === undefined ? [] : [before];
  });
};

describe("what a person has open as they ask", { timeout: 120_000 }, () => {
  it("is told with that question alone, after all that is sent before it, and kept nowhere once it is answered", async () => {
    const { builder, desk, ledger, chat, ask, told, kept } = await twoApps();
    const provider = await answeringProvider(() => says("Noted."));
    await ask("What is this?", app(desk));
    await idle(builder, chat.id);
    const afterFirst = await kept();
    await ask("And this?", app(ledger));
    await idle(builder, chat.id);
    await ask("And now?");
    await idle(builder, chat.id);
    const { about } = await builder.api.chats.summary(chat.id);
    const [first, second] = provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );

    expect({
      told: provider.requests.map((sent) => told(sent)),
      // Beside the question, never in what stands before it.
      beforeIt: first
        ?.slice(0, first.lastIndexOf("What is this?"))
        .includes(desk),
      // The question is sent the next turn as it was said.
      asItWas: second?.includes("What is this?"),
      afterFirst,
      after: await kept(),
      about,
    }).toStrictEqual({
      told: [["desk"], ["ledger"], []],
      beforeIt: false,
      asItWas: true,
      afterFirst: 0,
      after: 0,
      about: null,
    });
  });

  it("leaves what came before the last question cached for the next one's, within the breakpoints a request may have", async () => {
    const { builder, desk, chat, ask } = await twoApps();
    const provider = await answeringProvider(({ length }) =>
      length === 2 ? codeStep("return 1;") : says("Noted.")
    );
    // The second question's turn takes a step, the others none.
    const asked = ["What is this?", "And who uses it?", "And since when?"];
    for (const text of asked) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await ask(text, app(desk));
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await idle(builder, chat.id);
    }
    const requests = provider.requests.map((sent) => keptBy(sent));
    const earlier = new Set<string>();
    /** The questions in the longest part each request sends that one before it had kept. */
    const read = requests.map((ends) => {
      const found = ends.findLast((end) => earlier.has(end)) ?? "";
      for (const end of ends) {
        earlier.add(end);
      }
      return asked.filter((text) => found.includes(text));
    });

    expect({
      read,
      most: Math.max(...requests.map(({ length }) => length)),
    }).toStrictEqual({
      read: [[], asked.slice(0, 1), asked.slice(0, 2), asked.slice(0, 2)],
      most: 4,
    });
  });

  it("goes on through a restart of its turn, read again for the person, and never into the next question's", async () => {
    const { builder, desk, ledger, stub, chat, ask, told, kept } =
      await twoApps();
    const held = Promise.withResolvers<null>();
    let cut = false;
    const provider = await answeringProvider(async ({ length }) => {
      if (length === 2 && !cut) {
        // This request goes with the restart, and is made again after it.
        cut = true;
        held.resolve(null);
        return await Promise.withResolvers<never>().promise;
      }
      return length === 1
        ? toolStep("searchDocs", { query: "tables" })
        : says("Noted.");
    });
    await ask("What is this?", app(desk));
    await held.promise;
    const during = await kept();
    await restartObject(chatObjectOf(stub, chat.id));
    await vi.waitFor(
      async () => {
        await runDurableObjectAlarm(chatObjectOf(stub, chat.id));
        expect(provider.requests.length).toBeGreaterThan(2);
      },
      { timeout: 60_000 }
    );
    await idle(builder, chat.id);
    await ask("And this?", app(ledger));
    await idle(builder, chat.id);

    expect({
      told: provider.requests.map((sent) => told(sent)),
      // In its turn's own record alone, as it ran.
      during,
      after: await kept(),
    }).toStrictEqual({
      told: [["desk"], ["desk"], ["desk"], ["ledger"]],
      during: 1,
      after: 0,
    });
  });

  it("keeps a question asked with something else open, or with nothing, out of the turn under way", async () => {
    const { builder, desk, ledger, chat, ask, told } = await twoApps();
    const answering = pausedReply(says("Let me look."), 3);
    const updates: ChatUpdate[] = [];
    await builder.api.chats.watch(chat.id, null, (update) => {
      updates.push(update);
    });
    const provider = await answeringProvider(({ length }) =>
      length === 1 ? answering.reply : says("Noted.")
    );
    await ask("What is this?", app(desk));
    await answering.reached;
    const other = await outcome(ask("And this?", app(ledger)));
    const closed = await outcome(ask("And now?"));
    const same = await outcome(ask("And its tables?", app(desk)));
    answering.release();
    await idle(builder, chat.id);
    const asked = () =>
      updates
        .flatMap(({ messages }) => messages)
        .flatMap((message) => (message.role === "user" ? [message.text] : []));
    // The follower hears of the last on its own connection.
    await vi.waitFor(
      () => {
        expect(asked()).toContain("And its tables?");
      },
      { timeout: 10_000 }
    );

    expect({
      other,
      closed,
      same,
      asked: asked(),
      told: provider.requests.map((sent) => told(sent)),
    }).toStrictEqual({
      other: "agent.busy",
      closed: "agent.busy",
      same: "ok",
      asked: ["What is this?", "And its tables?"],
      told: [["desk"], ["desk"]],
    });
  });

  it("is told only of what the person may open, and lets no chat change it that may not", async () => {
    const { builder, desk, ledger, chat, ask, told } = await twoApps();
    const other = await signedInApi(idp, "builder");
    const { id: theirs } = await other.api.apps.create({
      name: `Theirs ${unique()}`,
    });
    const about = crypto.randomUUID();
    const steps = [
      says("Nothing."),
      toolStep("writeFile", { app: ledger, files: { "notes.md": "in" } }),
      says("I can't."),
    ];
    const provider = await answeringProvider(({ length }) => steps[length - 1]);
    await ask("What is this?", app(theirs));
    await idle(builder, chat.id);
    await builder.api.chats.send(about, {
      text: "Note it there.",
      model,
      about: app(desk),
      viewing: app(ledger),
      start: { key: crypto.randomUUID(), title: "Desk" },
    });
    await idle(builder, about);
    const { revision } = await builder.api.drafts.get(app(ledger));

    expect({
      theirs: JSON.stringify(provider.requests[0]?.body).includes(theirs),
      told: told(provider.requests[1]),
      ledger: revision,
    }).toStrictEqual({
      theirs: false,
      told: ["desk", "ledger"],
      ledger: 0,
    });
  });
});
