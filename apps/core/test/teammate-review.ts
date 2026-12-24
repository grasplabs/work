import type { TeammatesApi, Input, Key } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { addSource, sourceKeyOf } from "../src/brain/index.ts";
import { teammateObject } from "../src/durable-objects.ts";
import { cleanupTeammates } from "../src/teammate-cleanup.ts";
import { says } from "./agent-chat.ts";
import { newSource, sharedStore } from "./brain-leaks-harness.ts";
import type { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

export const setup = {
  name: "Ada",
  role: "Answer Writer",
  starter: "answers",
  hue: "leaf",
  shape: "oval",
  // A made one, so that an answer that leaves its number out shows.
  variant: 4_294_967_295,
  outsideMail: "review",
  playbook: "Ask for missing details.",
} as const;
export const work = {
  subject: "Terms",
  task: "What is our refund policy?",
  to: "customer@example.com",
  files: [],
  suggestTimes: false,
};

/** The model's answer: a reply of `body` that rests on nothing. */
export const answerFor = (
  body: string,
  language = "en",
  more: Record<string, unknown> = {}
) =>
  says(
    JSON.stringify({
      asks: [],
      body,
      language,
      cited: [],
      usedSlots: [],
      lines: [],
      uncounted: [],
      noReplyReason: null,
      ...more,
    })
  );
/** A quote's line as the model proposes it, priced by a row of these cells. */
export const lineFor = (
  asked: string,
  quantity: number,
  [name, price]: [string, string] | [] = [],
  join = ","
) => ({
  asked,
  written: asked.split(" ")[0],
  quantity,
  row: name === undefined ? null : [name, "EUR", price].join(join),
  name: name ?? null,
  price: price ?? null,
  currency: name === undefined ? null : "EUR",
  per: null,
  others: [],
});

export const reviewed = async (api: TeammatesApi, key: Input<"draft">) =>
  await vi.waitFor(
    async () => {
      const card = await api.draft(key);
      expect(card.state).toBe("review");
      return card;
    },
    { timeout: 30_000 }
  );
/** What a chat of `userId`'s with a teammate is told became of its work this week. */
export const tallyFor = async (userId: string, key: Key) => {
  const { tally } = await teammateObject(env, key.teammateId).threadsForChat(
    userId,
    { ...key, state: "closed" }
  );
  return tally;
};
export const reviewAssignment = async (idp: ReturnType<typeof mockIdp>) => {
  const owner = await signedInApi(idp, "user");
  const api = owner.api.teammates;
  const answer = says(
    JSON.stringify({
      asks: [{ ask: "Order details", sources: [], open: true }],
      language: "en",
      body: "Could you share your order details?",
      cited: [],
      usedSlots: [],
      lines: [],
      uncounted: [],
      noReplyReason: null,
    })
  );
  await fakeProvider(answer, answer);
  const sample = { to: work.to, subject: work.subject, message: work.task };
  const preview = await api.rehearse({ setup, sample });
  const before = await api.list({ view: "mine" });
  expect({ outcome: preview.outcome, items: before.items }).toStrictEqual({
    outcome: "written",
    items: [],
  });
  const { teammateId, generation } = await api.create({
    ...setup,
    key: crypto.randomUUID(),
  });
  const key = { teammateId, generation };
  const request = { ...work, ...key, key: crypto.randomUUID() };
  const events = await auditedDuring(async () => {
    const { draftId } = await api.assign(request);
    if (draftId === null) {
      throw new Error("Missing draft");
    }
    await reviewed(api, { ...key, draftId });
  });
  expect(
    events
      .filter((event) => event.action.startsWith("teammate."))
      .map(({ action, actor, target }) => ({ action, actor, target }))
  ).toStrictEqual(
    expect.arrayContaining([
      {
        action: "teammate.assigned",
        actor: { type: "person", userId: owner.userId },
        target: { type: "teammate", id: teammateId },
      },
      {
        action: "teammate.draft.written",
        actor: {
          type: "teammate",
          ownerId: owner.userId,
          teammateId,
          generation,
        },
        target: { type: "teammate", id: teammateId },
      },
    ])
  );
  const queue = await api.threads(key);
  const draftId = queue.items[0]?.draftId;
  if (draftId === undefined) {
    throw new Error("Missing draft");
  }
  const { revision } = await api.draft({ ...key, draftId });
  const body = "Please share the order details.";
  const copy = await api.copyDraft({
    seenCopy: null,
    ...key,
    draftId,
    revision,
    body,
  });
  const home = await owner.api.waiting.list();
  expect({
    copy,
    home: home.items.find((item) => item.kind === "teammateDraft")?.id,
  }).toStrictEqual({
    copy: { text: body, seenCopy: null },
    home: `teammateDraft:${draftId}`,
  });
  const receipt = await api.eraseContact({ ...key, address: work.to });
  // Gone from Home at once, which has then read all there is.
  const { teammateDrafts } = await owner.api.waiting.list();
  expect(teammateDrafts).toStrictEqual({ toCheck: 0, whole: true });
  await expect(
    outcome(api.assign({ ...request, key: crypto.randomUUID() }))
  ).resolves.toBe("teammate.excluded");
  await expect(api.requests({})).resolves.toStrictEqual({
    items: [],
    next: null,
  });
  await cleanupTeammates(env, new Date());
  const erased = await api.threads(key);
  const again = await api.eraseContact({ ...key, address: work.to });
  expect({
    again,
    visible: erased.items,
  }).toStrictEqual({
    again: receipt,
    visible: [],
  });
  return await outcome(api.assign(request));
};

/** What the company knows of a customer, from a document everyone may read. */
export const knownCustomer = async (
  name: string,
  email: string,
  facts: readonly (readonly [string, string])[]
) => {
  const { source, version } = await addSource(env, {
    source: newSource(),
    readers: { kind: "everyone" },
    text: facts.map(([, statement]) => statement).join(" "),
    change: crypto.randomUUID(),
  });
  await sharedStore().addMemories({
    reader: { person: null, groups: ["company"] },
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [
      {
        key: "customer",
        kind: "customer",
        names: [name],
        identifiers: [{ type: "email", value: email }],
      },
    ],
    memories: facts.map(([attribute, statement]) => ({
      about: "customer",
      type: "fact",
      attribute,
      value: statement,
      statement,
      speaker: { kind: "system" },
      basis: {
        kind: "source",
        source: sourceKeyOf(source),
        version,
        quote: statement,
      },
    })),
  });
  return source;
};
