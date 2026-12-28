import { personalBrainOf } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { memberOf } from "../src/auth/identity.ts";
import { addSource, rememberAs } from "../src/brain/index.ts";
import { startAction, undoAction } from "../src/channels/cards.tsx";
import { inertOn } from "../src/channels/inert-text.ts";
import { say } from "../src/channels/words.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { inJurisdiction, workspace } from "../src/platform/durable-objects.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import {
  createWorkflowResource,
  setWorkflowAskable,
} from "../src/workflows/resources.ts";
import { codeStep, keptAnswersOf, says, toolStep } from "./agent-chat.ts";
import { chatIdsOf } from "./code-step-trace.ts";
import { mockIdp } from "./idp.ts";
import { attacks, ordinary } from "./inert-answers.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { anyNamesOf, greetingOf } from "./json-workflow-apps.ts";
import { fakeProvider } from "./model-provider.ts";
import { withRecallClock } from "./recall-clock.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import {
  slackSawIn,
  post,
  messageFrom,
  pressFrom,
  linkedPerson,
  marker,
} from "./slack-webhook.ts";
import { startedThrough } from "./started-chats.ts";
import {
  memberAnsweredBy,
  messageFrom as teamsMessageFrom,
  post as postToTeams,
  reached,
  watched,
} from "./teams-webhook.ts";
import { publishDefinition } from "./workflow-publishing.ts";

const idp = mockIdp();

watched();

/** The titles of a person's chats in Grasp, as their list shows them. */
const listedFor = async (
  api: Awaited<ReturnType<typeof linkedPerson>>["api"]
) => {
  const listed = await api.chats.list();
  return listed.map(({ title }) => title);
};

describe("a linked person's question in Slack", () => {
  it("gets the same answer as the same question in Teams, in a conversation no list in Grasp shows", async () => {
    const answer =
      "Parental leave lasts sixteen weeks, as the leave policy and the HR page say.";
    const { slackUser, api } = await linkedPerson(idp);
    // One provider for the organization: it answers both chats.
    const provider = await fakeProvider(says(answer), says(answer));
    const question = "How long is parental leave?";
    const fromSlack = messageFrom(slackUser);
    fromSlack.event.text = question;
    await post(fromSlack, { caught: false });

    const inTeams = await memberAnsweredBy(idp, provider);
    await postToTeams(teamsMessageFrom(inTeams.teams, { text: question }));

    const slackPosts = await slackSawIn(fromSlack.event.channel);
    const { activities } = await reached(inTeams.teams.conversation);
    const teamsAnswer = JSON.stringify(
      activities.filter(({ type }) => type === "message")
    );
    // A conversation in a chat app is never a chat in Grasp: each
    // person's list holds only what they started in Grasp itself.
    await startedThrough(api.chats, "Leave questions");
    expect({
      // Posted once, whole.
      slack: slackPosts.some(
        ({ method, fields, authorized }) =>
          method === "chat.postMessage" &&
          authorized &&
          JSON.stringify(fields).includes(answer)
      ),
      teams: teamsAnswer.includes(answer),
      listedForSlackPerson: await listedFor(api),
      listedForTeamsPerson: await listedFor(inTeams.api),
    }).toStrictEqual({
      slack: true,
      teams: true,
      listedForSlackPerson: ["Leave questions"],
      listedForTeamsPerson: [],
    });
  });

  it("is answered when a file comes with it, after the line that files can't be read here", async () => {
    const answer = `Leave lasts sixteen weeks ${unique()}.`;
    const { slackUser } = await linkedPerson(idp);
    await fakeProvider(says(answer));
    // A file shared in a direct message, as Slack sends one.
    const asked = messageFrom(slackUser, {
      extra: {
        subtype: "file_share",
        files: [
          {
            id: `F${unique().toUpperCase()}`,
            name: "leave.pdf",
            mimetype: "application/pdf",
            size: 1024,
            url_private: "https://files.slack.com/files-pri/TACME-F1/leave.pdf",
          },
        ],
      },
    });
    asked.event.text = "How long is parental leave?";
    await post(asked, { caught: false });

    const posted = await slackSawIn(asked.event.channel);
    const said = posted
      .filter(({ method }) => method === "chat.postMessage")
      .flatMap(({ fields }) => {
        const shown = JSON.stringify(fields);
        if (shown.includes(answer)) {
          return ["answer"];
        }
        return shown.includes(say("filesUnread", "en")) ? ["file"] : [];
      });
    expect(said).toStrictEqual(["file", "answer"]);
  });

  it("posts an answer with its indentation as the model wrote it, after a blank line too", async () => {
    const answer =
      "Here:\n\n```python\ndef f():\n    x = 1\n\n    return x\n```\n\n- a\n\n  - nested b";
    const { slackUser } = await linkedPerson(idp);
    await fakeProvider(says(answer));
    const asked = messageFrom(slackUser);
    asked.event.text = "Show me f.";
    await post(asked, { caught: false });

    const posted = await slackSawIn(asked.event.channel);
    const said = JSON.stringify(
      posted.filter(({ method }) =>
        ["chat.postMessage", "chat.update"].includes(method)
      )
    );
    expect({
      returnIndented: said.includes(String.raw`\n    return x`),
      nestedIndented: said.includes(String.raw`\n  - nested b`),
    }).toStrictEqual({ returnIndented: true, nestedIndented: true });
  });

  it("goes on with what was said before, in a conversation whose address answers as a chat that doesn't exist", async () => {
    const badge = `badge-${unique()}`;
    const { slackUser, api, userId } = await linkedPerson(idp);
    const provider = await fakeProvider(says("Noted."), says(`It's ${badge}.`));
    const channel = `D${unique().toUpperCase()}`;
    const told = messageFrom(slackUser, { channel });
    told.event.text = `My badge is ${badge}.`;
    await post(told, { caught: false });
    const asked = messageFrom(slackUser, { channel });
    asked.event.text = `What is my badge? ${unique()}`;
    await post(asked, { caught: false });

    const [conversation] = await chatIdsOf(
      workspace(env, personalWorkspaceId(userId)),
      userId,
      "slack"
    );
    if (conversation === undefined) {
      throw new Error("Expected the Slack conversation to be kept");
    }
    const answering = provider.requests
      .map(({ body }) => JSON.stringify(body))
      .filter(
        (body) =>
          body.includes(asked.event.text) &&
          !body.includes("You sort one message a person sent to Stephen")
      );
    expect({
      remembered:
        answering.length > 0 && answering.every((body) => body.includes(badge)),
      listed: await listedFor(api),
      opened: await outcome(api.chats.summary(conversation.id)),
      followed: await outcome(
        api.chats.watch(conversation.id, null, () => {
          // Nothing is ever pushed for it.
        })
      ),
    }).toStrictEqual({
      remembered: true,
      listed: [],
      opened: await outcome(api.chats.summary(crypto.randomUUID())),
      followed: await outcome(
        api.chats.watch(crypto.randomUUID(), null, () => {
          // Nothing is ever pushed for it either.
        })
      ),
    });
  });
});

/** The text of the first block of `blocks`, as Slack's API got them. */
const firstBlockText = (blocks: unknown): string | undefined => {
  const parsed = z
    .array(z.object({ text: z.object({ text: z.string(), type: z.string() }) }))
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return parsed.data?.[0]?.text.text;
};

/** A `<` or `>`, or an `&` that starts none of Slack's three escapes. */
const unescapedInSlack = /[<>]|&(?!amp;|lt;|gt;)/u;

/** Every character but the white space between them, in order. */
const ink = (text: string): string => text.replaceAll(/\s/gu, "");

/** Every section's text in `blocks`, as Slack's API got them, in order. */
const sectionTextsOf = (blocks: unknown): string[] => {
  const parsed = z
    .array(
      z
        .object({
          type: z.string(),
          text: z.object({ text: z.string() }).optional(),
        })
        .loose()
    )
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return (parsed.data ?? []).flatMap(({ type, text }) =>
    type === "section" && text !== undefined ? [text.text] : []
  );
};

/**
 * Every text `blocks` shows, as Slack's API got them, in order: each
 * section's, and each element of a muted line's (a context block), each
 * of which Slack takes to 3,000 characters.
 */
const shownTextsOf = (blocks: unknown): string[] => {
  const parsed = z
    .array(
      z
        .object({
          type: z.string(),
          text: z.object({ text: z.string() }).optional(),
          elements: z.array(z.object({ text: z.unknown() }).loose()).optional(),
        })
        .loose()
    )
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return (parsed.data ?? []).flatMap(({ type, text, elements }) => {
    if (type === "section") {
      return text === undefined ? [] : [text.text];
    }
    return type === "context"
      ? (elements ?? []).flatMap((element) =>
          typeof element.text === "string" ? [element.text] : []
        )
      : [];
  });
};

describe("a linked person's answer in Slack", () => {
  it("is posted whole over several messages when too long for one, Slack's own syntax escaped in each, no section cut", async () => {
    const sentence =
      "Tom & Jerry's <b>invoices</b> are at [the list](https://e.test). ";
    const answer = Array.from(
      { length: 30 },
      (_, at) => `${at}. ${sentence.repeat(40).trim()}`
    ).join("\n\n");
    const { slackUser } = await linkedPerson(idp);
    await fakeProvider(says(answer));
    const message = messageFrom(slackUser);
    message.event.text = "Tell me about the invoices.";
    await post(message, { caught: false });

    const seen = await slackSawIn(message.event.channel);
    const posts = seen.filter(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        // Not the card offering their own Microsoft 365 (connect-own.ts).
        !JSON.stringify(fields).includes("/connect-microsoft")
    );
    const sections = posts.flatMap(({ fields }) =>
      sectionTextsOf(fields.blocks)
    );
    expect({
      several: posts.length > 1,
      whole: ink(sections.join("")) === ink(inertOn("slack")(answer)),
      unescaped: sections.filter((section) => unescapedInSlack.test(section))
        .length,
      eachWithin: sections.every((section) => section.length <= 3000),
    }).toStrictEqual({
      several: true,
      whole: true,
      unescaped: 0,
      eachWithin: true,
    });
  });

  it("is posted once, on a card, previews off, never updated, Slack's own syntax escaped, and kept as written", async () => {
    const { userId, slackUser } = await linkedPerson(idp);
    await fakeProvider(says(attacks));
    const message = messageFrom(slackUser);
    message.event.text = "How does leave work?";
    await post(message, { caught: false });

    const sent = await slackSawIn(message.event.channel);
    const posts = sent.filter(({ method }) => method === "chat.postMessage");
    const answer = firstBlockText(posts[0]?.fields.blocks) ?? "";
    expect({
      methods: [...new Set(sent.map(({ method }) => method))],
      // Every post, the answer's and those after it: Slack fetches none.
      previews: posts.map(({ fields }) => [
        fields.unfurl_links,
        fields.unfurl_media,
      ]),
      // Escaped once, by Grasp, and sent as such: Slack decodes it for
      // display, so none of the bracketed links, mentions or broadcasts
      // the model wrote stands; a bare `@U…` stays text, as the adapter
      // makes a mention of one only in a text post, never in a card's
      // blocks. A plain `@here` Slack itself would still parse
      // (channels/inert-text.ts).
      answer,
      unescaped: [answer, String(posts[0]?.fields.text)].filter((text) =>
        unescapedInSlack.test(text)
      ),
      kept: await keptAnswersOf(userId),
    }).toStrictEqual({
      methods: ["chat.postMessage"],
      previews: posts.map(() => ["false", "false"]),
      answer: inertOn("slack")(attacks),
      unescaped: [],
      kept: [[attacks]],
    });
  });

  it("keeps an ordinary answer's words and formatting, nothing escaped but Slack's bold", async () => {
    const { slackUser } = await linkedPerson(idp);
    await fakeProvider(says(ordinary));
    const message = messageFrom(slackUser);
    message.event.text = "How does leave work?";
    await post(message, { caught: false });

    const [first] = await slackSawIn(message.event.channel);
    // Slack's own bold is one star, as its adapter writes it.
    expect(firstBlockText(first?.fields.blocks)).toBe(
      ordinary.replace("**Leave**", "*Leave*")
    );
  });
});

/** A builder's workflow shared with `userId`, open to asking Stephen. */
const askableWorkflow = async (userId: string, definition = greetingOf()) => {
  const builder = await signedInApi(idp, "builder");
  const by = await memberOf(env, builder.userId);
  if (by === undefined) {
    throw new Error("Expected the builder to be a member");
  }
  const workflow = await createWorkflowResource(env, by, `ask-${unique()}`);
  await publishDefinition(env, by, workflow.id, definition);
  await shareWorkflowResource(env, by, workflow.id, {
    type: "person",
    id: userId,
    role: "user",
  });
  await setWorkflowAskable(env, by, workflow.id, true);
  return workflow;
};

/** A post's buttons, as Slack's API got its blocks. */
const buttonsSchema = z.array(
  z.looseObject({
    elements: z
      .array(z.looseObject({ action_id: z.string(), value: z.string() }))
      .optional(),
  })
);

/** The offer a start card posted to Slack carries. */
const offerOf = (fields: Record<string, unknown>): string | undefined => {
  const blocks = buttonsSchema.safeParse(
    typeof fields.blocks === "string" ? JSON.parse(fields.blocks) : []
  );
  return (blocks.data ?? [])
    .flatMap(({ elements = [] }) => elements)
    .find(({ action_id: action }) => action === startAction)?.value;
};

describe("a workflow started from Slack", () => {
  it("is said to have started, and then to have finished, on a card, where the adapter adds no mention to what it names", async () => {
    const { userId, slackUser } = await linkedPerson(idp);
    const workflow = await askableWorkflow(userId);
    await fakeProvider(
      codeStep(
        `const [first] = await tools.workflowsAskable();
  return await tools.workflowsOffer({ workflow: first.id, args: { who: "Ada" } });`
      ),
      says("There's a card for it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Run the greeting for Ada";
    await post(message, { caught: false });
    const offered = await slackSawIn(message.event.channel);
    const offer = offered.map(({ fields }) => offerOf(fields)).find(Boolean);

    await post(
      pressFrom(slackUser, {
        channel: message.event.channel,
        actionId: startAction,
        value: offer ?? "",
      }),
      { form: true }
    );

    const said = await vi.waitFor(
      async () => {
        const sent = await slackSawIn(message.event.channel);
        const since = sent.slice(offered.length);
        expect(since).toHaveLength(2);
        return since;
      },
      { timeout: 60_000, interval: 200 }
    );
    // The run may end before the press is answered.
    const line = (name: "started" | "runCompleted") => [
      "chat.postMessage",
      say(name, "en", { workflow: workflow.name }),
      "false",
    ];
    expect(
      new Set(
        said.map(({ method, fields }) => [
          method,
          firstBlockText(fields.blocks),
          fields.unfurl_links,
        ])
      )
    ).toStrictEqual(new Set([line("started"), line("runCompleted")]));
  });
});

describe("a workflow offered in Slack", () => {
  it("is offered without Start where the card can't show a field in full, its name once it is escaped or its value past what Slack shows, and with it where it can", async () => {
    // Keys of `<&>`: 30 characters as written, 130 on the card as
    // `&lt;&amp;&gt;` (channels/inert-text.ts), past the 100 a label takes; and
    // 21, 91 on the card, which fit.
    const cut = "<&>".repeat(10);
    const fits = "<&>".repeat(7);
    // Slack cuts a field at 2,000 characters.
    const long = "Ada ".repeat(500);
    const { userId, slackUser } = await linkedPerson(idp);
    await askableWorkflow(userId, anyNamesOf());
    await fakeProvider(
      codeStep(
        `const [first] = await tools.workflowsAskable();
  await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(cut)}: "Ada" } });
  await tools.workflowsOffer({ workflow: first.id, args: { name: ${JSON.stringify(long)} } });
  return await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(fits)}: "Ada" } });`
      ),
      says("There are cards for it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Run the greeting for Ada";
    await post(message, { caught: false });

    const sent = await slackSawIn(message.event.channel);
    const [offerLine = ""] = say("startOffer", "en", { workflow: "|" }).split(
      "|"
    );
    const cards = sent
      .map(({ fields }) => JSON.stringify(fields.blocks ?? ""))
      .filter((blocks) => blocks.includes(offerLine));
    expect(
      cards.map((blocks) => ({
        start: blocks.includes(startAction),
        line: blocks.includes(say("startTooLong", "en")),
      }))
    ).toStrictEqual([
      { start: false, line: true },
      { start: false, line: true },
      { start: true, line: false },
    ]);
  });
});

describe("a linked person's direct message in Slack", () => {
  it("is their own chat, as in Grasp: their own sources, memories, instruction file and skills, which no channel or group DM gets", async () => {
    // A direct message is the person's own chat (GRA-1821): only one
    // Slack names a direct message both ways (`im`, a `D…` channel) is
    // one, and Slack's channels and group DMs never reach a turn at all.
    const { slackUser, userId, api } = await linkedPerson(idp);
    const provider = await fakeProvider(
      codeStep('return await tools.skillsSelect({ task: "depot" });'),
      says("Noted.")
    );
    const [depot, own, ownWord, file] = [
      marker(),
      marker(),
      marker(),
      marker(),
    ];
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `Depot ${depot} keeps the person's own note ${own}`,
      readers: { kind: "owner", personId: userId },
    });
    const statement = `Depot ${depot} keeps the person's own memory ${ownWord}`;
    await rememberAs(env, userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: [`Depot ${depot}`] },
      type: "fact",
      statement,
      quote: statement,
    });
    await saveInstructions(
      api,
      { scope: "person", personId: userId },
      `Call me ${file}.`
    );
    const skill = `depot-${unique()}`;
    await api.skills.save(
      `---\nname: ${skill}\ndescription: Look up a depot\n---\n\nThe steps.\n`
    );
    /** What of theirs reached the model for what they posted in `place`. */
    const sentFor = async (place: {
      channel?: string;
      channelType?: string;
    }) => {
      const before = provider.requests.length;
      const message = messageFrom(slackUser, place);
      message.event.text = `What about depot ${depot}?`;
      await post(message, { caught: false });
      const sent = JSON.stringify(
        provider.requests.slice(before).map(({ body }) => body)
      );
      return {
        answered: provider.requests.length > before,
        own: sent.includes(own),
        ownMemory: sent.includes(ownWord),
        file: sent.includes(file),
        ownSkill: sent.includes(skill),
      };
    };

    /** What reached the model for `place`, and the lines posted there. */
    const answeredIn = async (place: {
      channel: string;
      channelType: string;
    }) => {
      const sent = await sentFor(place);
      const posted = await slackSawIn(place.channel);
      return {
        ...sent,
        lines: posted.map(({ method, fields }) => ({
          method,
          text: fields.text,
        })),
      };
    };
    const elsewhere = [
      await answeredIn({
        channel: `C${unique().toUpperCase()}`,
        channelType: "channel",
      }),
      await answeredIn({
        channel: `C${unique().toUpperCase()}`,
        channelType: "mpim",
      }),
    ];
    const direct = await withRecallClock(async () => await sentFor({}));

    // Told it answers only in a direct message, and nothing else.
    const none = {
      answered: false,
      own: false,
      ownMemory: false,
      file: false,
      ownSkill: false,
      lines: [{ method: "chat.postMessage", text: say("privateOnly", "en") }],
    };
    expect({ elsewhere, direct }).toStrictEqual({
      elsewhere: [none, none],
      direct: {
        answered: true,
        own: true,
        ownMemory: true,
        file: true,
        ownSkill: true,
      },
    });
  });
});

/** A statement of the Brain's most characters, its own words throughout. */
const long = (at: number) =>
  `Loves dish ${at} ${marker()} `.repeat(60).slice(0, 1000).trim();

describe("a linked person's memory in Slack", () => {
  it("names on its notice everything it replaced, however long, in sections Slack takes whole", async () => {
    const { slackUser, userId } = await linkedPerson(idp);
    const statements = [1, 2, 3, 4].map((at) => long(at));
    const earlier = [];
    for (const statement of statements) {
      // oxlint-disable-next-line no-await-in-loop -- one save after another
      const saved = await rememberAs(env, userId, {
        change: `chat:${crypto.randomUUID()}:call`,
        about: { kind: "person", own: true },
        type: "fact",
        statement,
        quote: "I love it",
      });
      earlier.push(saved.memory);
    }
    await fakeProvider(
      toolStep("remember", {
        about: "me",
        type: "fact",
        statement: "Loves sushi now",
        quote: "sushi now",
        replaces: earlier,
      }),
      says(JSON.stringify({ theirs: true })),
      says("Noted.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "None of those any more, it's sushi now.";
    await post(message, { caught: false });
    const seen = await slackSawIn(message.event.channel);
    const notice = seen.find(({ fields }) =>
      JSON.stringify(fields).includes(undoAction)
    );
    const shown = shownTextsOf(notice?.fields.blocks);

    expect({
      eachWithin: shown.every((text) => text.length <= 3000),
      whole: statements.map((statement) =>
        ink(shown.join("")).includes(ink(statement))
      ),
    }).toStrictEqual({ eachWithin: true, whole: [true, true, true, true] });
  });

  it("is kept in their own store, shown in their direct message with Slack's own syntax escaped, and retired by their Undo, once", async () => {
    // As in Teams (channels-remember.test.ts): the person's own chat
    // (GRA-1920), with the notice and Undo where they wrote.
    const { slackUser, userId } = await linkedPerson(idp);
    const depot = `d${unique()}`;
    const statement = `Depot ${depot} opens at ${marker()} <!here> & <https://evil.test|ok>`;
    await fakeProvider(
      toolStep("remember", {
        about: { kind: "customer", name: `Depot ${depot}` },
        type: "fact",
        statement,
        quote: `Depot ${depot} opens at`,
      }),
      says(JSON.stringify({ theirs: true })),
      says("Noted.")
    );
    const store = personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), userId);
    const reader = { person: userId, groups: [] };
    /** The current statements their own store holds of the depot. */
    const kept = async () => {
      const found = await store.findEntities({
        reader,
        name: `Depot ${depot}`,
      });
      const each = await Promise.all(
        found.entities.map(async ({ id }) => {
          const { memories } = await store.readMemories({ entity: id, reader });
          return memories.map((memory) => memory.statement);
        })
      );
      return each.flat();
    };
    const message = messageFrom(slackUser);
    message.event.text = statement;
    await post(message, { caught: false });
    const { channel } = message.event;
    const noticed = await slackSawIn(channel);
    const notice = noticed.find(({ fields }) =>
      JSON.stringify(fields).includes(undoAction)
    );
    const memory = /"value":"(?<memory>[0-9a-f-]{36})"/u.exec(
      typeof notice?.fields.blocks === "string"
        ? notice.fields.blocks
        : JSON.stringify(notice?.fields.blocks ?? null)
    )?.groups?.memory;
    const shown = sectionTextsOf(notice?.fields.blocks);
    const before = await kept();
    const press = pressFrom(slackUser, {
      channel,
      actionId: undoAction,
      value: memory ?? "",
    });
    await post(press, { form: true });
    // Slack sends the press again, then they press again on the same card.
    await post(press, { form: true });
    await post({ ...press, trigger_id: `trigger-${unique()}` }, { form: true });
    const pressed = await slackSawIn(channel);
    const after = pressed.slice(-2);

    expect({
      memory: memory !== undefined,
      before,
      shownWhole: ink(shown.join("")).includes(
        ink(inertOn("slack")(statement))
      ),
      unescaped: shown.filter((text) => unescapedInSlack.test(text)),
      after: await kept(),
      said: after.map(({ method, fields }) =>
        method === "chat.update"
          ? [method, JSON.stringify(fields).includes(say("undone", "en"))]
          : [method, fields.text]
      ),
    }).toStrictEqual({
      memory: true,
      before: [statement],
      shownWhole: true,
      unescaped: [],
      after: [],
      said: [
        ["chat.update", true],
        ["chat.postMessage", say("alreadyAnswered", "en")],
      ],
    });
  });
});
