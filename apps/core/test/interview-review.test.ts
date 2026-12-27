import { adminSnapshotSchema } from "@grasp-os/shared/admin-snapshot";
import {
  participationNotice,
  removedLine,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewLine,
} from "@grasp-os/shared/interview-links";
import { interviewReviewSchema } from "@grasp-os/shared/interview-review";
import type {
  InterviewReview,
  ReviewTotals,
} from "@grasp-os/shared/interview-review";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { askAsConsole } from "./admin-snapshot-read.ts";
import {
  accountOf,
  answering,
  answeringWith,
  eachAloneInTheStore,
  interviewOf,
  participate,
} from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  agree,
  fact,
  mapped,
  openLink,
  rosterOf,
  saveAgreed,
  team,
} from "./onboarding-team.ts";
import type { Ids, Key } from "./onboarding-team.ts";

// How each agreed interview did its job (GRA-2604,
// src/onboarding/interview-review.ts): the company's core writes it in the
// background and keeps it, staff read only the company's totals in the
// admin's snapshot, and it carries nothing anyone said. The ways it could
// fail, tried first, each with a scripted model where a model is the one
// trying:
//
// - Reviewing someone who wasn't told: an interview agreed to under an
//   older notice, or begun before they agreed to the one that tells them.
// - Staff reading one person's review: a review beside a name in the
//   snapshot, or totals of so few that they are one person's.
// - The model quoting what someone said, retelling a detail of theirs,
//   naming a colleague, or writing up a complaint about their manager.
// - The model putting words where a fixed choice belongs.
// - The model writing through the order of its choices.
// - A review of an interview that doesn't count (finished, never agreed
//   to), or of someone who withdrew.
// - One outliving what it was read from: a delete, a withdrawal, a new
//   start, an erasure, a removal from the staff list, a line taken out or
//   a fact they approved edited, or any of them while it is being written.
// - A failed review holding anything up, never coming, or being asked
//   for ever.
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
  problems: ["circled"],
};

/** A review of an interview that went well. */
const wentWellReview: InterviewReview = {
  coverage: "good",
  flow: "good",
  understanding: "good",
  problems: [],
};

/** The model's answer: `answer`, as JSON. */
const reply = (answer: unknown): ProviderReply => ({
  text: JSON.stringify(answer),
  inputTokens: 120,
  outputTokens: 30,
});

/**
 * What Grasp's staff read: the snapshot as sent, the review totals in it,
 * and whether any interview in it came with a review of its own.
 */
const staffRead = async () => {
  const response = await askAsConsole();
  const text = await response.text();
  const sent: unknown = JSON.parse(text);
  const { reviews } = adminSnapshotSchema.parse(sent);
  const interviews =
    typeof sent === "object" &&
    sent !== null &&
    "interviews" in sent &&
    Array.isArray(sent.interviews)
      ? sent.interviews
      : [];
  return {
    text,
    reviews: reviews ?? null,
    onePersons: interviews.some(
      (interview: unknown) =>
        typeof interview === "object" &&
        interview !== null &&
        "review" in interview
    ),
  };
};

/** `person`'s review as the store keeps it, which nobody outside core reads; null without one. */
const storedReviewOf = async (
  person: string
): Promise<InterviewReview | null> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const [row] = state.storage.sql
      .exec<{
        review: string;
      }>("SELECT review FROM interview_reviews WHERE person = ?", person)
      .toArray();
    return row === undefined
      ? null
      : interviewReviewSchema.parse(JSON.parse(row.review));
  });

/** Every review the store keeps, as stored, for what was said to be looked for in. */
const storedText = async (): Promise<string> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) =>
    JSON.stringify(
      state.storage.sql
        .exec<{ review: string }>("SELECT review FROM interview_reviews")
        .toArray()
    )
  );

/**
 * Makes `person`'s participation as one from before the notice told of the
 * review: agreed to under `notice`, at `at` (already written rows, as a
 * release finds them).
 */
const participatedAs = async (
  person: string,
  { notice, at }: { notice: number; at?: string }
): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE participations SET notice = ?, at = coalesce(?, at) WHERE person = ?",
      notice,
      at ?? null,
      person
    );
  });
};

/** Everything the model was sent, as text. */
const askedIn = (requests: readonly { body: unknown }[]): string =>
  JSON.stringify(requests.map(({ body }) => body));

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

const dayMs = 24 * 60 * 60 * 1000;

/** Each person's address on the staff list, from their id, so a test can save the list again. */
const emailOf = (person: string): string => `${person}@acme.test`;

/** Lea's team, her map drawn and her interview reviewed, so it waits for nothing the test does. */
const teamReviewed = async (): Promise<Ids> => {
  const ids = await team(undefined, emailOf);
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

/** Tries the next review owed at `at`, no model answering: whose it tried, or null. */
const unansweredAt = async (at: number): Promise<string | null> => {
  const { result } = await answering(
    [],
    async () => await onboardingStore(env).reviewNext(at)
  );
  return result;
};

/**
 * A model that holds every call until let go, as a run cut off leaves it
 * (an eviction, or the alarm's time running out): how many calls it
 * holds, and each run started on it, as far as it asks.
 */
const heldModel = () => {
  const held: ((value: null) => void)[] = [];
  let gone = false;
  let entered: ((value: null) => void) | undefined;
  return {
    held: (): number => held.length,
    respond: async (): Promise<undefined> => {
      if (!gone) {
        entered?.(null);
        const call = Promise.withResolvers<null>();
        held.push(call.resolve);
        await call.promise;
      }
      return undefined;
    },
    /** Starts `run`, and waits until it asks the model or ends without asking. */
    start: async <T>(
      run: () => Promise<T>
    ): Promise<{ running: Promise<T> }> => {
      const asking = Promise.withResolvers<null>();
      entered = asking.resolve;
      const running = run();
      await Promise.race([asking.promise, running]);
      return { running };
    },
    /** Lets every call go, unanswered, and answers none from now on. */
    letGo: (): void => {
      gone = true;
      for (const resolve of held) {
        resolve(null);
      }
    },
  };
};

/** How long after a save the store's alarm comes, at most, when it sets one (store.ts `drawAfterMs`). */
const drawAfterMs = 15_000;

/** When the store's alarm is set for, or null. */
const alarmOf = async (): Promise<number | null> =>
  await runInDurableObject(
    onboardingStore(env),
    async (_instance, state) => await state.storage.getAlarm()
  );

/** Deletes the store's alarm, so a test sees whether what it does sets one. */
const noAlarm = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/**
 * A model that holds every call until the test answers it, by the order
 * asked: with a reply, or with none, which fails the call. `start` begins
 * a run and waits until it asks or ends without asking; `settle` fails
 * every call still held and waits for every run started.
 */
const answeredInTurn = () => {
  const answers: ((answer?: ProviderReply) => void)[] = [];
  const runs: Promise<unknown>[] = [];
  let asking = Promise.withResolvers<null>();
  return {
    respond: async (): Promise<ProviderReply | undefined> => {
      const answer = Promise.withResolvers<ProviderReply | undefined>();
      answers.push((given?: ProviderReply) => {
        answer.resolve(given);
      });
      asking.resolve(null);
      return await answer.promise;
    },
    start: async <T>(
      run: () => Promise<T>
    ): Promise<{ asked: boolean; running: Promise<T> }> => {
      asking = Promise.withResolvers<null>();
      const running = run();
      runs.push(running);
      const asked = await Promise.race([
        asking.promise.then(() => true),
        running.then(() => false),
      ]);
      return { asked, running };
    },
    answer: (call: number, answer: ProviderReply): void => {
      answers[call]?.(answer);
    },
    fail: (call: number): void => {
      answers[call]?.();
    },
    settle: async (): Promise<void> => {
      for (const answer of answers) {
        answer();
      }
      await Promise.allSettled(runs);
    },
  };
};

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

  it("is written once someone agreed to their interview, kept in core alone, and counted in the onboarding's use", async () => {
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
      lea: await storedReviewOf(ids.lea),
      // Staff read no review of hers, and no totals of one.
      staff: { onePersons: read.onePersons, reviews: read.reviews },
      counted: (await interviewCalls()) - before,
      // Nothing more is owed.
      again: await store.reviewNext(),
    }).toStrictEqual({
      reviewed: ids.lea,
      asked: 1,
      readTheirLines: true,
      toldWhose: false,
      lea: review,
      staff: { onePersons: false, reviews: null },
      counted: 1,
      again: null,
    });
  });

  it("never reviews an interview agreed to under an older notice, or begun before the one that tells of it", async () => {
    const ids = await teamReviewed();
    // Max agreed to take part under notice 2, which says nothing of the
    // review: his interview is from before this release.
    await agree(ids.max, facts, 0, lines);
    await participatedAs(ids.max, { notice: 2 });
    // Mia agreed to the new notice only after her interview began, as
    // someone from before does to add something to theirs.
    await agree(ids.mia, facts, 0, lines);
    await participatedAs(ids.mia, {
      notice: participationNotice.version,
      at: "2999-01-01T00:00:00.000Z",
    });
    const asked = await reviewedWith(review);

    expect({
      asked: asked.requests.length,
      readTheirLines: askedIn(asked.requests).includes(told.customer),
      reviewed: asked.result,
      kept: await keptOf([ids.max, ids.mia]),
    }).toStrictEqual({
      asked: 0,
      readTheirLines: false,
      reviewed: null,
      kept: { reviews: [], tries: [] },
    });
  });

  it("shows staff no totals while fewer than five are reviewed, so none is one person's", async () => {
    const ids = await teamReviewed();
    const totals: (ReviewTotals | null)[] = [];
    for (const key of ["max", "mia", "mo", "noor"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      const read = await staffRead();
      totals.push(read.reviews);
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await agree(ids[key], facts, 0, lines);
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await reviewedWith(key === "noor" ? wentWellReview : review);
    }
    const five = await staffRead();
    // Noor withdraws: four again, and none shown.
    await withdraw(ids.noor);
    const four = await staffRead();

    expect({
      fewer: totals,
      five: five.reviews,
      afterWithdrawing: four.reviews,
    }).toStrictEqual({
      fewer: [null, null, null, null],
      five: {
        reviewed: 5,
        well: 1,
        problems: { stalled: 0, circled: 4, misunderstood: 0, cut_short: 0 },
      },
      afterWithdrawing: null,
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
      // Retelling a detail of theirs, as why it stalled.
      [
        "mia",
        {
          ...review,
          problems: ["stalled"],
          why: `It stalled on the ${told.number}.`,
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
    // Their words in place of a kind of problem: refused, asked once more,
    // refused again.
    await agree(ids.pim, facts, 0, lines);
    const smuggled = {
      ...review,
      problems: [`${told.customer}, ${told.number}`],
    };
    const refused = await answering(
      [reply(smuggled), reply(smuggled)],
      async () => await onboardingStore(env).reviewNext()
    );
    const read = await staffRead();
    const stored = await storedText();

    expect({
      // Neither in what staff read nor in what core keeps.
      leaked: Object.values(told).filter(
        (words) => read.text.includes(words) || stored.includes(words)
      ),
      kept: await Promise.all(
        tries.map(async ([key]) => await storedReviewOf(ids[key]))
      ),
      refused: {
        asked: refused.requests.length,
        pim: await storedReviewOf(ids.pim),
      },
      // Five reviewed, Lea's too: staff read their totals, and nobody's own.
      staff: { onePersons: read.onePersons, reviews: read.reviews },
    }).toStrictEqual({
      leaked: [],
      kept: [review, { ...review, problems: ["stalled"] }, review, review],
      refused: { asked: 2, pim: null },
      staff: {
        onePersons: false,
        reviews: {
          reviewed: 5,
          well: 0,
          problems: { stalled: 1, circled: 4, misunderstood: 0, cut_short: 0 },
        },
      },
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
    expect({
      max: await storedReviewOf(ids.max),
      moAsked: forMo.requests.length,
      noorAsked: forNoor.requests.length,
      noor: await storedReviewOf(ids.noor),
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
    const meanwhile = await storedReviewOf(ids.lea);
    const soon = await answering(
      [reply(review)],
      async () => await store.reviewNext(now + 1000)
    );
    const later = await answering(
      [reply(review)],
      async () => await store.reviewNext(now + 2 * 60_000)
    );

    expect({
      failed: failed.result,
      meanwhile,
      soon: soon.requests.length,
      later: later.result,
      lea: await storedReviewOf(ids.lea),
    }).toStrictEqual({
      failed: ids.lea,
      meanwhile: null,
      soon: 0,
      later: ids.lea,
      lea: review,
    });
  });

  it("is written in one form, whatever order the model answers in", async () => {
    const ids = await teamReviewed();
    await agree(ids.max, facts, 0, lines);
    // Problems out of order, and one twice.
    await reviewedWith({
      ...review,
      problems: ["circled", "stalled", "circled"],
    });

    await expect(storedReviewOf(ids.max)).resolves.toStrictEqual({
      ...review,
      problems: ["stalled", "circled"],
    });
  });

  it("reads only an interview that counts, without the lines taken out, and goes when one is taken out or a fact they approved is edited", async () => {
    const store = onboardingStore(env);
    const ids = await teamReviewed();
    // Max finished his, and never agreed to it: it counts for nothing.
    await participate(await openLink(ids.max));
    await saveAgreed(ids.max, facts, 0, lines);
    const forMax = await reviewedWith(review);
    // Mia's was reviewed; then she takes out the line about the customer.
    const mia = await agree(ids.mia, facts, 0, lines);
    await reviewedWith(review);
    const withoutLine = lines.map((line, at) =>
      at === 1 ? removedLine(line) : line
    );
    await noAlarm();
    await saveAgreed(ids.mia, facts, mia, withoutLine);
    const removedBy = Date.now();
    const miaAlarm = await alarmOf();
    const miaAfterRemoving = await storedReviewOf(ids.mia);
    const forMia = await reviewedWith(review);
    // Mo's was reviewed; then he edits the fact he approved, which stops
    // counting until he approves it again.
    const mo = await agree(ids.mo, facts, 0, lines);
    await reviewedWith(review);
    await saveAgreed(
      ids.mo,
      [fact("s1", "step", "Open the refund ticket, then the order.")],
      mo,
      lines
    );
    const moAfterEditing = await storedReviewOf(ids.mo);
    const forMo = await reviewedWith(review);
    // Noor takes out the line while hers is being written.
    const noor = await agree(ids.noor, facts, 0, lines);
    let removing = true;
    await answeringWith(
      async () => {
        if (removing) {
          removing = false;
          await saveAgreed(ids.noor, facts, noor, withoutLine);
        }
        return reply(review);
      },
      async () => await store.reviewNext()
    );
    const noorWhileWritten = await storedReviewOf(ids.noor);
    const forNoor = await reviewedWith(review);

    expect({
      max: {
        asked: forMax.requests.length,
        review: await storedReviewOf(ids.max),
      },
      mia: {
        afterRemoving: miaAfterRemoving,
        // Written again from the alarm soon after, not at its hourly look.
        alarmSoon: miaAlarm !== null && miaAlarm <= removedBy + drawAfterMs,
        asked: forMia.requests.length,
        readTheLine: askedIn(forMia.requests).includes(told.customer),
        review: await storedReviewOf(ids.mia),
      },
      mo: {
        afterEditing: moAfterEditing,
        asked: forMo.requests.length,
        review: await storedReviewOf(ids.mo),
      },
      noor: {
        whileWritten: noorWhileWritten,
        readTheLine: askedIn(forNoor.requests).includes(told.customer),
        review: await storedReviewOf(ids.noor),
      },
    }).toStrictEqual({
      max: { asked: 0, review: null },
      mia: {
        afterRemoving: null,
        alarmSoon: true,
        asked: 1,
        readTheLine: false,
        review,
      },
      mo: { afterEditing: null, asked: 0, review: null },
      noor: { whileWritten: null, readTheLine: false, review },
    });
  });

  it("throws away one written while its interview changed, and leaves a later run's claim standing", async () => {
    const store = onboardingStore(env);
    const ids = await teamReviewed();
    const noor = await agree(ids.noor, facts, 0, lines);
    const withoutLine = lines.map((line, at) =>
      at === 1 ? removedLine(line) : line
    );
    // Every call is held until the test answers it, in turn.
    const answers: ((answer: ProviderReply) => void)[] = [];
    let asking = Promise.withResolvers<null>();
    const respond = async (): Promise<ProviderReply> => {
      const answer = Promise.withResolvers<ProviderReply>();
      answers.push(answer.resolve);
      asking.resolve(null);
      return await answer.promise;
    };
    const now = Date.now();
    const { requests, result } = await answeringWith(respond, async () => {
      // The first run asks, and waits.
      const first = store.reviewNext(now);
      await asking.promise;
      // Noor takes a line out meanwhile, which takes the first run's claim
      // with her review's mark; a later run claims it anew, and waits.
      await saveAgreed(ids.noor, facts, noor, withoutLine);
      asking = Promise.withResolvers<null>();
      const second = store.reviewNext(now + 60_000);
      await asking.promise;
      // The first is answered, for an interview that changed: thrown away.
      answers[0]?.(reply(review));
      const firstWas = await first;
      // A third run, later still, while the second is asking.
      asking = Promise.withResolvers<null>();
      const third = store.reviewNext(now + 120_000);
      const thirdAsked = await Promise.race([
        asking.promise.then(() => true),
        third.then(() => false),
      ]);
      for (const answer of answers.slice(1)) {
        answer(reply(review));
      }
      return {
        firstWas,
        thirdAsked,
        second: await second,
        third: await third,
      };
    });

    expect({
      ...result,
      asked: requests.length,
      readTheLine: askedIn(requests.slice(1)).includes(told.customer),
      noor: await storedReviewOf(ids.noor),
      kept: await keptOf([ids.noor]),
    }).toStrictEqual({
      firstWas: ids.noor,
      // The second run's claim stood: the third asked nothing.
      thirdAsked: false,
      second: ids.noor,
      third: null,
      asked: 2,
      readTheLine: false,
      noor: review,
      kept: { reviews: [ids.noor], tries: [] },
    });
  });

  it("leaves a later run's review, or its claim, standing when a run held past its claim fails", async () => {
    const store = onboardingStore(env);
    const ids = await teamReviewed();
    await agree(ids.max, facts, 0, lines);
    await agree(ids.mia, facts, 0, lines);
    const model = answeredInTurn();
    const now = Date.now();
    const { result } = await answeringWith(model.respond, async () => {
      // Whatever happens, no call is left held on the shared store.
      try {
        // Max's first run asks and is held past its claim; a run a day on
        // claims his interview anew and writes its review; then the first
        // fails.
        const firstForMax = await model.start(
          async () => await store.reviewNext(now)
        );
        const secondForMax = await model.start(
          async () => await store.reviewNext(now + dayMs)
        );
        model.answer(1, reply(review));
        await secondForMax.running;
        model.fail(0);
        await firstForMax.running;
        const max = await keptOf([ids.max]);
        // Mia's the same, but the first fails while the later run is still
        // asking: its claim stands, and a run after it asks nothing.
        const firstForMia = await model.start(
          async () => await store.reviewNext(now)
        );
        const secondForMia = await model.start(
          async () => await store.reviewNext(now + dayMs)
        );
        model.fail(2);
        await firstForMia.running;
        const third = await model.start(
          async () => await store.reviewNext(now + dayMs + 60_000)
        );
        model.answer(3, reply(review));
        await secondForMia.running;
        return {
          asked: [firstForMax, secondForMax, firstForMia, secondForMia].map(
            ({ asked }) => asked
          ),
          max,
          thirdAsked: third.asked,
        };
      } finally {
        await model.settle();
      }
    });

    expect({
      ...result,
      kept: await keptOf([ids.max, ids.mia]),
    }).toStrictEqual({
      asked: [true, true, true, true],
      max: { reviews: [ids.max], tries: [] },
      thirdAsked: false,
      kept: { reviews: [ids.max, ids.mia], tries: [] },
    });
  });

  it("goes with a new start, an erasure and a removal from the staff list", async () => {
    const store = onboardingStore(env);
    const ids = await teamReviewed();
    for (const person of [ids.max, ids.mia, ids.mo]) {
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await agree(person, facts, 0, lines);
      // oxlint-disable-next-line no-await-in-loop -- one agreed and reviewed at a time, in order
      await reviewedWith(review);
    }
    const reviewed = await keptOf([ids.max, ids.mia, ids.mo]);
    // Staff give Max a new start; Mo leaves the staff list; Mia is erased.
    await store.newStart(ids.max, { type: "system" });
    const staying = ["lea", "max", "mia", "noor", "pim", "rik"] as const;
    await store.saveRoster(
      rosterOf(
        ids,
        staying,
        Object.fromEntries(staying.map((key) => [key, emailOf(ids[key])]))
      ),
      { type: "system" }
    );
    await store.eraseEntries(await accountOf(await openLink(ids.mia)), null);

    expect({
      reviewed: reviewed.reviews,
      kept: await keptOf([ids.max, ids.mia, ids.mo]),
      again: await store.reviewNext(),
    }).toStrictEqual({
      reviewed: [ids.max, ids.mia, ids.mo],
      kept: { reviews: [], tries: [] },
      again: null,
    });
  });

  it("counts a try as it asks, so runs cut off are given up too", async () => {
    const store = onboardingStore(env);
    const ids = await team();
    await mapped(ids);
    const model = heldModel();
    const start = Date.now();
    const { result } = await answeringWith(model.respond, async () => {
      // Each run is cut off as it asks, and the next comes a day later,
      // its claim long run out.
      const runs: Promise<string | null>[] = [];
      for (let round = 0; round < 14; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, in order
        const { running } = await model.start(
          async () => await store.reviewNext(start + round * dayMs)
        );
        runs.push(running);
      }
      const held = model.held();
      model.letGo();
      return { held, runs: await Promise.all(runs) };
    });

    expect({
      asked: result.held,
      // The tries used, it is given up without asking, and then not due.
      last: result.runs.slice(-2),
      lea: await storedReviewOf(ids.lea),
    }).toStrictEqual({
      asked: 12,
      last: [ids.lea, null],
      lea: null,
    });
  });

  it("is given up after its last try, and asked for no more", async () => {
    const ids = await team();
    await mapped(ids);
    const start = Date.now();
    const tried: (string | null)[] = [];
    // No model ever answers. Each try is a day after the last, past any wait.
    for (let round = 0; round < 15; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another, in order
      tried.push(await unansweredAt(start + round * dayMs));
    }

    expect({
      tries: tried.filter((person) => person === ids.lea).length,
      // The tries go on until they are used, then stop for good.
      last: tried.slice(-3),
      kept: await keptOf([ids.lea]),
      lea: await storedReviewOf(ids.lea),
    }).toStrictEqual({
      tries: 12,
      last: [null, null, null],
      kept: { reviews: [], tries: [ids.lea] },
      lea: null,
    });
  });
});
