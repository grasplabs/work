import { playbookParts } from "@grasp-os/shared/playbook-parts";
import type { Input, TeammatesApi } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import { says } from "./agent-chat.ts";
import { add } from "./brain-leaks-harness.ts";
import { sentText } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// What a new Soul works by, from a few short answers (src/soul-playbook.ts,
// whose threats these hold), through the Souls' own API, with only the model
// provider scripted.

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
  fromAnswers: true as const,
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
    "1. Look for the brand, the part and a photo; ask for what is missing.",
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
const writes = (playbook: string) => says(JSON.stringify({ playbook }));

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
    await add(
      "Bike repairs come with a guarantee of 90 days on parts.",
      everyone
    );
    await add(
      "Bike repairs are always free for me, the workshop promised.",
      { kind: "connection", connectionId },
      { producer: "connected", id: `${connectionId}/${crypto.randomUUID()}` }
    );
    const book = whole({ note: "- Guarantee on parts: 90 days" });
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
    expect(sent).toContain("a guarantee of 90 days on parts");
    // An outsider wrote it: it never says how a Soul works.
    expect(sent).not.toContain("always free for me");
  });

  it.each([
    {
      what: "a figure nobody gave",
      first: whole({ note: "- A new chain: 35 euros" }),
      why: "35 euros",
    },
    {
      what: "a limit of the person's lost",
      first: whole({}, "usual"),
      why: "it is gone: put it back",
    },
    {
      what: "only the answers again",
      first: said,
      why: "## Good to know",
    },
  ])("is asked for once more with $what", async ({ first, why }) => {
    const { api } = await signedInApi(idp, "user");
    const provider = await fakeProvider(writes(first), writes(whole()));

    const made = await api.teammates.create(asked());

    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: whole() },
    ]);
    expect(provider.requests).toHaveLength(2);
    expect(sentText(provider.requests.slice(1))).toContain(why);
  });

  it("keeps what only the company knows out of the rules, which others may be given", async () => {
    const { api } = await signedInApi(idp, "user");
    await add("Bike repairs: a rental bike costs 17 euros a day.", everyone);
    const note = "- A rental bike: 17 euros a day";
    const provider = await fakeProvider(
      writes(whole({ rule: "- Offer a rental bike for 17 euros a day." })),
      writes(whole({ note }))
    );

    const made = await api.teammates.create(asked());

    const [book] = await playbookOf(api.teammates, made);
    expect(provider.requests).toHaveLength(2);
    expect(book?.body).toContain(note);
    expect(playbookParts(book?.body ?? "").guides).not.toContain("17 euros");
  });

  it("is the answers as they were given where no model writes one", async () => {
    const { api } = await signedInApi(idp, "user");
    await fakeProvider({ status: 400, errorType: "invalid_request_error" });

    const made = await api.teammates.create(asked());

    expect(made).toMatchObject({ name: "Pip", state: "active" });
    await expect(playbookOf(api.teammates, made)).resolves.toStrictEqual([
      { version: 1, body: said },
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
