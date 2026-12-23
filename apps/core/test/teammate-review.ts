import type { TeammatesApi, Input } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { cleanupTeammates } from "../src/teammate-cleanup.ts";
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

export const reviewed = async (api: TeammatesApi, key: Input<"draft">) =>
  await vi.waitFor(async () => {
    const card = await api.draft(key);
    expect(card.state).toBe("review");
    return card;
  });
export const reviewAssignment = async (idp: ReturnType<typeof mockIdp>) => {
  const owner = await signedInApi(idp, "user");
  const api = owner.api.teammates;
  const answer = says(
    JSON.stringify({
      language: "en",
      body: "Could you share your order details?",
      missing: "Order details",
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
