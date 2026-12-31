import type { TeammatesApi, Input, Key } from "@grasp-os/shared/teammates";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { teammateObject } from "../src/platform/durable-objects.ts";
import { cleanupTeammates } from "../src/teammates/cleanup.ts";
import { instructions } from "../src/teammates/lessons.ts";
import type { Hold } from "../src/teammates/tries.ts";
import { says } from "./agent-chat.ts";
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
/** Whether the model is asked what a correction teaches, not for a reply. */
export const isLook = (body: unknown) =>
  JSON.stringify(body).includes(instructions.slice(0, 60));
/** The model's answer to that: nothing. */
export const teachesNothing = says(
  JSON.stringify({ rule: null, replaces: null, from: [] })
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

export const reviewed = async (
  api: TeammatesApi,
  key: Input<"draft">,
  timeout = 30_000
) =>
  await vi.waitFor(
    async () => {
      const card = await api.draft(key);
      expect(card.state).toBe("review");
      return card;
    },
    { timeout }
  );
/** Has a reply written again, as `instruction` says. */
export const rewrite = async (
  api: TeammatesApi,
  key: Input<"draft">,
  instruction: string
) => {
  const { revision } = await api.draft(key);
  await api.redraft({ ...key, revision, instruction });
  await reviewed(api, key);
};
/** Copies a reply, as it was written or `changed`. */
export const copyOut = async (
  api: TeammatesApi,
  key: Input<"draft">,
  changed?: string
) => {
  const { body, revision, copied } = await api.draft(key);
  const now = { ...key, revision, seenCopy: copied?.at ?? null };
  const { text } = await api.copyDraft({ ...now, body: changed ?? body ?? "" });
  return await api.confirmCopy({ ...now, text });
};
/** Has `askedLine` wait for what the teammate does once it has answered. */
export const watched = async ({ teammateId }: Pick<Key, "teammateId">) => {
  await runInDurableObject(teammateObject(env, teammateId), (_soul, state) => {
    vi.spyOn(state, "waitUntil");
  });
};
/** What the teammate (`watched`) asks its owner, once it looks at nothing any more. */
export const askedLine = async (
  api: TeammatesApi,
  key: Pick<Key, "teammateId" | "generation">
) => {
  await runInDurableObject(
    teammateObject(env, key.teammateId),
    async (_soul, state) => {
      // The one that `watched` put there.
      const after = vi.spyOn(state, "waitUntil");
      await Promise.all(after.mock.calls.flat());
    }
  );
  const { lesson } = await api.threads(key);
  return lesson;
};
/** Waits until the draft of `key` stands still, as nobody answers. */
export const heldUp = async (api: TeammatesApi, key: Input<"draft">) => {
  await vi.waitFor(async () => {
    await expect(api.draft(key)).resolves.toMatchObject({
      state: "writing",
      failureCode: "model.provider_unavailable",
    });
  });
};
/** Lets `ms` go by for what the teammate still has to write, and wakes it. */
export const afterMs = async (
  teammateId: Parameters<typeof teammateObject>[1],
  ms: number
) => {
  const desk = teammateObject(env, teammateId);
  await runInDurableObject(desk, (_instance, { storage }) => {
    const hold = storage.kv.get<Hold>("hold");
    if (hold !== undefined) {
      storage.kv.put<Hold>("hold", {
        ...hold,
        since: hold.since - ms,
        until: Math.max(hold.until - ms, Date.now() - 1000),
      });
    }
    storage.sql.exec(
      "update drafts set updated_at=updated_at-? where state='writing'",
      ms
    );
  });
  await runDurableObjectAlarm(desk);
};
/** What a chat of `userId`'s with a teammate is told became of its work this week. */
export const tallyFor = async (userId: string, key: Key) => {
  const { tally } = await teammateObject(env, key.teammateId).threadsForChat(
    userId,
    { ...key, state: "closed" }
  );
  return tally;
};
/**
 * A teammate rehearsed, made, given work, its draft copied and the contact
 * it wrote to erased, each step checked. Returns what giving it the same
 * work again answers.
 */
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
