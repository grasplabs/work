import type { Input, TeammatesApi } from "@grasp-os/shared/teammates";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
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
      {
        ...asked(),
        fromAnswers: "typed" as const,
        locale: "nl" as const,
        playbook: "mail",
      },
    ];
    for (const input of asks) {
      // oxlint-disable-next-line no-await-in-loop -- the provider's requests are told apart by their order
      await api.teammates.create(input);
    }

    expect(
      sentText(provider.requests.slice(-1)).replaceAll("\\", "")
    ).toContain('"page":"Dutch"');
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
const stays = { name: null, what: null };
interface Turn {
  /** What it asks next. */
  next?: string | null;
  changes?: Partial<Record<keyof typeof stays, string>>;
  answer?: string;
}
const understands = ({ changes, answer, next }: Turn = {}) =>
  says(
    JSON.stringify({
      changes: { ...stays, ...changes },
      answer: answer ?? null,
      reply: next ?? null,
    })
  );
/** Has the tries under way time out, once the model was asked so many `times`. */
const hangs = async (
  provider: { requests: readonly unknown[] },
  times: number
) => {
  while (provider.requests.length < times) {
    // oxlint-disable-next-line no-await-in-loop -- each look comes after the one before
    await scheduler.wait(5);
  }
  await vi.advanceTimersByTimeAsync(6000);
};
const listens = async (...turns: Turn[]) =>
  await fakeProvider(...turns.map(understands));

describe("what is asked while a Soul is being made", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const what =
    "Offertes maken voor kozijnen, met 10% korting voor vaste klanten";
  const typed = {
    name: "Pip",
    asked: "Wat moet Pip voor je doen?",
    said: what,
  };

  it("extracts a usable job and later instructions without turning the rest of the chat into rules", async () => {
    const { api } = await signedInApi(idp, "user");
    const job = "emails checken";
    const line =
      "Bo zet antwoorden voor je klaar. Jij beslist wat je verstuurt.";
    const provider = await listens(
      { next: line, answer: job },
      { next: "Je kunt Bo nu toevoegen." },
      { answer: "houd het kort" },
      { changes: { what: "zelf versturen" } }
    );
    const hear = async (words: string) =>
      await api.teammates.suggest({
        ...typed,
        what: job,
        asked: line,
        done: true,
        said: words,
      });
    await expect(
      api.teammates.suggest({
        ...typed,
        name: "Bo",
        locale: "nl",
        said: "emails checken voor eenhoorns haha",
      })
    ).resolves.toStrictEqual({ reply: line, changes: {}, answer: job });
    await expect(hear("nee is ok maark aan")).resolves.toStrictEqual({
      reply: "Je kunt Bo nu toevoegen.",
      changes: {},
      answer: null,
    });
    await expect(hear("ja prima, houd het kort")).resolves.toStrictEqual({
      reply: null,
      changes: {},
      answer: "houd het kort",
    });
    await expect(hear("eh ok?")).resolves.toStrictEqual({
      reply: null,
      changes: {},
      answer: null,
    });
    expect(
      sentText(provider.requests.slice(0, 1)).replaceAll("\\", "")
    ).toContain('"page":"Dutch"');
  });

  it("asks nothing where the question is empty, or names a figure they didn't", async () => {
    const { api } = await signedInApi(idp, "user");
    await listens(
      { next: " ", answer: what },
      { next: "Antwoord je binnen 24 uur?", answer: what }
    );

    const empty = await api.teammates.suggest(typed);
    const figure = await api.teammates.suggest(typed);

    const unasked = { reply: null, changes: {}, answer: what };
    expect({ empty, figure }).toStrictEqual({
      empty: unasked,
      figure: unasked,
    });
  });

  it("tells what they take back: a name they typed just now, a remainder from this message, and no echoed or unfounded changes", async () => {
    const { api } = await signedInApi(idp, "user");
    const changes = { name: "Lily", what: "Facturen" };
    await listens(
      // A remainder that stands in what they typed is kept.
      { changes, answer: "altijd kort" },
      // A remainder they never typed in this message, or only part of a word, is dropped.
      { next: question, changes, answer: "ze beantwoordt mail" },
      { next: question, changes, answer: "uren" },
      // Echoing an unchanged field takes nothing back, so their real answer stays.
      { next: question, changes: { what }, answer: "Altijd kort" },
      // Of a name nobody typed, one that is only part of a word, and a figure nobody gave.
      { changes: { name: "Lily" }, answer: "ze doet dit nu" },
      { changes: { name: "Lil" }, answer: "Lily doet dit nu" },
      {
        changes: { what: "Facturen boven 500 euro" },
        next: "Hoe maak je de facturen?",
      }
    );
    const hears = async (words: string) =>
      await api.teammates.suggest({
        name: "Pip",
        what,
        asked: question,
        said: words,
      });

    const none = { reply: null, changes: {} };
    expect([
      await hears("naam moet LÍLY zijn, facturen, altijd kort"),
      await hears("naam moet LÍLY zijn, facturen"),
      await hears("naam moet LÍLY zijn, facturen"),
      await hears("Altijd kort"),
      await hears("ze doet dit nu"),
      await hears("Lily doet dit nu"),
      await hears("alleen grote facturen"),
    ]).toStrictEqual([
      {
        reply: null,
        changes: { name: "Lily", what: "Facturen" },
        answer: "altijd kort",
      },
      {
        reply: null,
        changes: { name: "Lily", what: "Facturen" },
        answer: null,
      },
      {
        reply: null,
        changes: { name: "Lily", what: "Facturen" },
        answer: null,
      },
      { ...none, answer: "Altijd kort" },
      { ...none, answer: "ze doet dit nu" },
      { ...none, answer: "Lily doet dit nu" },
      { ...none, answer: null },
    ]);
  });

  it("hears the name it has already as its name only where they say no more than that", async () => {
    const { api } = await signedInApi(idp, "user");
    await listens(
      { changes: { name: "Pip" } },
      { changes: { name: "Pip" }, answer: "Pip doet offertes" }
    );
    const hears = async (words: string) =>
      await api.teammates.suggest({ ...typed, what, said: words });

    await expect(hears("noem hem toch maar Pip")).resolves.toStrictEqual({
      reply: null,
      changes: { name: "Pip" },
      answer: null,
    });
    await expect(hears("Pip doet offertes")).resolves.toStrictEqual({
      reply: null,
      changes: {},
      answer: "Pip doet offertes",
    });
  });

  it("keeps template instructions and answers about the current Soul without renaming it", async () => {
    const { api } = await signedInApi(idp, "user");
    const reply = "Pip zet een antwoord klaar. Jij verstuurt het.";
    await listens(
      { changes: { what: "alleen spoedmail" } },
      { changes: { name: "Pip", what: "facturen" } },
      { changes: { name: "Pip" }, next: reply }
    );
    const hear = async (words: string, job?: string) =>
      await api.teammates.suggest({
        ...typed,
        what: job,
        done: true,
        said: words,
      });

    await expect(hear("graag alleen spoedmail")).resolves.toStrictEqual({
      changes: {},
      answer: "alleen spoedmail",
      reply: null,
    });
    await expect(hear("Pip doet nu facturen", what)).resolves.toStrictEqual({
      changes: { what: "facturen" },
      answer: null,
      reply: null,
    });
    await expect(hear("Kan Pip zelf versturen?", what)).resolves.toStrictEqual({
      changes: {},
      answer: null,
      reply,
    });
  });

  it("keeps a clarification separate from an answer, and a renamed Soul out of stale questions", async () => {
    const { api } = await signedInApi(idp, "user");
    const slip = "Je toetsenbord doet ook mee 😄";
    const provider = await listens(
      { next: slip },
      { changes: { name: "Lily" }, next: "Hoe pakt Pip dat aan?" },
      { changes: { name: "pip" }, answer: "pip doet offertes" },
      { answer: "offertes", next: "Hoe maak je een offerte?" }
    );
    const hear = async (words: string) =>
      await api.teammates.suggest({ ...typed, said: words });
    await expect(hear("aeefafsd")).resolves.toStrictEqual({
      changes: {},
      reply: slip,
      answer: null,
    });
    await expect(hear("toch liever Lily")).resolves.toStrictEqual({
      changes: { name: "Lily" },
      reply: null,
      answer: null,
    });
    await expect(hear("pip doet offertes")).resolves.toStrictEqual({
      changes: {},
      reply: null,
      answer: "pip doet offertes",
    });
    await expect(hear("even denken")).resolves.toStrictEqual({
      changes: {},
      reply: null,
      answer: null,
    });
    expect(provider.requests).toHaveLength(4);
  });

  it("takes what was given as a change for the answer only where that is what was asked, in their own words", async () => {
    const { api } = await signedInApi(idp, "user");
    const next = "Hoe maak je die?";
    const job = { changes: { what: "offertes maken" }, next };
    await listens(
      job,
      { ...job, answer: "Offertes maken" },
      // Nobody said it: nothing of it holds, and neither does what follows from it.
      { changes: { what: "facturen" }, next },
      { answer: "offertes maken", next }
    );
    const hears = async (typing: string) =>
      await api.teammates.suggest({ ...typed, said: typing });

    const words = "offertes maken, kort";
    expect([
      await hears("Offertes maken"),
      await hears("Offertes maken"),
      await hears("even denken"),
      await hears(words),
    ]).toStrictEqual([
      { changes: {}, reply: next, answer: "Offertes maken" },
      { changes: {}, reply: next, answer: "Offertes maken" },
      { changes: {}, reply: null, answer: null },
      { changes: {}, reply: next, answer: "offertes maken" },
    ]);
  });

  it("takes no later answer for an earlier one, and no job for a name that is missing or refused", async () => {
    const { api } = await signedInApi(idp, "user");
    const next = "Hoe maak je die?";
    const quotes = "offertes maken";
    await listens(
      { changes: { name: "Lily" } },
      { changes: { name: "Lily", what: quotes }, next },
      { changes: { name: "Kut", what: quotes }, next },
      { changes: { what: quotes }, next },
      { answer: quotes, next }
    );
    const hears = async (typing: string) =>
      await api.teammates.suggest({
        asked: "Hoe heet je Soul?",
        said: typing,
      });

    expect([
      await hears("noem haar Lily, vraag me eerst bij twijfel"),
      await hears("noem haar Lily, offertes maken"),
      await hears("noem haar Kut, offertes maken"),
      await hears("offertes maken"),
      await hears("offertes maken"),
    ]).toStrictEqual([
      { changes: { name: "Lily" }, reply: null, answer: null },
      { changes: { name: "Lily" }, reply: next, answer: quotes },
      { changes: { name: "Kut" }, reply: null, answer: null },
      { changes: {}, reply: null, answer: null },
      { changes: {}, reply: null, answer: null },
    ]);
  });

  it("asks the small model, and only for somebody who may make one", async () => {
    const admin = await signedInApi(idp, "admin");
    const { api } = await signedInApi(idp, "user");
    const provider = await listens({ next: question, answer: what });
    await admin.api.orgSettings.updateMemberTeammates({ on: false });
    const refused = await outcome(api.teammates.suggest(typed));
    await admin.api.orgSettings.updateMemberTeammates({ on: true });

    const suggested = await api.teammates.suggest(typed);

    const models = provider.requests.map(
      ({ body }) => z.looseObject({ model: z.string() }).parse(body).model
    );
    expect({ refused, suggested }).toStrictEqual({
      refused: "teammate.forbidden",
      suggested: { reply: question, changes: {}, answer: what },
    });
    // Not the one the organization chose for everything else.
    expect(models).toHaveLength(1);
    expect(provider.models).not.toContain(`anthropic/${models[0]}`);
  });

  it("understands a job beside the name and knows when a template is ready to add", async () => {
    const { api } = await signedInApi(idp, "user");
    const provider = await listens(
      { next: question, changes: { name: "Lily" }, answer: "ze doet offertes" },
      {},
      {}
    );

    await expect(
      api.teammates.suggest({
        asked: "Hoe heet je nieuwe Soul?",
        said: "noem haar maar Lily, ze doet offertes",
      })
    ).resolves.toStrictEqual({
      reply: question,
      changes: { name: "Lily" },
      answer: "ze doet offertes",
    });
    await api.teammates.suggest({
      ...typed,
      what,
      asked: question,
      said: "Bij klachten",
    });
    await api.teammates.suggest({
      name: "Pip",
      asked: "Anders nog iets?",
      said: "Altijd kort",
      done: true,
    });

    expect(provider.requests).toHaveLength(3);
    expect(sentText(provider.requests.slice(-1))).toContain(
      String.raw`\"done\":\"yes\"`
    );
  });

  it("retries a stalled turn once and ignores its late answer", async () => {
    const { api } = await signedInApi(idp, "user");
    const late = Promise.withResolvers<ReturnType<typeof understands>>();
    const provider = await answeringProvider(async (requests) =>
      requests.length === 1
        ? await late.promise
        : understands({ changes: { name: "Lily" } })
    );

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hears = api.teammates.suggest({
      ...typed,
      said: "noem haar Lily",
    });
    await hangs(provider, 1);
    const heard = await hears;
    late.resolve(understands());

    expect(heard).toStrictEqual({
      reply: null,
      changes: { name: "Lily" },
      answer: null,
    });
  });

  it("is nothing where no model answers, or not in time", async () => {
    const { api } = await signedInApi(idp, "user");
    const no = { status: 400, errorType: "invalid_request_error" };
    await fakeProvider(no, no);
    const refused = await api.teammates.suggest(typed);
    const late = Promise.withResolvers<ReturnType<typeof understands>>();
    const provider = await answeringProvider(async () => await late.promise);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waits = api.teammates.suggest(typed);
    await hangs(provider, 1);
    await hangs(provider, 2);
    const waited = await waits;
    late.resolve(understands());

    expect({ refused, waited }).toStrictEqual({
      refused: null,
      waited: null,
    });
  });
});
