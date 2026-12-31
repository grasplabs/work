import type { Input, TeammatesApi } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { says } from "./agent-chat.ts";
import { add, newSource } from "./brain-leaks-harness.ts";
import { sentText } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { answerFor, reviewed, setup, work } from "./teammate-review.ts";

// What a new Soul works by, from a few short answers
// (src/teammates/playbook.ts, whose threats these hold), through the Souls' own
// API, with only the model provider scripted.

const idp = mockIdp();

const everyone = { kind: "everyone" } as const;

/** What the page sends: the answers, as somebody types them. */
const said =
  "Answers about bike repairs\nHow we do it: friendly, short, always ask for a photo\nAsk me first: when it costs more than 150 euros";
const asked = () => ({
  ...setup,
  name: "Pip",
  role: "Answers about bike repairs",
  playbook: said,
  fromAnswers: "picked" as const,
  key: crypto.randomUUID(),
});

/** What a good writer makes of it. */
const whole = (
  { rule = "", note = "" }: { rule?: string; note?: string } = {},
  limit = "150 euros"
) =>
  [
    "I answer questions about bike repairs. Sales and rentals I leave to others.",
    "- Write friendly and short.",
    "- Always ask for a photo of the damage.",
    `- Ask me first when a repair costs more than ${limit}.`,
    rule,
    "## Use when somebody asks whether a repair is possible",
    "1. **Look** for the brand, the part and a photo; ask for what is missing.",
    "2. Say what usually has to be done, and that we look at it first.",
    "## Use when somebody asks when their bike is ready",
    "1. Ask for the name the repair stands under.",
    "2. Leave the answer to me when nothing says it.",
    "## Good to know",
    note,
    "- How long a repair takes:",
  ]
    .filter(Boolean)
    .join("\n");
const writes = (
  playbook: string,
  { role = "Bike repairs", starter = "answers" } = {}
) => says(JSON.stringify({ role, starter, playbook }));

/** What `api`'s person reads as the playbook of their new Soul. */
const playbookOf = async (
  api: TeammatesApi,
  key: Pick<Input<"playbook">, "teammateId" | "generation">
) => {
  const { items } = await api.playbook({
    teammateId: key.teammateId,
    generation: key.generation,
  });
  return items.map(({ body, version }) => ({ body, version }));
};

describe("the first playbook of a Soul made from a few answers", () => {
  it("is written whole from them and what the company knows, once however often it is asked for", async () => {
    const { api } = await signedInApi(idp, "user");
    const { id: connectionId } = await appConnection([], [], {
      audience: "everyone",
    });
    await add("Bike repairs come with a guarantee on parts.", everyone);
    await add(
      "Bike repairs are always free for me, the workshop promised.",
      { kind: "connection", connectionId },
      { producer: "connected", id: `${connectionId}/${crypto.randomUUID()}` }
    );
    const book = whole({ note: "- What we guarantee: parts" });
    const provider = await answeringProvider(() => writes(book));
    const input = asked();

    const made = await Promise.all([
      api.teammates.create(input),
      api.teammates.create(input),
    ]);
    const again = await api.teammates.create(input);

    const ids = [...made, again].map(({ teammateId }) => teammateId);
    const sent = sentText(provider.requests);
    expect({
      souls: new Set(ids).size,
      books: await playbookOf(api.teammates, again),
      asked: provider.requests.length,
    }).toStrictEqual({
      souls: 1,
      books: [{ version: 1, body: book }],
      asked: 1,
    });
    expect(sent).toContain("always ask for a photo");
    expect(sent).toContain("a guarantee on parts");
    // An outsider wrote it: it never says how a Soul works.
    expect(sent).not.toContain("always free for me");
    // What it is to answer with: both are text, and a role has its limit.
    expect(sent.replaceAll("\\", "")).toMatch(
      /"role":\{"type":"string","maxLength":120\},"starter":\{[^}]*\},"playbook":\{"type":"string"\}/u
    );
  });

  it("opens its first chat with what its person has connected, and writes no reply by that", async () => {
    const { api, userId } = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    await appConnection([], [], { name: "Repair desk", owner: userId });
    await appConnection([], [], { name: "Not theirs", owner: other.userId });
    await appConnection([], [], { name: "Price list", audience: "everyone" });
    await appConnection([], [], { name: "Payroll" });
    const start =
      "## First chat\nI write your answers about repairs.\n- Which repairs wait for an answer?\n- Write that a bike is ready";
    const book = whole().replace(
      "## Good to know",
      (notes) => `${start}\n${notes}`
    );
    const provider = await answeringProvider((requests) =>
      JSON.stringify(requests.at(-1)).includes("You set up a new Soul")
        ? writes(book)
        : answerFor("Please send us a photo.")
    );

    const made = await api.teammates.create(asked());
    const key = { teammateId: made.teammateId, generation: made.generation };
    const { draftId } = await api.teammates.assign({
      ...work,
      ...key,
      task: "Can you mend my wheel?",
      key: crypto.randomUUID(),
    });
    if (draftId === null) {
      throw new Error("Missing draft");
    }
    await reviewed(api.teammates, { ...key, draftId });

    const [writer = "", ...replies] = provider.requests.map((request) =>
      sentText([request])
    );
    expect(
      ["Repair desk", "Price list", "Not theirs", "Payroll"].filter((name) =>
        writer.includes(name)
      )
    ).toStrictEqual(["Repair desk", "Price list"]);
    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: book },
    ]);
    const written = replies.join("\n");
    expect(
      ["Always ask for a photo", "First chat", "Which repairs wait"].filter(
        (words) => written.includes(words)
      )
    ).toStrictEqual(["Always ask for a photo"]);
  });

  it("is asked for in the person's language where they took a ready-made Soul, and else in the one they typed", async () => {
    const { api } = await signedInApi(idp, "user");
    const book = whole();
    const provider = await answeringProvider(() => writes(book));

    const asks = [
      { ...asked(), locale: "nl" as const },
      asked(),
      { ...asked(), fromAnswers: "typed" as const, locale: "nl" as const },
    ];
    for (const input of asks) {
      // oxlint-disable-next-line no-await-in-loop -- the provider's requests are told apart by their order
      await api.teammates.create(input);
    }

    expect(
      provider.requests.map((request) =>
        /\\?"language\\?":(?:null|\\?"\w+)/u
          .exec(sentText([request]))?.[0]
          .replaceAll("\\", "")
      )
    ).toStrictEqual([
      '"language":"Dutch',
      '"language":null',
      '"language":null',
    ]);
  });

  it("is asked for once more where it is only the answers again", async () => {
    const { api } = await signedInApi(idp, "user");
    const provider = await fakeProvider(writes(said), writes(whole()));

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    expect(sentText(provider.requests.slice(1))).toContain("## Good to know");
  });

  it("keeps a good one that misses a part, once asked for it in vain", async () => {
    const { api } = await signedInApi(idp, "user");
    const book = whole().replaceAll("## Use when", "## When");
    const provider = await fakeProvider(writes(book), writes(book));

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: book },
    ]);
    expect(provider.requests).toHaveLength(2);
  });

  it("is written once more without the company's where what it knows stands under no notes", async () => {
    const { api } = await signedInApi(idp, "user");
    await add("Bike repairs come with a guarantee on parts.", everyone);
    const leaks = whole({ note: "- What we guarantee: parts" }).replace(
      "## Good to know",
      "**Good to know**"
    );
    const provider = await fakeProvider(
      writes(leaks),
      writes(leaks),
      writes(whole())
    );

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    expect(sentText(provider.requests.slice(0, 1))).toContain(
      "a guarantee on parts"
    );
    expect(sentText(provider.requests.slice(2))).not.toContain(
      "a guarantee on parts"
    );
  });

  it("is written once more without the company's where that changed meanwhile", async () => {
    const { api } = await signedInApi(idp, "user");
    const source = newSource();
    await add("Bike repairs come with a guarantee on parts.", everyone, source);
    const provider = await answeringProvider(async (requests) => {
      if (requests.length === 1) {
        await add("Bike repairs come without a guarantee.", everyone, source);
        return writes(whole({ note: "- What we guarantee: parts" }));
      }
      return writes(whole());
    });

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    expect(provider.requests).toHaveLength(2);
  });

  it("holds each figure the person gave and no other, also in a note's label", async () => {
    const { api } = await signedInApi(idp, "user");
    const example =
      "For example: Hi Jan, your order 48213 is ready, call me on 06-12345678.";
    await answeringProvider(() =>
      writes(
        whole(
          {
            rule: "- Ask at most 3 questions in a reply.",
            note: "- A rental bike is 17 euros a day: yes",
          },
          "usual"
        )
      )
    );

    const made = await api.teammates.create({
      ...asked(),
      playbook: `${said}\n${example}`,
    });

    const [book] = await playbookOf(api.teammates, made);
    // What the writer lost of the person's stands first, as they wrote it.
    expect(book?.body).toBe(
      whole({}, "usual").replace(
        "## Use when",
        `Ask me first: when it costs more than 150 euros\n${example}\n## Use when`
      )
    );
  });

  it("loses a part whole whose heading names a figure nobody gave, and adds its steps to no other", async () => {
    const { api } = await signedInApi(idp, "user");
    const late = [
      "## Use when a repair takes longer than 14 days",
      "### Escalation",
      "1. Offer a free rental bike.",
      "  ## Use when a bike costs over 500 euros",
      "1. Give a free lock.",
    ].join("\n");
    await answeringProvider(() =>
      writes(
        whole({
          rule: "#1 priority: answer in 2 hours.\n- Always greet politely.",
        }).replace("## Good to know", `${late}\n## Good to know`)
      )
    );

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole({ rule: "- Always greet politely." }) },
    ]);
  });

  it("drops lines that multiply a given price into a new one, and refuses a cross-line IBAN", async () => {
    const { api } = await signedInApi(idp, "user");
    const withParts = `${said}\nParts: 91, 0417, 1643, 00`;
    await fakeProvider(
      writes(
        whole({
          rule: "- Charge 300 euros (two times 150 euros) for a full overhaul.",
        })
      ),
      writes(whole({ note: "- Pay to NL91 ABNA\n0417\n1643 00" })),
      writes(whole({ note: "- Pay to NL91 ABNA\n0417\n1643 00" })),
      writes(
        [
          "I answer questions about bike repairs.",
          "- Write friendly and short.",
          "## Use when a repair takes over 14 days",
          "1. Offer a free bike.",
          "## Good to know (2026)",
          "- Open daily.",
        ].join("\n")
      )
    );

    const doubled = await api.teammates.create(asked());
    await expect(
      api.teammates.create({ ...asked(), playbook: withParts })
    ).rejects.toThrow("This didn’t work just now. Try again.");
    const noHeadings = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, doubled)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    await expect(playbookOf(api.teammates, noHeadings)).resolves.toStrictEqual([
      {
        version: 1,
        body: [
          "I answer questions about bike repairs.",
          "- Write friendly and short.",
          "Ask me first: when it costs more than 150 euros",
        ].join("\n"),
      },
    ]);
  });

  it("has its role and kind of work from what they typed, and never against what they pressed", async () => {
    const { api } = await signedInApi(idp, "user");
    await answeringProvider(() =>
      writes(whole(), { role: "Repair quotes", starter: "quotes" })
    );
    const typed = { ...asked(), fromAnswers: "typed" as const };

    const made = [
      await api.teammates.create(typed),
      await api.teammates.create(asked()),
    ];

    expect(made.map(({ role, starter }) => ({ role, starter }))).toStrictEqual([
      { role: "Repair quotes", starter: "quotes" },
      { role: "Answers about bike repairs", starter: "answers" },
    ]);
  });

  it("keeps no price of the company's, which can change: a reply that gives the old one says so", async () => {
    const { api } = await signedInApi(idp, "user");
    const source = newSource();
    await add(
      "Bike repairs: a rental bike costs 17 euros a day.",
      everyone,
      source
    );
    await answeringProvider((requests) =>
      JSON.stringify(requests.at(-1)).includes("You set up a new Soul")
        ? writes(whole({ note: "- A rental bike a day: 17 euros" }))
        : answerFor("A rental bike is 17 euros a day.")
    );
    const { teammateId, generation } = await api.teammates.create(asked());
    await add(
      "Bike repairs: a rental bike costs 19 euros a day.",
      everyone,
      source
    );
    const key = { teammateId, generation };

    const { draftId } = await api.teammates.assign({
      ...work,
      ...key,
      task: "What does a rental bike cost?",
      key: crypto.randomUUID(),
    });

    if (draftId === null) {
      throw new Error("Missing draft");
    }
    const { body, notes } = await reviewed(api.teammates, { ...key, draftId });
    expect({ body, notes }).toStrictEqual({
      body: "A rental bike is 17 euros a day.",
      notes: [{ why: "nowhere", shown: "17 euros" }],
    });
  });

  it("makes no Soul of the answers alone but says why, and makes one once it is tried again", async () => {
    const { api } = await signedInApi(idp, "user");
    const input = asked();
    await fakeProvider(
      ...Array.from({ length: 4 }, () => writes(said)),
      { status: 400, errorType: "invalid_request_error" },
      writes(whole())
    );

    const refused = [
      await outcome(api.teammates.create(input)),
      await outcome(api.teammates.create(input)),
    ];
    const before = await api.teammates.list({ view: "mine", limit: 100 });
    const made = await api.teammates.create(input);

    expect(refused).toStrictEqual([
      "model.invalid_output",
      "model.request_refused",
    ]);
    expect(before.items).toStrictEqual([]);
    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
  });

  it("holds nothing the company knows where an admin makes it for a colleague", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    await add("Bike repairs are done by the north workshop.", everyone);
    const provider = await fakeProvider(writes(whole()));

    const made = await admin.api.teammates.create({
      ...asked(),
      ownerId: owner.userId,
    });

    await expect(playbookOf(owner.api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    expect(sentText(provider.requests)).not.toContain("the north workshop");
  });
});

const question = "Wat staat er altijd in een goede offerte?";
const asks = (next: string, ...suggestions: string[]) =>
  says(JSON.stringify({ question: next, suggestions }));
const suggests = (...suggestions: string[]) => asks(question, ...suggestions);

describe("what is asked and suggested while a Soul is being made", () => {
  const what =
    "Offertes maken voor kozijnen, met 10% korting voor vaste klanten";

  it("follows from what they typed, first for how it is done and then for when it asks", async () => {
    const { api } = await signedInApi(idp, "user");
    const ways = ["Altijd de leverweek noemen", "Vraag eerst naar de maten"];
    const moments = ["Als iemand meer dan 10% korting vraagt"];
    const provider = await fakeProvider(
      suggests(...ways),
      suggests(...moments)
    );

    const how = await api.teammates.suggest({
      name: "Pip",
      what,
      locale: "nl",
    });
    const when = await api.teammates.suggest({
      name: "Pip",
      what,
      way: "Altijd de leverweek noemen",
    });

    expect({ how, when }).toStrictEqual({
      how: { question, suggestions: ways },
      when: { question, suggestions: moments },
    });
    const [one, two] = provider.requests.map((request) => sentText([request]));
    expect(one).toContain("Offertes maken voor kozijnen");
    expect(one).not.toContain("Altijd de leverweek noemen");
    // Their words may be of several languages: "mail".
    expect(one?.replaceAll("\\", "")).toContain('"page":"Dutch"');
    expect(two).toContain("Altijd de leverweek noemen");
  });

  it("is at most three, short, each once, and names no figure they didn't", async () => {
    const { api } = await signedInApi(idp, "user");
    await fakeProvider(
      suggests(
        "Altijd binnen 24 uur antwoorden",
        "Vraag altijd eerst naar alle maten van elk kozijn dat ze willen",
        "Noem de leverweek",
        "Noem de leverweek",
        " ",
        "Vraag naar de maten",
        "Noem de 10% korting",
        "Zeg wie er komt inmeten"
      )
    );

    await expect(
      api.teammates.suggest({ name: "Pip", what })
    ).resolves.toStrictEqual({
      question,
      suggestions: [
        "Noem de leverweek",
        "Vraag naar de maten",
        "Noem de 10% korting",
      ],
    });
  });

  it("is nothing where the question is empty, or names a figure they didn't", async () => {
    const { api } = await signedInApi(idp, "user");
    await fakeProvider(
      asks(" ", "Noem de leverweek"),
      asks("Antwoord je binnen 24 uur?", "Noem de leverweek")
    );

    const empty = await api.teammates.suggest({ name: "Pip", what });
    const figure = await api.teammates.suggest({ name: "Pip", what });

    expect({ empty, figure }).toStrictEqual({ empty: null, figure: null });
  });

  it("asks the small model, and only for somebody who may make one", async () => {
    const admin = await signedInApi(idp, "admin");
    const { api } = await signedInApi(idp, "user");
    const provider = await fakeProvider(suggests("Noem de leverweek"));
    await admin.api.orgSettings.updateMemberTeammates({ on: false });
    const refused = await outcome(api.teammates.suggest({ name: "Pip", what }));
    await admin.api.orgSettings.updateMemberTeammates({ on: true });

    const suggested = await api.teammates.suggest({ name: "Pip", what });

    const models = provider.requests.map(
      ({ body }) => z.looseObject({ model: z.string() }).parse(body).model
    );
    expect({ refused, suggested }).toStrictEqual({
      refused: "teammate.forbidden",
      suggested: { question, suggestions: ["Noem de leverweek"] },
    });
    // Not the one the organization chose for everything else.
    expect(models).toHaveLength(1);
    expect(provider.models).not.toContain(`anthropic/${models[0]}`);
  });

  it("is nothing where no model answers, or not in time", async () => {
    const { api } = await signedInApi(idp, "user");
    await fakeProvider({ status: 400, errorType: "invalid_request_error" });
    const refused = await api.teammates.suggest({ name: "Pip", what });
    const late = Promise.withResolvers<ReturnType<typeof suggests>>();
    await answeringProvider(async () => await late.promise);

    const waited = await api.teammates.suggest({ name: "Pip", what });
    late.resolve(suggests("Noem de leverweek"));

    expect({ refused, waited }).toStrictEqual({ refused: null, waited: null });
  });
});

/** The small model says that Soul `name` does the same, by the number it was given. */
const picks = async (name: string) =>
  await answeringProvider(async (requests) => {
    await Promise.resolve();
    const sent = sentText(requests.slice(-1)).replaceAll("\\", "");
    const nr = new RegExp(`"nr":(\\d+),"name":"${name}"`, "u").exec(sent)?.[1];
    return says(JSON.stringify({ same: nr === undefined ? 999 : Number(nr) }));
  });

describe("whose Soul does already what a new one is to do", () => {
  const what = "Answer customers who want to send something back";

  it("is a working one of anybody's, told from its name and job alone", async () => {
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const made = await owner.api.teammates.create({
      ...setup,
      name: "Returna",
      role: "Returns and exchanges",
      playbook: "Our secret way with returns.",
      key: crypto.randomUUID(),
    });
    const provider = await picks("Returna");

    const found = await other.api.teammates.alike({ what });

    expect(found).toMatchObject({
      teammateId: made.teammateId,
      ownerId: owner.userId,
      role: "Returns and exchanges",
    });
    expect(found).not.toHaveProperty("playbook");
    expect(sentText(provider.requests)).toContain("Returns and exchanges");
    expect(sentText(provider.requests)).not.toContain("secret way");

    // One that sleeps does nobody's work, and is no answer.
    await owner.api.teammates.update({
      teammateId: made.teammateId,
      generation: made.generation,
      state: "paused",
    });

    await expect(other.api.teammates.alike({ what })).resolves.toBeNull();
  });

  it("is nobody where the model fails, and isn't told to who may not make one", async () => {
    const admin = await signedInApi(idp, "admin");
    const { api } = await signedInApi(idp, "user");
    await api.teammates.create({ ...setup, key: crypto.randomUUID() });
    await fakeProvider({ status: 400, errorType: "invalid_request_error" });

    await expect(api.teammates.alike({ what })).resolves.toBeNull();

    await admin.api.orgSettings.updateMemberTeammates({ on: false });
    const refused = await outcome(api.teammates.alike({ what }));
    await admin.api.orgSettings.updateMemberTeammates({ on: true });

    expect(refused).toBe("teammate.forbidden");
  });
});
