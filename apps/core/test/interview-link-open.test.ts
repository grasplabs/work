import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { interviewHearPath } from "@grasp-os/shared/interview-hear";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import {
  interviewLinkParam,
  participationNotice,
} from "@grasp-os/shared/interview-links";
import type { VoiceOpen } from "@grasp-os/shared/interview-voice";
import { clientDomain } from "@grasp-os/shared/names";
import type { Roster } from "@grasp-os/shared/onboarding";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import type { CoreApi } from "@grasp-os/shared/rpc";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";
import type { RpcStub } from "capnweb";
import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { emailHashOf } from "../src/erased-people.ts";
import {
  interviewCaller,
  linkCallerFor,
  linkOpenEnabled,
  sessionCaller,
} from "../src/onboarding/interview-caller.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { platformAi } from "../src/platform-ai.ts";
import { sessionRecheckMs } from "../src/session-check.ts";
import { writtenText } from "./ai-providers-fake.ts";
import { platformElevenLabsKey } from "./connect-providers.ts";
import { codeOf, holdAlarm, revisionsOf } from "./interview-link.ts";
import { setStoreEnv } from "./mail-capture.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import { plan } from "./platform-providers.ts";
import { signInConfig } from "./sign-in-config.ts";
import { openRpc, outcome, routed, unique, uniqueLetters } from "./sign-in.ts";

// An interview link opened by its secret alone, with no sign-in, on a
// staging test company that set `INTERVIEW_LINK_OPEN` to "true"
// (src/onboarding/interview-caller.ts `linkOpenEnabled`). The ways it can
// fail, tried here:
//
// - Opening without sign-in where it must not: a production client, a
//   custom domain, a deployment without sign-in, or the flag set to
//   anything but "true".
// - A call on a link opened by its secret alone missing on one of the
//   interview's ways in: its calls over core's connection
//   (`CoreApi.interview`), its voice, its speech, a recording, and live
//   transcription, also as it checks again.
// - What else guards a link going with the sign-in: another site, a
//   secret that opens nothing, a person taken off the list, the
//   interviews paused, someone who didn't agree to take part.
// - The flag opening more than a link: an admin's speech still asks for
//   an admin signed in.

/** A staging test company's own origin: one client below staging's domain. */
const stagingOrigin = `https://testco.${clientDomain("staging")}`;

/** A production client's own origin. */
const productionOrigin = `https://testco.${clientDomain("production")}`;

/** The deployment's sign-in, at `origin`. */
const signInAt = (origin: string) => ({ ...signInConfig, origin });

/** Whether a link's secret alone opens it with sign-in at `origin`, the flag `open`. */
const enabledAt = (origin: string | undefined, open?: string): boolean =>
  linkOpenEnabled({
    INTERVIEW_LINK_OPEN: open,
    SIGN_IN: origin === undefined ? undefined : signInAt(origin),
  });

const dayMs = 24 * 60 * 60 * 1000;

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What the store's env (the tests' too) held before a test set it. */
let was: Record<string, unknown> | undefined;

/**
 * The deployment's sign-in at `origin`, and its `INTERVIEW_LINK_OPEN` as
 * `open`, on the store's env, which is the tests' too: put back after the
 * test.
 */
const deployedAt = async (origin: string, open: string | undefined) => {
  const set = await setStoreEnv(onboardingStore(env), {
    SIGN_IN: signInAt(origin),
    INTERVIEW_LINK_OPEN: open,
  });
  was ??= set;
};

/** Where an interview stands, as a page saves it. */
const progress = (): InterviewProgress => ({
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What did you do this morning?" },
    { from: "person", text: "I checked the invoices.", typed: true },
  ],
  facts: [],
  phase: "story",
  wants: "answer",
  startedAt: Date.now(),
  confirmed: 0,
  adding: false,
  addedAt: 0,
});

/**
 * An onboarding running since yesterday, with one person in Ops whose
 * link is out, never opened: who they are, and their link's secret, read
 * from the link the store sends them (`?link=`).
 */
const linkOut = async () => {
  const store = onboardingStore(env);
  const person = `oli-${unique()}`;
  const roster: Roster = {
    teams: [{ id: "ops", name: "Ops", lead: null, does: "", off: false }],
    people: [
      {
        id: person,
        name: "Oli Olsen",
        team: "ops",
        email: `person-${unique()}@acme.test`,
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
  const link = new URL((await store.linkOf(person)) ?? "", "https://link.test");
  return {
    person,
    roster,
    path: link.pathname,
    secret: link.searchParams.get(interviewLinkParam) ?? "",
  };
};

/** The interview core's connection hands out for `secret`. */
type LinkInterview = ReturnType<RpcStub<CoreApi>["interview"]>;

/**
 * `call` on the interview `secret` opens, over a connection with no
 * cookie that the page at `origin` opened, as a page loads it.
 */
const onLink = async <T>(
  secret: string,
  call: (interview: LinkInterview) => Promise<T>,
  origin = stagingOrigin
): Promise<T> => {
  const { core } = await openRpc(undefined, { origin });
  try {
    return await call(core.interview(secret));
  } finally {
    core[Symbol.dispose]();
  }
};

/** The link opened, with no cookie, as the page opens it first: "ok", or its refusal's code. */
const openedBare = async (secret: string, origin = stagingOrigin) =>
  await outcome(
    onLink(secret, async (interview) => await interview.open(), origin)
  );

/** They agree to take part, with no cookie: "ok", or its refusal's code. */
const takePart = async (secret: string, origin = stagingOrigin) =>
  await outcome(
    onLink(
      secret,
      async (interview) =>
        await interview.participate(participationNotice.version),
      origin
    )
  );

/** A save of `sent`, with no cookie: "ok", or its refusal's code. */
const saveOn = async (
  secret: string,
  version: number,
  sent: InterviewProgress = progress()
) =>
  await outcome(
    onLink(
      secret,
      async (interview) => await interview.save({ version, progress: sent })
    )
  );

/** They approve `facts` as they stand, with no cookie: "ok", or its refusal's code. */
const approveOn = async (secret: string, facts: readonly InterviewFact[]) => {
  const approved = await revisionsOf(facts);
  return await outcome(
    onLink(secret, async (interview) => await interview.approve(approved))
  );
};

/** A live conversation opened at the start, as the page asks for it. */
const voiceStart: VoiceOpen = {
  event: "start",
  locale: "en",
  facts: [],
  phase: "week",
  minutes: 1,
};

/** A live conversation opened with no cookie: "ok", or its refusal's code. */
const voiceOn = async (secret: string, origin = stagingOrigin) =>
  await outcome(
    onLink(
      secret,
      async (interview) => await interview.openVoice(voiceStart),
      origin
    )
  );

/** A link out, opened and agreed to, all with no cookie: who and its secret. */
const takingPart = async () => {
  const out = await linkOut();
  const opened = [await openedBare(out.secret), await takePart(out.secret)];
  if (opened.some((answer) => answer !== "ok")) {
    throw new Error(`Not taking part: ${opened.join(", ")}`);
  }
  return out;
};

/** A line asked to be said on a link, with no cookie. */
const speak = async (secret: string, text: string) =>
  await routed(speechPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({
      text,
      language: "en",
      interview: { link: secret },
    }),
  });

/** A recording sent to be written down on a link, with no cookie. */
const hear = async (secret: string) => {
  const form = new FormData();
  form.set("link", secret);
  form.set("locale", "en");
  form.set("seconds", "2.4");
  form.set(
    "audio",
    new File([`recording-${unique()}${"x".repeat(2000)}`], "stretch", {
      type: "audio/webm",
    })
  );
  return await routed(interviewHearPath, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: form,
  });
};

/** What core sends the page on a transcription socket, as these tests read it. */
const messageSchema = z.object({
  type: z.string(),
  code: z.string().optional(),
});

/**
 * A transcription socket the page opened on the deployment's own origin,
 * with no cookie, started on `secret`'s link: each message's type, or an
 * error's code.
 */
const listenOn = async (secret: string, origin = stagingOrigin) => {
  const ctx = createExecutionContext();
  const response = await routed(
    transcriptionPath,
    { headers: { Upgrade: "websocket", Origin: origin } },
    env,
    ctx
  );
  const socket = response.webSocket;
  if (!socket) {
    throw new Error(`Expected a WebSocket, got ${response.status}`);
  }
  const received: string[] = [];
  let read = 0;
  let arrived = Promise.withResolvers<null>();
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("message", (event) => {
    const message = messageSchema.parse(JSON.parse(String(event.data)));
    received.push(message.code ?? message.type);
    arrived.resolve(null);
  });
  socket.addEventListener("close", (event) => {
    closed.resolve(event.code);
    arrived.resolve(null);
  });
  socket.accept();
  closeWhenTestEnds(socket);
  socket.send(
    JSON.stringify({
      type: "start",
      language: "en",
      sampleRate: 16_000,
      interview: { link: secret },
    })
  );
  return {
    socket,
    next: async (): Promise<string | undefined> => {
      while (read === received.length && socket.readyState === WebSocket.OPEN) {
        arrived = Promise.withResolvers<null>();
        // oxlint-disable-next-line no-await-in-loop -- one message at a time
        await arrived.promise;
      }
      const message = received[read];
      read += 1;
      return message;
    },
    ended: async () => {
      const code = await closed.promise;
      await waitOnExecutionContext(ctx);
      return { rest: received.slice(read), code };
    },
  };
};

/** A tenth of a second of 16 kHz audio. */
const tenthOfASecond = (): Uint8Array => new Uint8Array(3200).fill(7);

/** The account the store holds `person`'s link under. */
const accountHolding = async (person: string): Promise<string | null> =>
  await runInDurableObject(
    onboardingStore(env),
    (_instance, state) =>
      state.storage.sql
        .exec<{ account: string | null }>(
          "SELECT user_id AS account FROM links WHERE person = ?",
          person
        )
        .toArray()[0]?.account ?? null
  );

/** Where `person`'s interview stands in the store: what of it is kept. */
const keptOf = async (person: string) =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const count = (table: string): number =>
      state.storage.sql
        .exec<{ n: number }>(
          `SELECT count(*) AS n FROM ${table} WHERE person = ?`,
          person
        )
        .one().n;
    const [link] = state.storage.sql
      .exec<{ account: string | null; erased: string | null }>(
        "SELECT user_id AS account, erased_at AS erased FROM links WHERE person = ?",
        person
      )
      .toArray();
    return {
      account: link?.account ?? null,
      erased: link?.erased !== null && link?.erased !== undefined,
      codes: count("link_codes"),
      interviews: count("interviews"),
      participations: count("participations"),
      approvals: count("approvals"),
    };
  });

/** Where the interview stands with one fact said, as a page saves it. */
const progressWith = (record: string): InterviewProgress => ({
  ...progress(),
  facts: [{ id: "f1", tag: "step", text: record, record }],
});

/**
 * The accounts whose own Brain is to hold `person`'s interview, as the
 * store decided it now (`brain_interviews`, standing), added or not.
 */
const inBrainOf = async (person: string): Promise<string[]> => {
  // Decides what is due first, as core's clock does.
  await onboardingStore(env).interviewsToAdd();
  return await runInDurableObject(onboardingStore(env), (_instance, state) =>
    state.storage.sql
      .exec<{ account: string }>(
        "SELECT user_id AS account FROM brain_interviews WHERE person = ? AND erase = 0",
        person
      )
      .toArray()
      .map(({ account }) => account)
  );
};

/** A person's account, as core's sign-in makes them: never a link's. */
const personAccount = (): string => `user-${unique()}${unique()}`;

describe(
  "an interview link opened by its secret alone on staging",
  { timeout: 60_000 },
  () => {
    beforeEach(async () => {
      await holdAlarm();
    });

    afterEach(async () => {
      vi.useRealTimers();
      if (was !== undefined) {
        await setStoreEnv(onboardingStore(env), was);
        was = undefined;
      }
    });

    describe("where it opens", () => {
      it('opens only on a client of staging or this machine, with the flag at "true"', () => {
        expect({
          staging: enabledAt(stagingOrigin, "true"),
          localhost: enabledAt("http://localhost:5173", "true"),
          loopback: enabledAt("http://127.0.0.1:8787", "true"),
          loopbackSix: enabledAt("http://[::1]:8787", "true"),
          production: enabledAt(productionOrigin, "true"),
          stagingItself: enabledAt(
            `https://${clientDomain("staging")}`,
            "true"
          ),
          stagingLookalike: enabledAt(
            `https://evil-${clientDomain("staging")}`,
            "true"
          ),
          stagingAsPrefix: enabledAt(
            `https://testco.${clientDomain("staging")}.elsewhere.test`,
            "true"
          ),
          customDomain: enabledAt("https://interviews.acme.test", "true"),
          testsOwn: enabledAt(signInConfig.origin, "true"),
          noSignIn: enabledAt(undefined, "true"),
          notAnOrigin: enabledAt("not an origin", "true"),
          flagFalse: enabledAt(stagingOrigin, "false"),
          flagOne: enabledAt(stagingOrigin, "1"),
          flagUpper: enabledAt(stagingOrigin, "TRUE"),
          flagEmpty: enabledAt(stagingOrigin, ""),
          flagUnset: enabledAt(stagingOrigin),
          trailingDot: enabledAt(`${stagingOrigin}.`, "true"),
          mixedCase: enabledAt(
            `https://TestCo.${clientDomain("staging")}`,
            "true"
          ),
          twoLabels: enabledAt(
            `https://a.testco.${clientDomain("staging")}`,
            "true"
          ),
          emptyLabel: enabledAt(`https://.${clientDomain("staging")}`, "true"),
          adminHost: enabledAt(
            `https://admin.${clientDomain("staging")}`,
            "true"
          ),
          authRelay: enabledAt(
            `https://auth.${clientDomain("staging")}`,
            "true"
          ),
          plainHttp: enabledAt(
            `http://testco.${clientDomain("staging")}`,
            "true"
          ),
          otherPort: enabledAt(`${stagingOrigin}:8443`, "true"),
          withPath: enabledAt(`${stagingOrigin}/interview`, "true"),
        }).toStrictEqual({
          staging: true,
          localhost: true,
          loopback: true,
          loopbackSix: true,
          production: false,
          stagingItself: false,
          stagingLookalike: false,
          stagingAsPrefix: false,
          customDomain: false,
          testsOwn: false,
          noSignIn: false,
          notAnOrigin: false,
          flagFalse: false,
          flagOne: false,
          flagUpper: false,
          flagEmpty: false,
          flagUnset: false,
          trailingDot: false,
          mixedCase: false,
          twoLabels: false,
          emptyLabel: false,
          adminHost: false,
          authRelay: false,
          plainHttp: false,
          otherPort: false,
          withPath: false,
        });
      });

      it("names the link as its caller only for a call naming a secret, and never from another site", async () => {
        await deployedAt(stagingOrigin, "true");
        const own = new Headers({ "sec-fetch-site": "same-origin" });
        const elsewhere = new Headers({ "sec-fetch-site": "cross-site" });
        const secret = randomToken();
        const mark = await sha256Hex(secret);
        expect({
          onLink: await interviewCaller(env, own, secret),
          notOnLink: await interviewCaller(env, own),
          notASecret: await interviewCaller(env, own, "short"),
          crossSite: await interviewCaller(env, elsewhere, secret),
          connection: await sessionCaller(env, new Headers(), secret),
          caller: linkCallerFor(mark),
        }).toStrictEqual({
          onLink: { account: `link:${mark}`, address: "" },
          notOnLink: "sign_in",
          notASecret: "sign_in",
          crossSite: "cross_site",
          connection: { account: `link:${mark}`, address: "" },
          caller: { account: `link:${mark}`, address: "" },
        });
      });

      it("sends each person the interviews' page with their link's secret in it only where it alone opens it", async () => {
        await deployedAt(stagingOrigin, "true");
        const open = await linkOut();
        await setStoreEnv(onboardingStore(env), {
          INTERVIEW_LINK_OPEN: "false",
        });
        const signingIn = await onboardingStore(env).linkOf(open.person);
        expect({
          open: [open.path, open.secret.length],
          signingIn,
        }).toStrictEqual({
          open: [interviewPagePath, 43],
          signingIn: interviewPagePath,
        });
      });
    });

    describe("with no cookie, on a staging test company", () => {
      beforeEach(async () => {
        await deployedAt(stagingOrigin, "true");
      });

      it("opens the link, takes part, and saves, held by the link itself", async () => {
        const { secret, person } = await takingPart();
        const saved = await onLink(
          secret,
          async (interview) =>
            await interview.save({ version: 0, progress: progress() })
        );
        const again = await openedBare(secret);
        expect({
          saved,
          again,
          account: await accountHolding(person),
        }).toStrictEqual({
          saved: { saved: true, version: 1 },
          again: "ok",
          account: `link:${await sha256Hex(secret)}`,
        });
      });

      it("says a line on the link", async () => {
        const { secret } = await takingPart();
        const text = `Hello there, ${uniqueLetters()}.`;
        const said = await speak(secret, text);
        const body = z
          .object({
            mime: z.string(),
            words: z.array(z.object({ text: z.string() })),
          })
          .parse(await said.json());
        expect({
          status: said.status,
          mime: body.mime,
          words: body.words.map(({ text: word }) => word),
        }).toStrictEqual({
          status: 200,
          mime: "audio/mpeg",
          words: text.split(" "),
        });
      });

      it("opens a live conversation on the link and closes it, giving back what it didn't use", async () => {
        await runInDurableObject(onboardingStore(env), (_instance, state) => {
          state.storage.sql.exec("DELETE FROM voice_conversations");
        });
        const { secret, person } = await takingPart();
        const who = `link:${person}:heard`;
        await plan(platformElevenLabsKey, [
          {
            status: 200,
            body: {
              token: "conversation-token",
              conversation_id: `conv_${unique()}`,
            },
          },
        ]);
        const joined = await onLink(
          secret,
          async (interview) => await interview.openVoice(voiceStart)
        );
        const held = await onboardingStore(env).voiceSaid(who);
        await plan(platformElevenLabsKey, [
          {
            status: 200,
            body: {
              agent_id: platformAi.agent.id,
              conversation_id: "conv_any",
              status: "done",
              transcript: [],
              metadata: { call_duration_secs: 60 },
            },
          },
        ]);
        const closed = await outcome(
          onLink(secret, async (interview) => {
            await interview.closeVoice(joined.pass);
          })
        );
        expect({
          token:
            "conversationToken" in joined ? joined.conversationToken : null,
          closed,
          held: held >= platformAi.agent.maxConversationSeconds,
          after: await onboardingStore(env).voiceSaid(who),
        }).toStrictEqual({
          token: "conversation-token",
          closed: "ok",
          held: true,
          after: held - platformAi.agent.maxConversationSeconds + 60,
        });
      });

      it("writes a recording down on the link", async () => {
        const { secret } = await takingPart();
        const heard = await hear(secret);
        expect({
          status: heard.status,
          body: await heard.json(),
        }).toStrictEqual({ status: 200, body: { heard: writtenText } });
      });

      it("listens live on the link, checks it again as it goes, and stops once the link no longer may", async () => {
        const { secret } = await takingPart();
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const page = await listenOn(secret);
        const ready = await page.next();
        // Checked again with the link still open to it: it goes on.
        await vi.advanceTimersByTimeAsync(sessionRecheckMs);
        page.socket.send(tenthOfASecond());
        const partial = await page.next();
        // Checked again once the interviews are paused: by the link, and refused.
        await onboardingStore(env).setPaused(true, { type: "system" });
        await vi.advanceTimersByTimeAsync(sessionRecheckMs);
        const { rest, code } = await page.ended();
        expect({ ready, partial, rest, code }).toStrictEqual({
          ready: "ready",
          partial: "partial",
          rest: ["interview.paused"],
          code: 1008,
        });
      });

      it("stops a live socket once the flag is taken away", async () => {
        const { secret } = await takingPart();
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const page = await listenOn(secret);
        const ready = await page.next();
        await setStoreEnv(onboardingStore(env), {
          INTERVIEW_LINK_OPEN: "false",
        });
        await vi.advanceTimersByTimeAsync(sessionRecheckMs);
        const { rest, code } = await page.ended();
        expect({ ready, rest, code }).toStrictEqual({
          ready: "ready",
          rest: ["interview.sign_in"],
          code: 1008,
        });
      });
    });

    describe("the link's own account", () => {
      it("is erased with its entry: the interview, its code, taking part and approvals go, and the link opens nothing", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await takingPart();
        const record = `I check invoices ${uniqueLetters()}.`;
        await saveOn(secret, 0, progressWith(record));
        const before = await keptOf(person);
        const email = roster.people[0]?.email ?? "";
        const found = await onboardingStore(env).eraseEntries(
          personAccount(),
          await emailHashOf(env, email)
        );
        const after = await keptOf(person);
        const page = await listenOn(secret);
        const { rest } = await page.ended();
        expect({
          before: { ...before, account: before.account?.split(":")[0] },
          found,
          after,
          session: await openedBare(secret),
          saved: await saveOn(secret, 1),
          heard: await codeOf(await hear(secret)),
          voice: await voiceOn(secret),
          listened: rest,
        }).toStrictEqual({
          before: {
            account: "link",
            erased: false,
            codes: 1,
            interviews: 1,
            participations: 1,
            approvals: 0,
          },
          found: 1,
          after: {
            account: null,
            erased: true,
            codes: 0,
            interviews: 0,
            participations: 0,
            approvals: 0,
          },
          session: "interview.not_found",
          saved: "interview.not_found",
          heard: [404, "interview.not_found"],
          voice: "interview.not_found",
          listened: ["interview.not_found"],
        });
      });

      it("keeps no address under it when its entry leaves the list", async () => {
        await deployedAt(stagingOrigin, "true");
        const { person, roster } = await takingPart();
        await onboardingStore(env).saveRoster(
          {
            ...roster,
            people: roster.people.filter(({ id }) => id !== person),
          },
          { type: "system" }
        );
        const kept = await runInDurableObject(
          onboardingStore(env),
          (_instance, state) =>
            state.storage.sql
              .exec<{ n: number }>(
                "SELECT count(*) AS n FROM left_addresses WHERE user_id LIKE 'link:%'"
              )
              .one().n
        );
        expect(kept).toBe(0);
      });

      it("opens nothing in the store once its own env no longer lets it, also as live transcription checks again", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, roster } = await takingPart();
        const mark = await sha256Hex(secret);
        const store = onboardingStore(env);
        const whileOpen = await store.transcriptionStill(
          linkCallerFor(mark).account
        );
        // A Worker isolate that still reads the flag as on asks the store,
        // whose env no longer has it.
        await setStoreEnv(store, { INTERVIEW_LINK_OPEN: "false" });
        const still = await store.transcriptionStill(
          linkCallerFor(mark).account
        );
        const opened = await store.openInterview(linkCallerFor(mark));
        // Not even naming the address the link went to, as a sign-in would.
        const withAddress = await store.openInterview({
          ...linkCallerFor(mark),
          address: roster.people[0]?.email ?? "",
        });
        expect({
          whileOpen: whileOpen.ok,
          still: still.ok ? "ok" : still.code,
          opened: opened.ok ? "ok" : opened.code,
          withAddress: withAddress.ok ? "ok" : withAddress.code,
        }).toStrictEqual({
          whileOpen: true,
          still: "interview.not_found",
          opened: "interview.not_found",
          withAddress: "interview.not_found",
        });
      });

      it("never takes a link from the person whose account holds it, and puts the interview in their Brain alone", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await linkOut();
        const email = roster.people[0]?.email ?? "";
        const owner = personAccount();
        const store = onboardingStore(env);
        const signedIn = await store.openInterview({
          account: owner,
          address: email,
        });
        // By its secret alone, on the same link.
        const bySecret = await openedBare(secret);
        const agreed = await takePart(secret);
        const record = `I file the claims ${uniqueLetters()}.`;
        await saveOn(secret, 0, progressWith(record));
        const approved = await approveOn(secret, progressWith(record).facts);
        // Held as it was, and in their Brain alone, before they open it again.
        const held = await accountHolding(person);
        const brain = await inBrainOf(person);
        const again = await store.openInterview({
          account: owner,
          address: email,
        });
        expect({
          signedIn: signedIn.ok,
          bySecret,
          agreed,
          approved,
          held,
          again: again.ok,
          brain,
        }).toStrictEqual({
          signedIn: true,
          bySecret: "ok",
          agreed: "ok",
          approved: "ok",
          held: owner,
          again: true,
          brain: [owner],
        });
      });

      it("leaves a link it opened for its person to take by their verified address once the flag is off, and puts nothing in a Brain until then", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await takingPart();
        const mark = await sha256Hex(secret);
        const email = roster.people[0]?.email ?? "";
        const record = `I plan the routes ${uniqueLetters()}.`;
        await saveOn(secret, 0, progressWith(record));
        const approved = await approveOn(secret, progressWith(record).facts);
        const byLinkOnly = await inBrainOf(person);
        await setStoreEnv(onboardingStore(env), {
          INTERVIEW_LINK_OPEN: "false",
        });
        const store = onboardingStore(env);
        const stranger = await store.openInterview({
          account: personAccount(),
          address: `someone-${unique()}@acme.test`,
        });
        const owner = personAccount();
        const claimed = await store.openInterview({
          account: owner,
          address: email,
        });
        const bySecret = await store.openInterview(linkCallerFor(mark));
        expect({
          approved,
          byLinkOnly,
          stranger: stranger.ok ? "ok" : stranger.code,
          claimed: claimed.ok,
          account: await accountHolding(person),
          bySecret: bySecret.ok ? "ok" : bySecret.code,
          brain: await inBrainOf(person),
        }).toStrictEqual({
          approved: "ok",
          byLinkOnly: [],
          stranger: "interview.not_found",
          claimed: true,
          account: owner,
          bySecret: "interview.not_found",
          brain: [owner],
        });
      });

      it("takes nothing on a link not opened first, then everything once it is", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        const unopened = {
          agreed: await takePart(secret),
          saved: await saveOn(secret, 0),
          heard: await codeOf(await hear(secret)),
        };
        const opened = [
          await openedBare(secret),
          await takePart(secret),
          await saveOn(secret, 0),
        ];
        expect({ unopened, opened }).toStrictEqual({
          unopened: {
            agreed: "interview.not_found",
            saved: "interview.not_found",
            heard: [404, "interview.not_found"],
          },
          opened: ["ok", "ok", "ok"],
        });
      });
    });

    describe("what still guards it", () => {
      it("asks a production client to sign in, flag or not", async () => {
        // A secret a staging test company sent, on a production client.
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        await deployedAt(productionOrigin, "true");
        const called = [
          await openedBare(secret, productionOrigin),
          await takePart(secret, productionOrigin),
          await voiceOn(secret, productionOrigin),
        ];
        const asked = [
          await codeOf(await speak(secret, "Hello there.")),
          await codeOf(await hear(secret)),
        ];
        const page = await listenOn(secret, productionOrigin);
        const { rest } = await page.ended();
        expect({ called, asked, listened: rest }).toStrictEqual({
          called: Array.from({ length: 3 }, () => "interview.sign_in"),
          asked: Array.from({ length: 2 }, () => [401, "interview.sign_in"]),
          listened: ["interview.sign_in"],
        });
      });

      it('asks a staging client to sign in with the flag at anything but "true"', async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        await deployedAt(stagingOrigin, "1");
        await expect(openedBare(secret)).resolves.toBe("interview.sign_in");
      });

      it("refuses another site, a secret that opens nothing, someone taken off the list, and the interviews paused", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await takingPart();
        // The connection another site's page opens, and its recording.
        const crossSite = await routed("/rpc", {
          headers: { Upgrade: "websocket", Origin: "https://elsewhere.test" },
        });
        const form = new FormData();
        form.set("link", secret);
        const crossSiteHeard = await routed(interviewHearPath, {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
          body: form,
        });
        const unknown = await openedBare(randomToken());
        const store = onboardingStore(env);
        await store.setPaused(true, { type: "system" });
        const paused = await openedBare(secret);
        await store.setPaused(false, { type: "system" });
        await store.saveRoster(
          {
            ...roster,
            people: roster.people.filter(({ id }) => id !== person),
          },
          { type: "system" }
        );
        const gone = await openedBare(secret);
        expect({
          crossSite: await codeOf(crossSite),
          crossSiteHeard: await codeOf(crossSiteHeard),
          unknown,
          paused,
          gone,
        }).toStrictEqual({
          crossSite: [403, "request.forbidden"],
          crossSiteHeard: [403, "request.forbidden"],
          unknown: "interview.not_found",
          paused: "interview.paused",
          gone: "interview.not_found",
        });
      });

      it("takes nothing from someone who didn't agree to take part", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        const session = await openedBare(secret);
        const saved = await saveOn(secret, 0);
        const heard = await hear(secret);
        expect({
          session,
          saved,
          heard: await codeOf(heard),
        }).toStrictEqual({
          session: "ok",
          saved: "interview.not_participating",
          heard: [403, "interview.not_participating"],
        });
      });

      it("still asks an admin to sign in for a line said with no link", async () => {
        await deployedAt(stagingOrigin, "true");
        const said = await routed(speechPath, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ text: "Hello there.", language: "en" }),
        });
        await expect(codeOf(said)).resolves.toStrictEqual([
          401,
          "auth.unauthenticated",
        ]);
      });
    });
  }
);
