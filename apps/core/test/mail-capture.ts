/**
 * Email Sending, the one outside system mail goes to, as a test stands it
 * in for the `EMAIL` binding: it keeps every message it is given, and
 * answers each with the next answer the test planned (an `E_…` code Email
 * Sending throws), or sends it. Set through an onboarding store's env,
 * which every object in the tests' runtime shares, until the file ends
 * (start-each-file.ts puts the env back).
 */
import { runInDurableObject } from "cloudflare:test";

import type { Onboarding } from "../src/onboarding/store.ts";
import { holdAlarmOf } from "./interview-link.ts";

/** A store, as a test reaches it. */
type Store = DurableObjectStub<Onboarding>;

/** What the stand-in kept: every message given, and those it sent. */
export interface CapturedMail {
  tried: EmailMessageBuilder[];
  sent: EmailMessageBuilder[];
  /** Answers for the next sends, in order: an `E_…` code, or `sent`. */
  plan: string[];
}

/** An error as Email Sending throws it: its code, and a message. */
const sendingError = (code: string): Error =>
  Object.assign(new Error(`Email Sending refused it: ${code}`), { code });

/**
 * Sets vars on the store's own env, which in the tests' runtime is every
 * object's, and the tests' `env` too. Returns what they were, to put back.
 */
export const setStoreEnv = async (
  store: Store,
  vars: Record<string, unknown>
): Promise<Record<string, unknown>> =>
  await runInDurableObject(store, (instance) => {
    const objectEnv: unknown = Reflect.get(instance, "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The Onboarding object has no env");
    }
    const was = Object.fromEntries(
      Object.keys(vars).map((name) => [name, Reflect.get(objectEnv, name)])
    );
    for (const [name, value] of Object.entries(vars)) {
      Reflect.set(objectEnv, name, value);
    }
    return was;
  });

/** Binds `EMAIL` to a stand-in answering each send as `answerOf` says. */
const standIn = async (
  store: Store,
  captured: CapturedMail,
  answerOf: () => string
): Promise<CapturedMail> => {
  const binding = {
    send: async (message: EmailMessageBuilder): Promise<EmailSendResult> => {
      captured.tried.push(message);
      const answer = answerOf();
      if (answer !== "sent") {
        throw sendingError(answer);
      }
      captured.sent.push(message);
      return await Promise.resolve({
        messageId: `<${crypto.randomUUID()}@mail.grasp.test>`,
      });
    },
  };
  await setStoreEnv(store, { EMAIL: binding });
  return captured;
};

/** Stands Email Sending in for the `EMAIL` binding, from now on. */
export const captureMail = async (
  store: Store,
  ...plan: string[]
): Promise<CapturedMail> => {
  const captured: CapturedMail = { tried: [], sent: [], plan };
  return await standIn(store, captured, () => captured.plan.shift() ?? "sent");
};

/** What a stand-in behind the gateway's limit kept, and its window. */
export interface LimitedMail extends CapturedMail {
  /** Starts the limit's next window. */
  nextWindow: () => void;
}

/**
 * Stands the gateway in for the `EMAIL` binding, from now on: it sends at
 * most `limit` mails a window, refusing the rest as it does
 * (`E_RATE_LIMIT_EXCEEDED`), until the test starts the next window.
 */
export const limitMail = async (
  store: Store,
  limit: number
): Promise<LimitedMail> => {
  let used = 0;
  const captured = await standIn(
    store,
    { tried: [], sent: [], plan: [] },
    () => {
      if (used >= limit) {
        return "E_RATE_LIMIT_EXCEEDED";
      }
      used += 1;
      return "sent";
    }
  );
  return {
    ...captured,
    nextWindow: () => {
      used = 0;
    },
  };
};

/** The gateway limit's window. */
const windowMs = 60 * 1000;

/**
 * Delivers `store`'s mail as its alarm would, from `from` until `until`
 * (ms): each delivery at the time the last one answered, a limited
 * stand-in's window (`mail`) starting again each minute. Returns when the
 * next is due, or null once none is queued.
 */
export const deliverUntil = async (
  store: Store,
  from: number,
  until: number,
  mail?: LimitedMail
): Promise<number | null> => {
  let at = from;
  let window = from;
  while (at < until) {
    if (at - window >= windowMs) {
      mail?.nextWindow();
      window = at;
    }
    // One delivery after another, as the alarm runs them.
    // oxlint-disable-next-line no-await-in-loop
    const next = await store.deliverMail(at);
    if (next === null) {
      return null;
    }
    at = Math.max(next, at + 1);
  }
  return at;
};

/**
 * Queues the links of a roster of `size` people at once, as a store
 * releases a roster's: one team, the interviews open since yesterday. The
 * store's own alarm is held first, so the test alone sends its mail:
 * saving the roster sets the alarm half a second on, and on a slow runner
 * it went off amid the test and sent the admin's update too, on the days
 * one goes (Mondays and Thursdays).
 */
export const releaseRoster = async (store: Store, size: number) => {
  await holdAlarmOf(store);
  const by = { type: "system" } as const;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await store.saveRoster(
    {
      teams: [{ id: "ops", name: "Ops", lead: null, does: "", off: false }],
      people: Array.from({ length: size }, (_, at) => ({
        id: `person-${at}`,
        name: `Person ${at}`,
        email: `person-${at}@acme.test`,
        team: "ops",
        title: "",
        away: false,
      })),
    },
    by
  );
  await store.savePlan({ start: yesterday.slice(0, 10), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  return await store.releaseDue();
};
