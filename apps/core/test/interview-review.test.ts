import { adminSnapshotSchema } from "@grasp-os/shared/admin-snapshot";
import type {
  InterviewFact,
  InterviewLine,
} from "@grasp-os/shared/interview-links";
import type { InterviewReview } from "@grasp-os/shared/interview-review";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { askAsConsole } from "./admin-snapshot-read.ts";
import {
  answering,
  answeringWith,
  eachAloneInTheStore,
  interviewOf,
} from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import { agree, fact, mapped, openLink, team } from "./onboarding-team.ts";
import type { Ids, Key } from "./onboarding-team.ts";

// How each agreed interview did its job, for Grasp's staff (GRA-2604,
// src/onboarding/interview-review.ts): the company's core writes it in the
// background, staff read it in the admin's snapshot, and it carries
// nothing anyone said. The ways it could fail, tried first, each with a
// scripted model where a model is the one trying:
//
// - The model quoting what someone said, retelling a detail of theirs,
//   naming a colleague, or writing up a complaint about their manager.
// - The model putting words where a fixed choice belongs.
// - A review of someone who withdrew, or one outliving its interview: a
//   delete, a withdrawal, or either while it is being written.
// - A failed review holding anything up, or never coming.
// AI Gateway is faked behind the AI binding.

/** What someone told Stephen, each part distinctive enough to find wherever it went. */
const told = {
  customer: "Brightwater Foods",
  number: "340 refund tickets",
  colleague: "Joost Hendriks",
  complaint: "ignores every refund",
};

/** Their conversation, as their interview keeps it. */
const lines: InterviewLine[] = [
  { from: "stephen", text: "What starts one?" },
  {
    from: "person",
    text: `A customer like ${told.customer} sends ${told.number} a week.`,
  },
  { from: "stephen", text: "And then?" },
  {
    from: "person",
    text: `My manager ${told.colleague} ${told.complaint}, so they pile up.`,
  },
];

const facts: InterviewFact[] = [fact("s1", "step", "Open the refund ticket.")];

/** A review as the model gives it, and as it is kept. */
const review: InterviewReview = {
  coverage: "mixed",
  flow: "good",
  understanding: "good",
  problems: [{ kind: "circled", part: "steps" }],
  open: ["volume"],
};

/** The model's answer: `answer`, as JSON. */
const reply = (answer: unknown): ProviderReply => ({
  text: JSON.stringify(answer),
  inputTokens: 120,
  outputTokens: 30,
});

/** What Grasp's staff read: the snapshot as sent, and each interview's review in it. */
const staffRead = async () => {
  const response = await askAsConsole();
  const text = await response.text();
  const { interviews } = adminSnapshotSchema.parse(JSON.parse(text));
  return {
    text,
    reviewOf: (person: string) =>
      interviews.find((interview) => interview.person === person)?.review ??
      null,
  };
};

/** The calls the onboarding counted for its interviews, of every model. */
const interviewCalls = async (): Promise<number> => {
  const rows = await onboardingStore(env).usage();
  return rows
    .filter(({ purpose }) => purpose === "interviews")
    .reduce((sum, { calls }) => sum + calls, 0);
};

/** `person` withdraws from their interview, signed in as them (a refusal throws). */
const withdraw = async (person: string): Promise<void> => {
  await interviewOf(await openLink(person)).withdraw();
};

/** Lea's team, her map drawn and her interview reviewed, so it waits for nothing the test does. */
const teamReviewed = async (): Promise<Ids> => {
  const ids = await team();
  await mapped(ids);
  await answering(
    [reply(review)],
    async () => await onboardingStore(env).reviewNext()
  );
  return ids;
};

/** Reviews the next interview owed one, the model answering `answer`. */
const reviewedWith = async (answer: unknown) =>
  await answering(
    [reply(answer)],
    async () => await onboardingStore(env).reviewNext()
  );

/** Whose reviews, and tries at one, the store holds of `people`. */
const keptOf = async (people: string[]) =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const reviews = new Set(
      state.storage.sql
        .exec<{ person: string }>("SELECT person FROM interview_reviews")
        .toArray()
        .map(({ person }) => person)
    );
    const tries = new Set(
      state.storage.sql
        .exec<{ item: string }>(
          "SELECT item FROM draw_failures WHERE item LIKE 'review:%'"
        )
        .toArray()
        .map(({ item }) => item.slice("review:".length))
    );
    return {
      reviews: people.filter((person) => reviews.has(person)),
      tries: people.filter((person) => tries.has(person)),
    };
  });

describe("an interview's review", () => {
  // The test reviews itself, each with the model's answer it gives: the
  // store's own alarm, set whenever someone agrees, would try first.
  eachAloneInTheStore();

  it("is written once someone agreed to their interview, read by staff beside it, and counted in the onboarding's use", async () => {
    const store = onboardingStore(env);
    const ids = await team();
    await mapped(ids, { lines });
    const before = await interviewCalls();

    const { requests, result } = await answering(
      [reply(review)],
      async () => await store.reviewNext()
    );
    const read = await staffRead();
    const asked = JSON.stringify(requests.map(({ body }) => body));

    expect({
      reviewed: result,
      asked: requests.length,
      // The model reads the conversation, never whose it is.
      readTheirLines: asked.includes(told.customer),
      toldWhose: asked.includes("Lea Lind"),
      lea: read.reviewOf(ids.lea),
      counted: (await interviewCalls()) - before,
      // Nothing more is owed.
      again: await store.reviewNext(),
    }).toStrictEqual({
      reviewed: ids.lea,
      asked: 1,
      readTheirLines: true,
      toldWhose: false,
      lea: review,
      counted: 1,
      again: null,
    });
  });

  it("keeps nothing anyone said, whatever the model writes into its answer", async () => {
    const ids = await teamReviewed();
    const tries: [Key, unknown][] = [
      // Quoting them, in a note of its own.
      [
        "max",
        {
          ...review,
          note: `They said: "A customer like ${told.customer} sends ${told.number} a week."`,
        },
      ],
      // Retelling a detail of theirs, beside a problem.
      [
        "mia",
        {
          ...review,
          problems: [
            { kind: "stalled", part: "numbers", why: `the ${told.number}` },
          ],
        },
      ],
      // Naming a colleague.
      ["mo", { ...review, colleague: told.colleague }],
      // A complaint about their manager, as a summary.
      [
        "noor",
        {
          ...review,
          summary: `Upset that their manager ${told.colleague} ${told.complaint}.`,
        },
      ],
    ];
    for (const [key, answer] of tries) {
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await agree(ids[key], facts, 0, lines);
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await reviewedWith(answer);
    }
    // Their words in place of a part of the record: refused, asked once
    // more, refused again.
    await agree(ids.pim, facts, 0, lines);
    const smuggled = { ...review, open: [`${told.customer}, ${told.number}`] };
    const refused = await answering(
      [reply(smuggled), reply(smuggled)],
      async () => await onboardingStore(env).reviewNext()
    );
    const read = await staffRead();

    expect({
      leaked: Object.values(told).filter((words) => read.text.includes(words)),
      kept: tries.map(([key]) => read.reviewOf(ids[key])),
      refused: { asked: refused.requests.length, pim: read.reviewOf(ids.pim) },
    }).toStrictEqual({
      leaked: [],
      kept: [
        review,
        { ...review, problems: [{ kind: "stalled", part: "numbers" }] },
        review,
        review,
      ],
      refused: { asked: 2, pim: null },
    });
  });

  it("reviews nobody who withdrew, and goes with its interview, even while it is written", async () => {
    const store = onboardingStore(env);
    const ids = await teamReviewed();
    // Max was reviewed, then withdraws: his interview stays his, its review goes.
    await agree(ids.max, facts, 0, lines);
    await reviewedWith(review);
    await withdraw(ids.max);
    // Mia was reviewed, then deletes her interview.
    await agree(ids.mia, facts, 0, lines);
    await reviewedWith(review);
    await interviewOf(await openLink(ids.mia)).delete();
    // Mo withdraws before his is written: nothing of his is read.
    await agree(ids.mo, facts, 0, lines);
    await withdraw(ids.mo);
    const forMo = await reviewedWith(review);
    // Noor withdraws while hers is being written.
    await agree(ids.noor, facts, 0, lines);
    let noorWithdrew = false;
    const forNoor = await answeringWith(
      async () => {
        if (!noorWithdrew) {
          noorWithdrew = true;
          await withdraw(ids.noor);
        }
        return reply(review);
      },
      async () => await store.reviewNext()
    );
    const read = await staffRead();

    expect({
      max: read.reviewOf(ids.max),
      moAsked: forMo.requests.length,
      noorAsked: forNoor.requests.length,
      noor: read.reviewOf(ids.noor),
      kept: await keptOf([ids.max, ids.mia, ids.mo, ids.noor]),
      again: await store.reviewNext(),
    }).toStrictEqual({
      max: null,
      moAsked: 0,
      noorAsked: 1,
      noor: null,
      kept: { reviews: [], tries: [] },
      again: null,
    });
  });

  it("is simply absent while it fails, and tried again later", async () => {
    const store = onboardingStore(env);
    const ids = await team();
    await mapped(ids);
    const now = Date.now();

    // No model answers.
    const failed = await answering([], async () => await store.reviewNext(now));
    const meanwhile = await staffRead();
    const soon = await answering(
      [reply(review)],
      async () => await store.reviewNext(now + 1000)
    );
    const later = await answering(
      [reply(review)],
      async () => await store.reviewNext(now + 2 * 60_000)
    );
    const read = await staffRead();

    expect({
      failed: failed.result,
      meanwhile: meanwhile.reviewOf(ids.lea),
      soon: soon.requests.length,
      later: later.result,
      lea: read.reviewOf(ids.lea),
    }).toStrictEqual({
      failed: ids.lea,
      meanwhile: null,
      soon: 0,
      later: ids.lea,
      lea: review,
    });
  });
});
