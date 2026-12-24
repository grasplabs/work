/**
 * What the onboarding's store holds that nothing serves outside it, read
 * from its own tables, and an interview had in it on a day of the test's.
 */
import { participationNotice } from "@grasp-os/shared/interview-links";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { mailState, queueMail } from "../src/mail-outbox.ts";
import type { MailState, MailToQueue } from "../src/mail-outbox.ts";
import { kickoffBrief } from "../src/onboarding/kickoff.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";

/** A store, as a test reaches it. */
type Store = ReturnType<typeof onboardingStore>;

/** The records the Brain was given that rest on `person`'s interview. */
export const sentFor = async (
  person: string
): Promise<{ record: string; type: string; team: string }[]> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) =>
    state.storage.sql
      .exec<{ record: string; type: string; team: string }>(
        "SELECT record, type, team FROM brain_sent WHERE person = ? ORDER BY type, record",
        person
      )
      .toArray()
  );

/** What became of the mail `key`; null for none queued. */
export const mailOf = async (
  store: Store,
  key: string
): Promise<MailState | null> =>
  await runInDurableObject(store, (_instance, state) =>
    mailState(state.storage.sql, key)
  );

/** Queues `mail` as the store queues its own; false when its key was queued already. */
export const queued = async (
  store: Store,
  mail: MailToQueue
): Promise<boolean> =>
  await runInDurableObject(store, (_instance, state) =>
    queueMail(state.storage.sql, mail)
  );

/** What the kickoff gives Stephen's context: empty before it is in. */
export const kickoffBriefOf = async (store: Store): Promise<string> => {
  const { reading, answers } = await store.kickoff();
  return kickoffBrief(reading, answers, []);
};

/** What a call on an interview answered; a refusal is thrown. */
const valueOf = <T>(
  answer: { ok: true; value: T } | { ok: false; code: string }
): T => {
  if (!answer.ok) {
    throw new Error(`The interview refused it: ${answer.code}`);
  }
  return answer.value;
};

/**
 * `person`, whose link is out, opens their interview at `at`, takes part
 * and tells one thing, shared with their team; finished unless said.
 */
export const interviewed = async (
  store: Store,
  person: string,
  at: string,
  { finished = true }: { finished?: boolean } = {}
): Promise<void> => {
  const { roster } = await store.view();
  const address = roster?.people.find(({ id }) => id === person)?.email ?? "";
  // The account that opened it already, or one of their own.
  const held = await runInDurableObject(store, (_instance, state) =>
    state.storage.sql
      .exec<{ account: string | null }>(
        "SELECT user_id AS account FROM links WHERE person = ?",
        person
      )
      .toArray()
  );
  const account = held[0]?.account ?? `${person}'s account`;
  const { version } = valueOf(
    await store.openInterview({ account, address }, at)
  );
  valueOf(await store.participate(account, participationNotice.version, at));
  const record = "Checks every order.";
  valueOf(
    await store.saveInterview(
      account,
      version,
      {
        person: finished ? "completed" : "progress",
        told: true,
        mode: "type",
        lines: [{ from: "stephen", text: "What starts one?" }],
        facts: [
          {
            id: "f1",
            tag: "step",
            text: record,
            record,
            agreed: true,
            share: "team",
          },
        ],
        phase: finished ? "readback" : "steps",
        wants: finished ? "end" : "answer",
        startedAt: Date.parse(at),
        confirmed: 1,
        adding: false,
        addedAt: 0,
      },
      undefined,
      at
    )
  );
};
