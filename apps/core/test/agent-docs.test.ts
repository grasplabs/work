/// <reference types="vite-plus/client" />
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import type { AskedQuestion } from "../src/chat-turn.ts";
import {
  askIn,
  codeStep,
  model,
  personalChatsOf,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider, fakeProviderFor } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// What the chat's agent builds from: the SDK docs of the release its
// deployment runs, never the SDK's sources or a blueprint's files. The
// ways it can fail: the agent reads guides that no longer say what the
// docs say (copied by hand, or built from older docs), so it writes code
// to a shape the release doesn't have; its docs tools read something other
// than this deployment's own docs (a newer version elsewhere, another of
// core's static files by a path it made up, or the frontend's page in
// place of one the release lacks); the guides reach the model past what
// differs between chats, so no chat's cache serves another; everyone, or
// every chat of a builder, waits on tens of thousands of tokens of docs,
// building or not; a chat that builds goes without them, or loses them
// again; a chat without them has nothing cached for other chats, or
// doesn't know to read them once it comes to build; or one that comes to
// build later has its whole conversation read anew.
//
// The docs tools read core's static files, where the tests' stand-in of
// the docs' build is (fixtures/assets/docs), whose own output the docs'
// tests check (apps/docs/build.test.ts).

const idp = mockIdp();

/** The guides, as the docs keep them: what the agent's copy is built from. */
const guideFiles = import.meta.glob<string>("../../docs/content/guides/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** A guide's Markdown, without its frontmatter: what a reader reads. */
const bodyOf = (page: string): string =>
  page.slice(page.indexOf("\n---\n", 3) + "\n---\n".length).trim();

/** The guides, by whether a chat that builds an App needs them. */
const guides = {
  building: Object.entries(guideFiles)
    .filter(([file]) => !file.endsWith("/connectors.md"))
    .map(([, page]) => bodyOf(page)),
  connector: Object.entries(guideFiles)
    .filter(([file]) => file.endsWith("/connectors.md"))
    .map(([, page]) => bodyOf(page)),
};

/** Which guides `text` holds, each kind all of them or none. */
const guidesIn = (text: string): Record<keyof typeof guides, boolean> => {
  const holds = (kind: readonly string[]): boolean => {
    const held = kind.filter((guide) => text.includes(guide));
    expect([0, kind.length]).toContain(held.length);
    return held.length > 0;
  };
  return {
    building: holds(guides.building),
    connector: holds(guides.connector),
  };
};

const requestSchema = z.object({
  system: z.array(
    z.object({
      text: z.string(),
      cache_control: z.object({ type: z.string() }).optional(),
    })
  ),
  tools: z.array(z.object({ name: z.string() })),
});

/** A request's system prompt, whole and as its blocks, and the tools it offered. */
const sent = (body: unknown) => {
  const { system, tools } = requestSchema.parse(body);
  return {
    blocks: system,
    system: system.map(({ text }) => text).join("\n"),
    tools: tools.map(({ name }) => name),
    /** Whether each block has a cache breakpoint at its end. */
    cached: system.map(
      ({ cache_control: breakpoint }) => breakpoint !== undefined
    ),
  };
};

const hitsSchema = z.array(
  z.object({ path: z.string(), title: z.string(), lines: z.array(z.string()) })
);

describe("the docs the chat's agent builds from", () => {
  it("leaves the guides out of a builder's plain chats, which are told to read them, and caches what those chats share", async () => {
    const builder = await signedInApi(idp, "builder");
    const { provider, newChat } = await personalChatsOf(
      builder.userId,
      says("Hello."),
      says("Two are new.")
    );
    const first = await newChat();
    const second = await newChat();

    await first.ask("hi");
    await second.ask("check my emails");

    const [one, two] = provider.requests.map(({ body }) => sent(body));
    if (one === undefined || two === undefined) {
      throw new Error("Each chat asked the model once.");
    }
    const [shared, own] = one.blocks;
    expect({
      guides: [one, two].map(({ system }) => guidesIn(system)),
      // Every guide by its path, which `readDocs` reads.
      unlisted: Object.keys(guideFiles).filter(
        (file) =>
          shared?.text.includes(
            `\`/guides/${file.replaceAll(/^.*\/|\.md$/gu, "")}\`: `
          ) !== true
      ),
      tools: ["searchDocs", "readDocs"].every((name) =>
        one.tools.includes(name)
      ),
      // The instructions and the chat's APIs (pi's code mode section: the
      // tools its scripts call), cached on their own; memory, skills and
      // whose chat it is after them, cached for the chat.
      cached: one.cached,
      sharedEnds: shared?.text.endsWith("</codemode>"),
      sharedHasApis: shared?.text.includes("Tools scripts can call"),
      ownHasPerson: own?.text.includes("<person>"),
      sharedHasPerson: shared?.text.includes("<person>"),
      samePrefix: two.blocks[0]?.text === shared?.text,
    }).toStrictEqual({
      guides: [
        { building: false, connector: false },
        { building: false, connector: false },
      ],
      unlisted: [],
      tools: true,
      cached: [true, true],
      sharedEnds: true,
      sharedHasApis: true,
      ownHasPerson: true,
      sharedHasPerson: false,
      samePrefix: true,
    });
  });

  it("carries the guides, as written, from the first question of a chat that builds, cached for every other that does", async () => {
    const builder = await signedInApi(idp, "builder");
    const { provider, newChat } = await personalChatsOf(
      builder.userId,
      says("Hello."),
      says("What should it track?"),
      says("What should it send?"),
      says("Which API?")
    );
    const asked = async (text: string) => {
      const { ask } = await newChat();
      await ask(text);
      return sent(provider.requests.at(-1)?.body);
    };

    const plain = await asked("hi");
    const app = await asked("Build me an app to track our invoices.");
    const workflow = await asked("Maak een workflow die me elke week mailt.");
    const connector = await asked("Create a connector for Acme's API.");

    const [told, guide] = app.blocks;
    expect({
      app: guidesIn(app.system),
      workflow: guidesIn(workflow.system),
      connector: guidesIn(connector.system),
      // What every chat is told, then the guides, each a block of its own
      // that others cached, with the breakpoint on the last.
      told: [app, workflow, connector].every(
        ({ blocks }) => blocks[0]?.text === plain.blocks[0]?.text
      ),
      toldEnds: told?.text.endsWith("</codemode>"),
      guidesAlone:
        guide?.text.startsWith("<guides>") === true &&
        guide.text.endsWith("</guides>"),
      sameGuides: [workflow, connector].every(
        ({ blocks }) => blocks[1]?.text === guide?.text
      ),
      cached: [app.cached, workflow.cached, connector.cached],
      tools: [app, workflow, connector].every(
        ({ tools }) => tools.join(",") === plain.tools.join(",")
      ),
    }).toStrictEqual({
      app: { building: true, connector: false },
      workflow: { building: true, connector: false },
      connector: { building: true, connector: true },
      told: true,
      toldEnds: true,
      guidesAlone: true,
      sameGuides: true,
      cached: [
        [false, true, true],
        [false, true, true],
        [false, false, true, true],
      ],
      tools: true,
    });
  });

  it("carries the guides whatever is asked where the chat is there to build: on an App, in Plan mode, started to make one, once Build it made one", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const { stub, provider } = await personalChatsOf(
      builder.userId,
      ...Array.from({ length: 5 }, () => says("Sure."))
    );
    const about = { id: app.id, name: app.name };
    const asked = async (
      question: Partial<AskedQuestion>,
      make?: { kind: "app" }
    ) => {
      const chat = await startedChat(builder, "Board", { make });
      await askIn(stub, chat.id, { text: "Go on.", model, ...question });
      return guidesIn(sent(provider.requests.at(-1)?.body).system).building;
    };

    expect({
      subject: await asked({ about: { kind: "app", id: app.id } }),
      plan: await asked({
        about: { kind: "app", id: app.id },
        planMode: true,
      }),
      // A page visit alone builds nothing.
      viewing: await asked({ viewing: { kind: "app", id: app.id } }),
      make: await asked({}, { kind: "app" }),
      built: await asked({ built: { plan: "call_plan", app: about } }),
    }).toStrictEqual({
      subject: true,
      plan: true,
      viewing: false,
      make: true,
      built: true,
    });
  });

  it("gives a plain chat that comes to build the guides from its next turn on, after all it was told before, and keeps them", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const { provider, newChat } = await personalChatsOf(
      builder.userId,
      says("Hello."),
      // It comes to build within a turn whose question didn't say so.
      toolStep("readDocs", { path: "/guides/pages" }),
      toolStep("writeFile", {
        app: app.id,
        files: {
          "src/routes/index.tsx": [
            'import { createFileRoute } from "@tanstack/react-router";',
            "",
            "const Board = () => <main>Note</main>;",
            "",
            'export const Route = createFileRoute("/")({ component: Board });',
            "",
          ].join("\n"),
        },
      }),
      says("Written."),
      says("You're welcome."),
      codeStep('return await tools.connectorBuildCreate({ title: "Acme" });'),
      says("Made."),
      says("Bye.")
    );
    const { ask } = await newChat();
    const turn = async (text: string) => {
      const before = provider.requests.length;
      await ask(text);
      const first = provider.requests[before];
      const { blocks, system, cached } = sent(first?.body);
      return { blocks, system, cached, guides: guidesIn(system) };
    };

    const plain = await turn("hi");
    const pivots = await turn("The board needs a note, put one in.");
    const building = await turn("Thanks!");
    const connects = await turn("Now Acme, so we can reach it.");
    const later = await turn("That was all.");

    expect({
      guides: [plain, pivots, building, connects, later].map(
        (each) => each.guides
      ),
      // What it was told before comes first, unchanged: still cached.
      keeps: [building, later].map(({ system }) =>
        system.startsWith(plain.system)
      ),
      keepsGuides: later.system.startsWith(building.system),
      cached: later.cached,
    }).toStrictEqual({
      guides: [
        { building: false, connector: false },
        { building: false, connector: false },
        { building: true, connector: false },
        { building: true, connector: false },
        { building: true, connector: true },
      ],
      keeps: [true, true],
      keepsGuides: true,
      cached: [true, true],
    });
  });

  it("keeps the first turn's App guides and a later connector guide in place after background compaction", async () => {
    const builder = await signedInApi(idp, "builder");
    const { newChat } = await personalChatsOf(builder.userId);
    const { ask } = await newChat();
    const summary = "The invoice project is underway.";
    const provider = await answeringProvider((requests) => {
      if (
        JSON.stringify(requests.at(-1)?.body).includes(
          "context summarization assistant"
        )
      ) {
        return says(summary);
      }
      // Leave enough recent text for pi to summarize both questions,
      // with usage in the background range of this model's 200k window.
      return requests.length === 2
        ? { ...says("Details ".repeat(10_000)), inputTokens: 165_000 }
        : says("Noted.");
    });

    await ask("Build an app for invoices.");
    await ask("Create a connector for Acme.");
    await ask("Go on.");
    await ask("Thanks!");

    const before = sent(provider.requests[1]?.body);
    const last = provider.requests.at(-1)?.body;
    const after = sent(last);
    expect(JSON.stringify(last)).toContain(summary);
    expect(guidesIn(after.system)).toStrictEqual({
      building: true,
      connector: true,
    });
    expect(after.blocks).toStrictEqual(before.blocks);
  });

  it("gives them to a model that takes instructions within a conversation there, its first ones as they were", async () => {
    const builder = await signedInApi(idp, "builder");
    const taking = "anthropic/claude-opus-4-8";
    const { stub, newChat } = await personalChatsOf(builder.userId);
    const provider = await fakeProviderFor(
      [taking],
      says("Hello."),
      says("What should it track?")
    );
    const { chat } = await newChat();

    await askIn(stub, chat.id, { text: "hi", model: taking });
    await askIn(stub, chat.id, {
      text: "Build me an app to track our invoices.",
      model: taking,
    });

    const [plain, building] = provider.requests.map(({ body }) => ({
      system: sent(body).blocks,
      messages: JSON.stringify(
        z.object({ messages: z.array(z.unknown()) }).parse(body).messages
      ),
    }));
    expect({
      system: building?.system,
      given: building?.messages.includes("<guides>"),
    }).toStrictEqual({ system: plain?.system, given: true });
  });

  it("gives no docs to someone who doesn't build", async () => {
    const user = await signedInApi(idp, "user");
    const { provider, newChat } = await personalChatsOf(
      user.userId,
      says("Hello.")
    );
    const { ask } = await newChat();

    await ask("Hi");

    const [request] = provider.requests.map(({ body }) => sent(body));
    expect({
      docs: request?.system.includes("<docs>"),
      tools: request?.tools.filter((name) => name.endsWith("Docs")),
    }).toStrictEqual({ docs: false, tools: [] });
  });

  it("searches and reads this deployment's own docs, by their paths or links, and nothing else of its static files", async () => {
    const builder = await signedInApi(idp, "builder");
    const { stub, newChat } = await personalChatsOf(
      builder.userId,
      toolStep("searchDocs", { query: "query reads" }),
      toolStep("readDocs", {
        path: "/reference/server",
        fromLine: 3,
        toLine: 5,
      }),
      // The link as the page writes it.
      toolStep("readDocs", { path: "/docs/guides/pages#reading" }),
      toolStep("readDocs", { path: "/" }),
      toolStep("readDocs", { path: "/guides/unwritten" }),
      toolStep("readDocs", { path: "/inline-hashes.json" }),
      toolStep("readDocs", { path: "/../index.html" }),
      toolStep("readFile", { path: "@grasp-os/sdk/src/server.ts" }),
      says("Read.")
    );
    const { chat, ask } = await newChat();

    await ask("How does a Page read?");

    const [search, part, linked, first, unwritten, hashes, outside, source] =
      await toolResults(stub, chat.id);
    expect({
      search: hitsSchema
        .parse(JSON.parse(search?.text ?? "[]"))
        .find(({ path }) => path === "/reference/server"),
      part: part?.text,
      linked: linked?.text,
      first: first?.text,
      // Never the frontend's page in place of one the release lacks.
      unwritten: {
        isError: unwritten?.isError,
        frontend: unwritten?.text.includes("<html"),
      },
      hashes: {
        isError: hashes?.isError,
        names: hashes?.text.includes("/reference/server"),
      },
      outside: outside?.isError,
      // The SDK's sources are no file the agent reads.
      source: source?.isError,
    }).toStrictEqual({
      search: {
        path: "/reference/server",
        title: "@grasp-os/sdk/app/server",
        lines: [
          "5: ### query",
          "7: Declares a query: a server function that reads, as [a Page](/docs/guides/pages#reading) calls it.",
        ],
      },
      part: "## Functions\n\n### query\n\n[Lines 3 to 5 of 8. Read on with fromLine: 6.]",
      linked: "# Pages\n\nA Page reads with `useQuery`.\n",
      first:
        "# Introduction\n\nGrasp runs Apps and workflows in its own deployment.\n",
      unwritten: { isError: true, frontend: false },
      hashes: { isError: true, names: true },
      outside: true,
      source: true,
    });
  });

  it("answers a query nothing in the docs matches with where to look instead", async () => {
    const builder = await signedInApi(idp, "builder");
    const { stub, newChat } = await personalChatsOf(
      builder.userId,
      toolStep("searchDocs", { query: "zygomorphic" }),
      says("Nothing.")
    );
    const { chat } = await newChat();

    await askIn(stub, chat.id, { text: "Anything on this?", model });

    const [search] = await toolResults(stub, chat.id);
    expect({
      isError: search?.isError,
      reference: search?.text.includes("/reference"),
    }).toStrictEqual({ isError: false, reference: true });
  });
});
