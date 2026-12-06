import { errorPayloadSchema } from "@grasp-os/shared/errors";
import {
  factRevision,
  interviewApiPath,
  participationNotice,
} from "@grasp-os/shared/interview-links";
import type { InterviewFact } from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store.ts";
import { platformMistralKey } from "./connect-providers.ts";
import { createIdp } from "./fake-idp.ts";
import { objectIn } from "./loaded-object.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { entraPerson, routed, signedIn, unique, whoami } from "./sign-in.ts";

// What the tests of an interview's endpoints share (interview-voice.test.ts,
// interview-agreement.test.ts): someone's link, opened signed in with the
// company's sign-in as the person it was sent to, and the organization's
// provider with Stephen's two models, faked behind connect
// (test/model-provider.ts).

/**
 * The models the organization chose for these tests, its default first:
 * what reads and draws what an interview wrote down. The interview itself
 * runs on neither.
 */
export const interviewModels = [
  "anthropic/claude-sonnet-4-5",
  "anthropic/claude-opus-4-8",
] as const;

const dayMs = 24 * 60 * 60 * 1000;

/** A provider request, as far as these tests read it: its model. */
const requestModel = z.object({ model: z.unknown() });

/** A refusal's status and code. */
export const codeOf = async (response: Response) => {
  const parsed = errorPayloadSchema.safeParse(await response.json());
  return [response.status, parsed.success ? parsed.data.code : null];
};
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The day an onboarding test runs on (`onTestDay`), and the moment it
 * starts at, nine in the morning (UTC): what it seeds and what core reads
 * as today then never fall on two sides of midnight, as they could on the
 * real clock. Tomorrow's, not a calendar day of its own: the tests' staff
 * window (sign-in-config.ts) is open from a day before the real clock
 * until three days after it.
 */
export const testDay = isoDay(Date.now() + dayMs);
export const testDayStartsAt = Date.parse(`${testDay}T09:00:00.000Z`);

/**
 * The clock, core's too (its objects run in the tests' isolate), at
 * `testDayStartsAt`, running on from it. Undone with `vi.useRealTimers()`.
 */
export const onTestDay = (): void => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: testDayStartsAt,
    shouldAdvanceTime: true,
  });
};

/**
 * A link as the page holds it: its secret, and the session cookie of the
 * person signed in with the company's sign-in, which the browser sends with
 * each of its calls (GRA-1790).
 */
export interface Device {
  secret: string;
  cookie: string;
}

/** The IdP these sign-ins go through: one, so sign-ins side by side work. */
const interviewIdp = createIdp();

/** Sign-ins under way, and what answered core's calls before the first. */
const signingIn = { count: 0, before: globalThis.fetch };

/**
 * The session cookie of someone signed in through the company's sign-in
 * as `email`, end to end: core, the IdP (the fake one, answering only while
 * a sign-in is under way), back to core. The same address is the same
 * person at the IdP each time, so signing in again (on another device) is
 * them again.
 */
export const signedInAs = async (
  email: string,
  coreEnv: Env = env
): Promise<string> => {
  // Whatever answered before (a file's own IdP, say) answers again once
  // the last sign-in under way is done.
  if (signingIn.count === 0) {
    signingIn.before = globalThis.fetch;
    globalThis.fetch = interviewIdp.fetch;
  }
  signingIn.count += 1;
  const idp = interviewIdp;
  try {
    return await signedIn(
      idp,
      "microsoft",
      entraPerson(acmeTenant, "acme.test", {
        email,
        sub: `entra-sub-${email}`,
        oid: `entra-oid-${email}`,
        name: email.split("@")[0],
      }),
      { coreEnv }
    );
  } finally {
    signingIn.count -= 1;
    if (signingIn.count === 0) {
      globalThis.fetch = signingIn.before;
    }
  }
};

/**
 * One call of `path`, as the page makes it: `cookie` goes as the browser's
 * cookie, never in the body, and the rest as JSON.
 */
export const postedOnLink = async (
  path: string,
  { cookie = "", ...body }: Record<string, unknown> & { cookie?: string },
  coreEnv: Env = env
): Promise<Response> =>
  await routed(
    path,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        cookie,
      },
      body: JSON.stringify(body),
    },
    coreEnv
  );

/** One of the link's calls, as the page makes it (`postedOnLink`). */
export const onLink = async (
  body: Record<string, unknown> & { cookie?: string },
  coreEnv: Env = env
): Promise<Response> => await postedOnLink(interviewApiPath, body, coreEnv);

/**
 * The address `person`'s link went to, which signs in to open it: as the
 * store keeps it once a mail carried the link, else the list's.
 */
export const sentToOf = async (person: string): Promise<string> => {
  const store = onboardingStore(env);
  const sent = await runInDurableObject(store, (_instance, state) =>
    state.storage.sql
      .exec<{ to: string | null }>(
        'SELECT sent_to_email AS "to" FROM links WHERE person = ?',
        person
      )
      .toArray()
  );
  const { roster } = await store.view();
  return (
    sent[0]?.to ?? roster?.people.find(({ id }) => id === person)?.email ?? ""
  );
};

/** The account a link's session is for: what the store names it by. */
export const accountOf = async ({ cookie }: Device): Promise<string> => {
  const { userId } = await whoami(cookie);
  return userId;
};

/**
 * `secret`'s link opened by whoever `cookie` signs in, as the page opens it
 * first: what it answered, and the link as the page holds it.
 */
export const openLinkAs = async (secret: string, cookie: string) => {
  const response = await onLink({ action: "session", secret, cookie });
  return { response, link: { secret, cookie } };
};

/** They agree to take part, to the notice as it is now (or `notice`). */
export const participate = async (
  device: Device,
  notice: number = participationNotice.version
): Promise<Response> =>
  await onLink({ action: "participate", ...device, notice });

/** Each fact not taken out, at its revision as it stands: what approving it names. */
export const revisionsOf = async (
  facts: readonly InterviewFact[]
): Promise<{ id: string; revision: string }[]> =>
  await Promise.all(
    facts
      .filter(({ out }) => out !== true)
      .map(async (fact) => ({
        id: fact.id,
        revision: await factRevision(fact),
      }))
  );

/** They approve `facts` as they stand: each at its revision. */
export const approve = async (
  device: Device,
  facts: readonly InterviewFact[]
): Promise<Response> =>
  await onLink({
    action: "approve",
    ...device,
    facts: await revisionsOf(facts),
  });

/**
 * What a page does once someone agreed to the read-back: takes part, if it
 * didn't yet, and approves the facts it marked agreed, as they stand.
 */
export const approveAgreed = async (
  device: Device,
  facts: readonly InterviewFact[]
): Promise<void> => {
  await participate(device);
  const agreed = facts.filter(({ agreed: yes }) => yes === true);
  if (agreed.length > 0) {
    await approve(device, agreed);
  }
};

/**
 * A fresh onboarding running since yesterday, with one person (`name`) in
 * one team (`team`, no lead) whose link is out, opened signed in as them,
 * and who agreed to take part unless `participating` is false: their link
 * as the page holds it, and who they are.
 */
export const openedFor = async ({
  participating = true,
  name = "Oli Olsen",
  team = "Ops",
} = {}) => {
  const store = onboardingStore(env);
  const person = `oli-${unique()}`;
  // An address of their own, holding nothing of their id on the list.
  const email = `person-${unique()}@acme.test`;
  const roster: Roster = {
    teams: [{ id: "ops", name: team, lead: null, does: "", off: false }],
    people: [
      {
        id: person,
        name,
        team: "ops",
        email,
        title: "",
        away: false,
      },
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan({ start: isoDay(Date.now() - dayMs), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  const link = await store.linkOf(person);
  const secret = link?.split("#")[1] ?? "";
  const { link: device } = await openLinkAs(secret, await signedInAs(email));
  if (participating) {
    await participate(device);
  }
  return { link: device, person };
};

/** The same, as the page holds it: the link's secret and the session. */
export const opened = async () => {
  const { link } = await openedFor();
  return link;
};

/** The model a request went to, by its id in pi's catalog. */
export const modelOf = ({ body }: SentRequest): unknown =>
  requestModel.safeParse(body).data?.model;

/**
 * What `run` returns while the organization's provider answers each
 * request as `respond` says, from those so far; once `run` is done, it
 * answers none.
 */
export const answeringWith = async <T>(
  respond: (
    requests: readonly SentRequest[]
  ) => ProviderReply | undefined | Promise<ProviderReply | undefined>,
  run: () => Promise<T>
) => {
  let done = false;
  const fake = await answeringProvider(
    async (requests) => (done ? undefined : await respond(requests)),
    { models: interviewModels, platformKeys: [platformMistralKey] }
  );
  try {
    return { requests: fake.requests, result: await run() };
  } finally {
    done = true;
  }
};

/** What `run` returns while the organization's provider answers with `replies`. */
export const answering = async <T>(
  replies: ProviderReply[],
  run: () => Promise<T>
) => await answeringWith(() => replies.shift(), run);

/** What the onboarding counted of interviews for `model`: calls and tokens read. */
export const countedFor = async (model: string) => {
  const rows = await onboardingStore(env).usage();
  const of = rows.filter(
    (row) => row.purpose === "interviews" && row.model === model
  );
  return {
    calls: of.reduce((sum, { calls }) => sum + calls, 0),
    tokensIn: of.reduce((sum, { tokensIn }) => sum + tokensIn, 0),
  };
};

/**
 * Holds the store's own alarm for a test that draws what is due and gives
 * a team to the brain itself, step by step, as the alarm would (`drawNext`,
 * `intakeNext`). Agreeing, deleting or drawing sets the alarm half a second
 * on, and on a slow runner it got there first: it drew outside the test's
 * faked provider, so the drawing failed and waited a minute to be tried
 * again, or it took a provider reply queued for the test's own drawing, or
 * its `model.call` landed amid the test's audit events, or it
 * gave the team to the brain before the test did. Deleting the alarm isn't
 * enough: the next agreement or drawing sets it again.
 *
 * An alarm already going when the hold begins runs on: one that fired
 * between two tests, after the previous one's hold was lifted (each file's
 * `mockIdp` restores every spy after each test), reached its own intake
 * amid the next test and took that test's team. So the hold ends with the
 * held alarm run once: workerd runs one alarm of an object at a time, so
 * that run starts only once any alarm going before it has ended. That
 * alarm sets the next as it ends, or deletes it, over the hold's: the
 * hold's is set again until it ran. The alarm is then set as it was.
 */
export const holdAlarmOf = async (
  store: ReturnType<typeof onboardingStore>
): Promise<void> => {
  const { held, runs, set } = await runInDurableObject(
    store,
    async (instance, state) => {
      const spy = vi.spyOn(instance, "alarm").mockResolvedValue();
      const at = await state.storage.getAlarm();
      // Long past, whatever a test's clock says (the onboarding's are a
      // day on, `onTestDay`); workerd takes no time before 1.
      await state.storage.setAlarm(1);
      return { held: spy, runs: spy.mock.calls.length, set: at };
    }
  );
  await expect
    .poll(
      async () => {
        if (held.mock.calls.length > runs) {
          return held.mock.calls.length;
        }
        // An alarm going as the hold began set the next as it ended, or
        // none.
        await runInDurableObject(store, async (_instance, state) => {
          const now = await state.storage.getAlarm();
          if ((now === null || now > 1) && held.mock.calls.length <= runs) {
            await state.storage.setAlarm(1);
          }
        });
        return held.mock.calls.length;
      },
      { timeout: 30_000 }
    )
    .toBeGreaterThan(runs);
  if (set !== null) {
    await runInDurableObject(store, async (_instance, state) => {
      await state.storage.setAlarm(set);
    });
  }
};

/** Past the time an alarm starts model work for (ten minutes, store.ts `alarmBudgetMs`). */
const pastAlarmBudgetMs = 11 * 60_000;

/**
 * Runs the deployment's store's own alarm once, now, while it is held
 * (`holdAlarm`), so only the test runs it, with none set as it begins, as
 * the platform runs one; on a clock that stands still, so how soon the
 * next is set reads exactly. With `slow`, as one whose step of that name
 * took past its time for model work: the clock is eleven minutes on from
 * when the step begins, which then does nothing. When the alarm it left
 * is set for (null for none), in how long from its clock, in how long the
 * one set while it ran was as the slow step began (its successor, should
 * it be cut off), and whether it threw, as an alarm whose step failed does.
 */
export const runAlarmNow = async ({
  slow,
}: { slow?: "forget_lines" | "mail" } = {}): Promise<{
  armedAt: number | null;
  armedIn: number | null;
  meanwhileIn: number | null;
  threw: boolean;
}> =>
  await runInDurableObject(onboardingStore(env), async (instance, state) => {
    await state.storage.deleteAlarm();
    const base = Date.now();
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => base + ahead);
    // The step's own call, on the object the store's class made
    // (`objectIn`): the clock jumps as it begins, and it does nothing.
    const object = objectIn(instance);
    const method =
      slow === undefined
        ? undefined
        : { forget_lines: "forgetLinesNow", mail: "deliverMail" }[slow];
    let meanwhile: number | null = null;
    if (method !== undefined) {
      Reflect.set(object, method, async () => {
        meanwhile = await state.storage.getAlarm();
        ahead = pastAlarmBudgetMs;
        return null;
      });
    }
    let threw = false;
    try {
      // The store's own alarm, as its class has it: the hold on the
      // object stays, so one its timer starts meanwhile does nothing.
      const own: unknown = Reflect.get(
        Reflect.getPrototypeOf(instance) ?? {},
        "alarm"
      );
      if (typeof own !== "function") {
        throw new TypeError("The store has no alarm of its own.");
      }
      const ran: unknown = Reflect.apply(own, instance, []);
      await ran;
    } catch {
      threw = true;
    } finally {
      clock.mockRestore();
      if (method !== undefined) {
        Reflect.deleteProperty(object, method);
      }
    }
    const set = await state.storage.getAlarm();
    return {
      armedAt: set,
      armedIn: set === null ? null : set - (base + ahead),
      meanwhileIn: meanwhile === null ? null : meanwhile - base,
      threw,
    };
  });

/**
 * Runs the deployment's store's alarm as its timer would, its hold lifted
 * first: whether one was set.
 */
export const runHeldAlarm = async (): Promise<boolean> => {
  const store = onboardingStore(env);
  await runInDurableObject(store, (instance) => {
    vi.spyOn(instance, "alarm").mockRestore();
  });
  return await runDurableObjectAlarm(store);
};

/** Holds the deployment's store's alarm (`holdAlarmOf`). */
export const holdAlarm = async (): Promise<void> => {
  await holdAlarmOf(onboardingStore(env));
};

/**
 * Takes arranging the Brain's teams into regions (GRA-1993) out of the
 * store's way: every staff list a test saves owes it, and the store's
 * alarm would ask the model for it, for a test that tries something else
 * the alarm does.
 */
export const noRegionsOwed = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM draw_failures WHERE item = 'regions'");
  });
};

/** A day on: past every wait before a failed drawing or intake is tried again, and every clock a test moves on. */
const pastEveryWaitMs = 24 * 60 * 60 * 1000;

/** Most things earlier tests of a file leave due: more is a test that keeps making work. */
const leftDueMax = 200;

/**
 * Holds the store's alarm (`holdAlarm`), and moves what earlier tests of
 * the file left due out of this test's way. Tests share the one store, and
 * a drawing or intake that failed waits a minute before it is tried again:
 * on a slow runner it came due amid a later test, and was the one that
 * test's `drawNext` or `intakeNext` took (GRA-1974). Each is tried once
 * here, as by a clock a day on, with no model answering: it fails and
 * waits past the test, or is done or given up. From then on only what the
 * test makes due is drawn or taken in. A failed run of the company's
 * opinions is forgotten too: its wait held up the next test's run.
 */
export const aloneInTheStore = async (): Promise<void> => {
  await holdAlarm();
  const store = onboardingStore(env);
  const later = Date.now() + pastEveryWaitMs;
  // No reply queued: every model call fails.
  const settled = await answering([], async () => {
    for (let round = 0; round < leftDueMax; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm takes them
      const drew = await store.drawNext(later);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm takes them
      const took = await store.intakeNext(later);
      if (drew === null && took === null) {
        return true;
      }
    }
    return false;
  });
  if (!settled.result) {
    throw new Error(`Earlier tests left more than ${leftDueMax} things due.`);
  }
  await runInDurableObject(store, (_instance, state) => {
    state.storage.sql.exec("DELETE FROM draw_failures WHERE item = 'opinions'");
    // A proposal's back-off an alarm between two tests left, asked with
    // no model answering: it would set this test's alarm.
    state.storage.sql.exec(
      "DELETE FROM draw_failures WHERE item LIKE 'propose:%'"
    );
  });
};

/**
 * Deletes the alarm a test left set, while the store's own alarm is still
 * held (`aloneInTheStore`): in an `afterEach` of the test's own suite,
 * which runs before the file's (`mockIdp`) lifts the hold with the test's
 * spies. Left set, it went off between two tests, with no model
 * answering, and left a proposal's back-off for the next.
 */
export const noAlarmLeft = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};
