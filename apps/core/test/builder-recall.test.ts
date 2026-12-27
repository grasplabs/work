import type { ChatPlan } from "@grasp-os/shared/chat-plans";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { addSource, rememberAs } from "../src/brain/index.ts";
import type { SourceReaders } from "../src/brain/index.ts";
import { newTeam } from "./admin-teams.ts";
import {
  chatObjectOf,
  model,
  personalChatsOf,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// One Brain rule across ordinary and builder chats:
// - A person's own chat reads everything they may read (their own store,
//   their teams' knowledge, and the company's), whether answering a question
//   or building an App or workflow.
// - Reading team or personal Brain knowledge never deadlocks draft writes,
//   plan proposals, Build it, or subsequent turns in the same chat.
// - Reading restricted Brain knowledge still marks the chat (`isPrivateRead`)
//   so mutations on shared Apps hold for human review (`mustConfirmForOthers`).

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const word = () => `zq${crypto.randomUUID().replaceAll(/[^a-f]/gu, "")}`;

const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 20_000 }
  );
};

const added = async (text: string, readers: SourceReaders): Promise<void> => {
  await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text,
    readers,
  });
};

const depotOf = async (builder: Person) => {
  const admin = await signedInApi(idp, "admin");
  const teamId = await newTeam(admin, [builder]);
  const depot = word();
  const markers = { own: word(), team: word(), company: word() };
  await added(`Depot ${depot} opens at ${markers.team}.`, {
    kind: "team",
    teamId,
  });
  await added(`Depot ${depot} closes at ${markers.company}.`, {
    kind: "everyone",
  });
  await rememberAs(env, builder.userId, {
    change: crypto.randomUUID(),
    about: { kind: "customer", names: [depot] },
    type: "fact",
    statement: `Depot ${depot} has the key ${markers.own}`,
    quote: `Depot ${depot} has the key ${markers.own}`,
  });
  return { depot, markers };
};

describe("Brain reads in builder and chat-then-build conversations", () => {
  it("reads team, own, and company Brain knowledge in an App chat and saves draft edits without blocking", async () => {
    const builder = await signedInApi(idp, "builder");
    const { depot, markers } = await depotOf(builder);
    const app = await builder.api.apps.create({ name: `Depots ${unique()}` });
    const chat = await startedChat(builder, "Depots");
    const { stub, provider } = await personalChatsOf(
      builder.userId,
      toolStep("writeFile", {
        app: app.id,
        files: { "docs/note.md": `Depot ${depot}` },
      }),
      says("Saved.")
    );
    await builder.api.chats.send(chat.id, {
      text: `When does depot ${depot} open and close? Save it.`,
      model,
      about: { kind: "app", id: app.id },
    });
    await idle(builder, chat.id);

    const seen = JSON.stringify(provider.requests);
    const files = await builder.api.drafts.files({ kind: "app", id: app.id });
    const results = await toolResults(stub, chat.id);
    const writes = results.filter(({ tool }) => tool === "writeFile");
    expect({
      company: seen.includes(markers.company),
      team: seen.includes(markers.team),
      own: seen.includes(markers.own),
      privateRead: await chatObjectOf(stub, chat.id).isPrivateRead(),
      writes: writes.map(({ isError }) => isError),
      saved: files["docs/note.md"],
    }).toStrictEqual({
      company: true,
      team: true,
      own: true,
      privateRead: true,
      writes: [false],
      saved: `Depot ${depot}`,
    });
  });

  it("reads restricted Brain in an ordinary chat, proposes a plan, runs Build it, and writes the App draft in the same chat", async () => {
    const builder = await signedInApi(idp, "builder");
    const { depot, markers } = await depotOf(builder);
    const chat = await startedChat(builder, "Depot question");
    const plan: ChatPlan = {
      parts: [
        {
          kind: "app",
          name: "Depot tracker",
          does: "Every depot with its opening hours and notes.",
        },
      ],
      who: "Operations team",
      markdown: "## What you'll get\n\nEvery depot, with its opening hours.",
    };
    const { stub, provider } = await personalChatsOf(
      builder.userId,
      says("Answered.")
    );
    // Turn 1: ordinary question pulls team & own Brain knowledge.
    await builder.api.chats.send(chat.id, {
      text: `When does depot ${depot} open?`,
      model,
    });
    await idle(builder, chat.id);
    expect(JSON.stringify(provider.requests)).toContain(markers.team);
    await expect(
      chatObjectOf(stub, chat.id).isPrivateRead()
    ).resolves.toBeTruthy();

    // Turn 2: propose a plan in the same chat.
    await personalChatsOf(builder.userId, toolStep("proposePlan", plan));
    await builder.api.chats.send(chat.id, {
      text: `Build an app for depot ${depot}.`,
      model,
    });
    await idle(builder, chat.id);
    const { frames } = await followedChat(
      chatObjectOf(stub, chat.id),
      builder.userId
    );
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    const proposed = frames
      .flatMap(({ messages }) => messages)
      .flatMap((message) =>
        message.role === "assistant" && message.planned !== undefined
          ? [message.planned]
          : []
      )
      .at(-1);
    if (proposed === undefined) {
      throw new Error("Expected a proposed plan");
    }

    // Turn 3: Build it creates the App and writes the draft in the same chat.
    await personalChatsOf(builder.userId, says("Built."));
    const built = await builder.api.chats.build(chat.id, {
      plan: proposed.callId,
      text: "Build it",
      model,
    });
    await idle(builder, chat.id);
    const appId = built.app?.id;
    if (appId === undefined) {
      throw new Error("Expected Build it to create an App");
    }

    // Turn 4: edit the newly built App's draft in the same chat.
    await personalChatsOf(
      builder.userId,
      toolStep("writeFile", {
        app: appId,
        files: { "docs/note.md": `Built ${depot}` },
      }),
      says("Updated.")
    );
    await builder.api.chats.send(chat.id, {
      text: "Save the depot note.",
      model,
    });
    await idle(builder, chat.id);
    const files = await builder.api.drafts.files({ kind: "app", id: appId });
    expect(files["docs/note.md"]).toBe(`Built ${depot}`);
  });
});
