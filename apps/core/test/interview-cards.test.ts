import { removedLine } from "@grasp-os/shared/interview-links";
import type {
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  accountOf,
  answeringWith,
  interviewOf,
  openedFor,
  refusalOf,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";

// The cards at the end of someone's interview (`InterviewApi.cards`,
// src/onboarding/interview-cards.ts): their own sentences, which a model
// sorts by what they are about. The model provider is the outside system,
// faked behind connect. The ways it can fail, tried here:
//
// - A sentence on a card that they never said, or a note that isn't there.
// - The page left without its cards when the model answers nonsense.
// - Reading the interview of someone who didn't agree, or who withdrew.
// - One interview asking for them over and over on the company's bill.

const lines: InterviewLine[] = [
  { from: "stephen", text: "What takes the most time?" },
  {
    from: "person",
    text: "Waiting for the buyer. Then I type it all over.",
    typed: true,
  },
  // One they took back.
  removedLine({ from: "person", text: "My manager shouts at me." }),
];

const progress: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "type",
  lines,
  facts: [
    {
      id: "f1",
      tag: "wait",
      text: "The buyer answers late.",
      record: "Waits for the buyer.",
      share: "team",
    },
  ],
  phase: "readback",
  wants: "readback",
  startedAt: Date.now(),
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const answer = (body: unknown): ProviderReply => ({
  text: JSON.stringify(body),
  inputTokens: 700,
  outputTokens: 80,
});

const picked = answer({
  cards: [
    {
      title: "Waiting for the buyer",
      sentences: [1, 2, 3],
      facts: ["f1", "f9"],
    },
  ],
});

/** Someone's interview, with all that was said in it kept. */
const talked = async (): Promise<{ link: Device; person: string }> => {
  const { link, person } = await openedFor();
  await interviewOf(link).save({ version: 0, progress });
  return { link, person };
};

describe("the cards at the end of an interview", () => {
  it("hold only sentences they said, whatever the model answers", async () => {
    const { link } = await talked();
    const { requests, result } = await answeringWith(
      () => picked,
      async () => await interviewOf(link).cards()
    );

    expect({
      cards: result,
      asked: requests.length,
    }).toStrictEqual({
      cards: [
        {
          title: "Waiting for the buyer",
          said: ["Waiting for the buyer.", "Then I type it all over."],
          facts: ["f1"],
        },
      ],
      asked: 1,
    });
  });

  it("are none when the model answers anything else, so the page makes its own", async () => {
    const { link } = await talked();
    const { result } = await answeringWith(
      () => ({
        text: "Sure! Here are your cards.",
        inputTokens: 9,
        outputTokens: 9,
      }),
      async () => await interviewOf(link).cards()
    );

    expect(result).toStrictEqual([]);
  });

  it("read nothing of someone who withdrew", async () => {
    const { link } = await talked();
    await interviewOf(link).withdraw();
    const { requests, result } = await answeringWith(
      () => picked,
      async () => await refusalOf(interviewOf(link).cards())
    );

    expect({ refused: result, asked: requests.length }).toMatchObject({
      refused: { code: "interview.withdrawn" },
      asked: 0,
    });
  });

  it("are put together twelve times a day at most, across a restart, and reset the next day", async () => {
    const { link, person } = await talked();
    const account = await accountOf(link);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { requests, result } = await answeringWith(
      () => picked,
      async () => {
        for (let asked = 0; asked < 12; asked += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one after the other, as a page asks
          await interviewOf(link).cards();
        }
        await evictDurableObject(onboardingStore(env));
        const afterRestart = await refusalOf(interviewOf(link).cards());
        const nextDay = await onboardingStore(env).cardsFor(account, tomorrow);
        await interviewOf(link).delete();
        const remainingKeys = await runInDurableObject(
          onboardingStore(env),
          (_instance, state) => [
            ...state.storage.kv.list({ prefix: `cards_asked:${person}` }),
          ]
        );
        return { afterRestart, nextDayOk: nextDay.ok, remainingKeys };
      }
    );

    expect({
      afterRestart: result.afterRestart,
      nextDayOk: result.nextDayOk,
      remainingKeys: result.remainingKeys,
      asked: requests.length,
    }).toMatchObject({
      afterRestart: { code: "interview.rate_limited" },
      nextDayOk: true,
      remainingKeys: [],
      asked: 12,
    });
  });
});
