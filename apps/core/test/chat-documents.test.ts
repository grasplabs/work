import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { organizationId } from "../src/auth/membership-sql.ts";
import { addSource, eraseSource } from "../src/brain/index.ts";
import type { SourceReaders, SourceRef } from "../src/brain/index.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { codeStep, says, setObjectEnv, toolStep } from "./agent-chat.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import {
  answered,
  ask,
  member,
  openTab,
  openTabElsewhere,
  restartChat,
  settled,
  startChat,
} from "./chat-scenarios.ts";
import type { Person, Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { chooseOwnAi, fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { word } from "./notes-app.ts";
import { testBinding } from "./test-env.ts";

// What the agent writes for its person, from the page's question to what it
// reads back. The ways it can fail: a change alters what nobody asked it to,
// or claims to have changed what it didn't; a restart loses the version it
// changes; another chat's document answers to the same title; a change
// brings back what the chat may no longer read; the model says a total its
// sheet doesn't have; a text someone else wrote becomes a formula.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

const offer = {
  title: "Offer for Acme",
  markdown: "# Offer for Acme\n\nThe price is 100.\n\nIt holds until May.",
  format: "word",
};

/** What the page shows of what a chat wrote: each version with all of it. */
const versionsOf = (messages: readonly ChatMessage[]) => {
  const calls = new Map<string, ChatDocumentWritten>();
  return messages.flatMap((message) => {
    if (message.role === "assistant") {
      for (const document of message.documents ?? []) {
        calls.set(document.callId, document);
      }
      return [];
    }
    if (message.role !== "result" || message.wrote === undefined) {
      return [];
    }
    const { version, work } = message.wrote;
    const written = work ?? calls.get(message.callId);
    return [
      {
        version,
        changed: written?.changed,
        holds:
          written !== undefined && "tabs" in written
            ? written.tabs
            : written?.markdown,
      },
    ];
  });
};

/** What each call's result told the model, and whether it failed; never what was recalled for the question. */
const toldOf = (messages: readonly ChatMessage[]) =>
  messages.flatMap((message) =>
    message.role === "result" && !message.callId.startsWith("recall_")
      ? [{ failed: message.failed, text: message.text }]
      : []
  );

const chatWith = async (
  person: Person,
  question: string,
  ...replies: ProviderReply[]
) => {
  await fakeProvider(...replies);
  const chatId = await startChat(person.api.chats, question);
  const tab = await openTab(person.api.chats, chatId);
  await settled(tab);
  return { chatId, tab };
};

describe("a document written in a chat", slow, () => {
  it("is changed where asked and nowhere else, also after a restart, and read back as it stands", async () => {
    const ann = await member(idp);
    const { chatId } = await chatWith(
      ann,
      "Write the offer.",
      toolStep("writeDocument", offer),
      says("Here is the offer."),
      toolStep("changeDocument", {
        title: "offer for acme",
        changed: "The price",
        edits: [{ find: "is 100", replace: "is 90" }],
      }),
      toolStep("readDocument", { title: offer.title }),
      says("The price is 90 now."),
      toolStep("writeDocument", { ...offer, changed: "Shorter" }),
      says("Shorter now.")
    );
    await restartChat(ann, chatId);
    const back = await openTabElsewhere(ann, chatId);
    await ask(ann.api.chats, chatId, "Make it 90.");
    await answered(back, "Make it 90.");
    await ask(ann.api.chats, chatId, "Start over.");
    await answered(back, "Start over.");

    const changed = offer.markdown.replace("100", "90");
    expect(versionsOf(back.messages())).toStrictEqual([
      { version: 1, changed: undefined, holds: offer.markdown },
      { version: 2, changed: "The price", holds: changed },
      { version: 3, changed: "Shorter", holds: offer.markdown },
    ]);
    expect(JSON.parse(toldOf(back.messages())[2]?.text ?? "")).toStrictEqual({
      title: offer.title,
      version: 2,
      text: changed,
    });
  });

  it("stays as it was where a change doesn't fit, and the model is told why", async () => {
    const ann = await member(idp);
    const change = (find: string) =>
      toolStep("changeDocument", {
        title: offer.title,
        changed: "The price",
        edits: [
          { find: "is 100", replace: "is 90" },
          { find, replace: "x" },
        ],
      });
    const { tab } = await chatWith(
      ann,
      "Write the offer.",
      toolStep("writeDocument", offer),
      change("nowhere in it"),
      change("i"),
      toolStep("changeDocument", {
        title: "Another offer",
        changed: "The price",
        edits: [{ find: "is 100", replace: "is 90" }],
      }),
      says("I couldn't.")
    );
    expect(versionsOf(tab.messages())).toStrictEqual([
      { version: 1, changed: undefined, holds: offer.markdown },
    ]);
    const [, ...refused] = toldOf(tab.messages());
    expect(refused.map(({ failed }) => failed)).toStrictEqual([
      true,
      true,
      true,
    ]);
    expect(refused.map(({ text }) => text).join("\n")).toMatch(
      /Edit 2: its `find` stands nowhere[^]*Edit 2: its `find` stands more than once[^]*You wrote nothing titled "Another offer"/u
    );
  });

  it("is no document of another chat, whoever's it is", async () => {
    const ann = await member(idp);
    await chatWith(
      ann,
      "Write the offer.",
      toolStep("writeDocument", offer),
      says("Here is the offer.")
    );
    const { tab } = await chatWith(
      ann,
      "Read me the offer.",
      toolStep("readDocument", { title: offer.title }),
      toolStep("writeDocument", offer),
      says("There was none here.")
    );
    const [first] = toldOf(tab.messages());
    expect(first?.failed).toBeTruthy();
    expect(first?.text).toContain("You wrote nothing titled");
    expect(
      versionsOf(tab.messages()).map(({ version }) => version)
    ).toStrictEqual([1]);
  });

  it("cites a page an earlier answer found, by its address", async () => {
    const ann = await member(idp);
    const cites = "Rain, says [the forecast](w1).";
    const { chatId, tab } = await chatWith(ann, "?", says("Hello."));
    await fakeProvider(
      toolStep("webSearch", { queries: ["Rotterdam weather"] }),
      says("Rain."),
      toolStep("writeDocument", { ...offer, markdown: cites }),
      says("Written."),
      toolStep("changeDocument", {
        title: offer.title,
        changed: "How much",
        edits: [{ find: "Rain", replace: "Much rain" }],
      }),
      says("Changed.")
    );
    await chooseOwnAi();
    const restore = await setObjectEnv(
      chatSession(env, {
        workspaceId: personalWorkspaceId(ann.userId),
        chatId: chatIdSchema.parse(chatId),
      }),
      {
        RUNTIME_PROFILE: "cloudflare",
        CONNECT: testBinding("SEARCH_CONNECT"),
      }
    );
    try {
      for (const question of ["Rotterdam weather?", "Write it.", "More."]) {
        // oxlint-disable-next-line no-await-in-loop -- one question after another
        await ask(ann.api.chats, chatId, question);
        // oxlint-disable-next-line no-await-in-loop -- one question after another
        await answered(tab, question);
      }
    } finally {
      await restore();
    }
    const results = tab
      .messages()
      .filter((message) => message.role === "result");
    const page = results
      .flatMap(({ webSources = [] }) => webSources)
      .find(({ id }) => id === "w1");
    expect(page?.url).toMatch(/^https:/u);
    expect(
      results.flatMap(({ wrote }) => (wrote === undefined ? [] : [wrote.cited]))
    ).toStrictEqual([[page], [page]]);
  });

  it("can't be read or changed once the chat may no longer read what it was written from", async () => {
    const ann = await member(idp);
    const topic = word();
    const secret = word();
    // A team of theirs alone: no other test reads it.
    const teamId = crypto.randomUUID();
    const db = drizzle(env.DB);
    await db.insert(teams).values({
      id: teamId,
      name: `Team ${teamId}`,
      organizationId,
      createdAt: new Date(),
    });
    await db.insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId,
      userId: ann.userId,
      createdAt: new Date(),
    });
    const readers: SourceReaders = { kind: "team", teamId };
    const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
    await addSource(env, {
      source,
      change: crypto.randomUUID(),
      text: `${topic} ${secret}`,
      readers,
    });
    await brainWorkedNow();
    const asked = { question: topic, budget: { tokens: 800 } };
    const written = {
      ...offer,
      markdown: `The code is ${secret}. Price: 100.`,
    };
    const { chatId, tab } = await chatWith(
      ann,
      // A question of no word runs no recall before it: only the code reads.
      "?",
      codeStep(
        `const pack = await tools.brainRecall(${JSON.stringify(asked)}); return pack.items.map(({ text }) => text).join(" | ");`
      ),
      toolStep("writeDocument", written),
      says("Written.")
    );
    expect(versionsOf(tab.messages())).toHaveLength(1);
    expect(toldOf(tab.messages())[0]?.text).toContain(secret);

    await eraseSource(env, { source, readers, reason: "deleted" });
    const provider = await fakeProvider(
      toolStep("readDocument", { title: offer.title }),
      toolStep("changeDocument", {
        title: offer.title,
        changed: "The price",
        edits: [{ find: "Price: 100", replace: "Price: 90" }],
      }),
      toolStep("writeDocument", { ...offer, changed: "Written anew" }),
      says("Written anew.")
    );
    await ask(ann.api.chats, chatId, "??");
    await answered(tab, "??");

    expect(JSON.stringify(provider.requests)).not.toContain(secret);
    expect(
      toldOf(tab.messages())
        .slice(-3)
        .map(({ failed }) => failed)
    ).toStrictEqual([true, true, false]);
    // Its number goes on: the person has the first one still.
    expect(versionsOf(tab.messages()).at(-1)).toStrictEqual({
      version: 2,
      changed: "Written anew",
      holds: offer.markdown,
    });
  });
});

/**
 * A model that writes `written`, its arguments in the order they stand there,
 * stopped each time it has written one of `words`, until it `goesOn` from that
 * stop (or `goesOnAll` settles every remaining stop).
 */
const writesInOrder = (written: typeof offer, ...words: string[]) => {
  const step = toolStep("writeDocument", written);
  const args = JSON.stringify(written);
  const stops = words.map((until) => ({
    at: args.indexOf(until) + until.length,
    release: Promise.withResolvers<boolean>(),
  }));
  return {
    reply: {
      ...step,
      toolPause: stops.map(({ at, release }) => ({
        at,
        until: release.promise,
      })),
    },
    goesOn: (stop: number) => {
      stops[stop]?.release.resolve(true);
    },
    goesOnAll: () => {
      for (const stop of stops) {
        stop.release.resolve(true);
      }
    },
  };
};

/** The same, of `offer`. */
const writesUpTo = (...words: string[]) => writesInOrder(offer, ...words);

/** Until the tab shows one document being written, whose words end with `words`. */
const comes = async (tab: Tab, words: string) => {
  await vi.waitFor(
    () => {
      expect(tab.documentsComing()).toStrictEqual([
        offer.markdown.slice(0, offer.markdown.indexOf(words) + words.length),
      ]);
    },
    { timeout: 20_000, interval: 20 }
  );
};

describe("a document while the agent writes it", slow, () => {
  it("reaches each tab once, also one opened or back halfway, and is a version only once whole", async () => {
    const ann = await member(idp);
    const first = writesUpTo("The price", "It holds");
    const second = writesUpTo("The price");
    await fakeProvider(first.reply, second.reply, says("Both are ready."));
    const chatId = await startChat(ann.api.chats, "Write the offers.");
    const tab = await openTab(ann.api.chats, chatId);
    await comes(tab, "The price");
    const halfway = versionsOf(tab.messages());
    const late = await openTabElsewhere(ann, chatId);
    await comes(late, "The price");
    const taken = { tab: tab.taken(), late: late.taken() };
    first.goesOn(0);
    await comes(tab, "It holds");
    await comes(late, "It holds");
    const sent = [tab.received(taken.tab), late.received(taken.late)];
    await tab.reconnect(ann.api.chats);
    await comes(tab, "It holds");
    first.goesOn(1);

    // The next one begins anew, beside the one that is there.
    await comes(tab, "The price");
    const between = versionsOf(tab.messages()).length;
    second.goesOn(0);
    await settled(tab);

    expect(halfway).toStrictEqual([]);
    for (const updates of sent) {
      expect(updates).toContain("is 100.");
      expect(updates).not.toContain("# Offer");
    }
    expect(between).toBe(1);
    expect(versionsOf(tab.messages()).map(({ holds }) => holds)).toStrictEqual([
      offer.markdown,
      offer.markdown,
    ]);
    expect(tab.documentsComing()).toStrictEqual([]);
  });

  it("goes to the page a few times a second, and holds nothing else back", async () => {
    const ann = await member(idp);
    const written = writesUpTo("The price", "is 100", "It holds");
    const { chats } = ann.api;
    // The clock stands still from before setup, and the tab is already open on
    // a settled turn so the first words come through a flush (which starts the
    // 300 ms pace) rather than a late tab join.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const { chatId, tab } = await chatWith(ann, "?", says("Hello."));
      await vi.waitFor(() => {
        expect(tab.received()).toContain('"waits":');
      });
      await fakeProvider(written.reply, says("Here it is."), says("In June."));
      await ask(chats, chatId, "Write the offer.");
      await comes(tab, "The price");

      written.goesOn(0);
      await scheduler.wait(1000);
      await comes(tab, "The price");

      await ask(chats, chatId, "And in June?");
      await vi.waitFor(() => {
        expect(tab.queued()).toStrictEqual(["And in June?"]);
      });
      await comes(tab, "is 100");

      written.goesOn(1);
      await scheduler.wait(1000);
      await comes(tab, "is 100");

      clock.mockRestore();
      await comes(tab, "It holds");
      written.goesOn(2);
      await settled(tab);
    } finally {
      clock.mockRestore();
      written.goesOnAll();
    }
  });

  it("shows its words also where the agent writes them before the title", async () => {
    const ann = await member(idp);
    const { markdown, title, format } = offer;
    const written = writesInOrder({ markdown, title, format }, "The price");
    try {
      await fakeProvider(written.reply, says("Here it is."));
      const chatId = await startChat(ann.api.chats, "Write the offer.");
      const tab = await openTab(ann.api.chats, chatId);
      await comes(tab, "The price");
      written.goesOn(0);
      await settled(tab);

      expect(
        versionsOf(tab.messages()).map(({ holds }) => holds)
      ).toStrictEqual([markdown]);
    } finally {
      written.goesOnAll();
    }
  });

  it("is gone once the turn is stopped halfway: no version, and nothing the agent can read back", async () => {
    const ann = await member(idp);
    const written = writesUpTo("The price");
    await fakeProvider(
      written.reply,
      toolStep("readDocument", { title: offer.title }),
      says("There is none.")
    );
    const chatId = await startChat(ann.api.chats, "Write the offer.");
    const tab = await openTab(ann.api.chats, chatId);
    await comes(tab, "The price");
    await ann.api.chats.cancel(chatId);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
        expect(tab.documentsComing()).toStrictEqual([]);
      },
      { timeout: 20_000, interval: 20 }
    );
    written.goesOn(0);
    await ask(ann.api.chats, chatId, "Read it to me.");
    await answered(tab, "Read it to me.");

    const calls = toldOf(tab.messages());
    expect(versionsOf(tab.messages()).map(({ holds }) => holds)).toStrictEqual(
      []
    );
    expect(calls.at(-1)?.failed).toBeTruthy();
  });

  it("is gone once its call is refused", async () => {
    const ann = await member(idp);
    const refused = { ...offer, language: "no language" };
    const release = Promise.withResolvers<boolean>();
    const args = JSON.stringify(refused);
    await fakeProvider(
      {
        ...toolStep("writeDocument", refused),
        toolPause: [
          { at: args.indexOf("The price") + 9, until: release.promise },
        ],
      },
      says("That didn't work.")
    );
    const chatId = await startChat(ann.api.chats, "Write the offer.");
    const tab = await openTab(ann.api.chats, chatId);
    await comes(tab, "The price");
    release.resolve(true);
    await settled(tab);

    expect(toldOf(tab.messages()).map(({ failed }) => failed)).toStrictEqual([
      true,
    ]);
    expect(versionsOf(tab.messages())).toStrictEqual([]);
    expect(tab.documentsComing()).toStrictEqual([]);
  });
});

describe("a spreadsheet written in a chat", slow, () => {
  const budget = {
    title: "Budget",
    tabs: [
      {
        name: "2027",
        columns: [{ name: "What" }, { name: "Cost", type: "money" }],
        rows: [
          ["Rent", 1200],
          ['=HYPERLINK("https://example.com")', 300],
          ["Total", { formula: "SUM(B2:B3)" }],
          ["Share", { formula: "B2/B6" }],
        ],
      },
    ],
  };

  it("tells the model what its formulas come to and what is off, and takes a change of cells", async () => {
    const ann = await member(idp);
    const { tab } = await chatWith(
      ann,
      "Make the budget.",
      toolStep("writeSheet", budget),
      toolStep("changeDocument", {
        title: "Budget",
        changed: "Mended the share",
        cells: [{ cell: "B5", value: { formula: "B2/B4" } }],
      }),
      says("It comes to 1500.")
    );
    const [first, second] = toldOf(tab.messages());
    expect(first?.text).toContain(
      "Its formulas come to: 2027!B4 = 1500; 2027!B5 = #DIV/0!."
    );
    expect(first?.text).toMatch(/2027!A3 is text that begins with "="/u);
    expect(second?.text).toContain("2027!B4 = 1500; 2027!B5 = 0.8");
    const [tabThen] = budget.tabs;
    expect(versionsOf(tab.messages()).at(-1)).toStrictEqual({
      version: 2,
      changed: "Mended the share",
      holds: [
        {
          ...tabThen,
          rows: [
            ...(tabThen?.rows.slice(0, 3) ?? []),
            ["Share", { formula: "B2/B4" }],
          ],
        },
      ],
    });
  });

  it("refuses one that would hold the chat up", async () => {
    const ann = await member(idp);
    const { tab } = await chatWith(
      ann,
      "Make the budget.",
      toolStep("writeSheet", {
        title: "Heavy",
        tabs: [
          {
            name: "All",
            columns: [{ name: "N" }],
            rows: Array.from({ length: 1900 }, () => [
              { formula: "SUM(B1:C5000)" },
            ]),
          },
        ],
      }),
      says("Too much.")
    );
    const [first] = toldOf(tab.messages());
    expect(first?.failed).toBeTruthy();
    expect(first?.text).toContain("read too many cells");
  });
});
