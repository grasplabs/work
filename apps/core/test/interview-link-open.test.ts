import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { interviewHearPath } from "@grasp-os/shared/interview-hear";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import {
  interviewApiPath,
  participationNotice,
} from "@grasp-os/shared/interview-links";
import { interviewVoicePath } from "@grasp-os/shared/interview-voice";
import type { VoiceSessionJoin } from "@grasp-os/shared/interview-voice";
import { clientDomain } from "@grasp-os/shared/names";
import type { Roster } from "@grasp-os/shared/onboarding";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";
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
  linkHolder,
  linkOpenEnabled,
} from "../src/onboarding/interview-caller.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { platformAi } from "../src/platform-ai.ts";
import { sessionRecheckMs } from "../src/session-check.ts";
import { writtenText } from "./ai-providers-fake.ts";
import { platformElevenLabsKey } from "./connect-providers.ts";
import {
  approve,
  codeOf,
  holdAlarm,
  onLink,
  postedOnLink,
} from "./interview-link.ts";
import { setStoreEnv } from "./mail-capture.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import { plan } from "./platform-providers.ts";
import { signInConfig } from "./sign-in-config.ts";
import { routed, unique, uniqueLetters } from "./sign-in.ts";

// An interview link opened by its secret alone, with no sign-in, on a
// staging test company that set `INTERVIEW_LINK_OPEN` to "true"
// (src/onboarding/interview-caller.ts `linkOpenEnabled`). The ways it can
// fail, tried here:
//
// - Opening without sign-in where it must not: a production client, a
//   custom domain, a deployment without sign-in, or the flag set to
//   anything but "true".
// - A call on a link opened by its secret alone missing on one of the
//   link's endpoints: the interview itself, its voice, its speech, a
//   recording, and live transcription, also as it checks again.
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
 * link is out, never opened: who they are, and their link's secret.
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
  const link = await store.linkOf(person);
  return { person, roster, secret: link?.split("#")[1] ?? "" };
};

/** The link opened, with no cookie, as the page opens it first. */
const openedBare = async (secret: string) =>
  await onLink({ action: "session", secret });

/** They agree to take part, with no cookie. */
const takePart = async (secret: string) =>
  await onLink({
    action: "participate",
    secret,
    notice: participationNotice.version,
  });

/** A link out, opened and agreed to, all with no cookie: who and its secret. */
const takingPart = async () => {
  const out = await linkOut();
  const session = await openedBare(out.secret);
  const agreed = await takePart(out.secret);
  return { ...out, statuses: [session.status, agreed.status] };
};

/** A line asked to be said on a link, with no cookie. */
const speak = async (secret: string, text: string) =>
  await routed(speechPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({ text, language: "en", link: { secret } }),
  });

/** A recording sent to be written down on a link, with no cookie. */
const hear = async (secret: string) => {
  const form = new FormData();
  form.set("secret", secret);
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
      link: { secret },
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

      it("names the link as its caller only for a call on a link, and never from another site", async () => {
        await deployedAt(stagingOrigin, "true");
        const own = new Headers({ "sec-fetch-site": "same-origin" });
        const elsewhere = new Headers({ "sec-fetch-site": "cross-site" });
        const mark = await sha256Hex(`secret-${unique()}`);
        expect({
          onLink: await interviewCaller(env, own, { allowLinkOpen: true }),
          notOnLink: await interviewCaller(env, own),
          crossSite: await interviewCaller(env, elsewhere, {
            allowLinkOpen: true,
          }),
          holder: linkHolder("link_open", mark),
          signedIn: linkHolder(
            { account: "user-1", address: "a@acme.test" },
            mark
          ),
        }).toStrictEqual({
          onLink: "link_open",
          notOnLink: "sign_in",
          crossSite: "cross_site",
          holder: { account: `link:${mark}`, address: "" },
          signedIn: { account: "user-1", address: "a@acme.test" },
        });
        expect(linkCallerFor(mark)).toStrictEqual(
          linkHolder("link_open", mark)
        );
      });
    });

    describe("with no cookie, on a staging test company", () => {
      beforeEach(async () => {
        await deployedAt(stagingOrigin, "true");
      });

      it("opens the link, takes part, and saves, held by the link itself", async () => {
        const { secret, person, statuses } = await takingPart();
        const saved = await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progress(),
        });
        const again = await openedBare(secret);
        expect({
          statuses,
          saved: saved.status,
          again: again.status,
          account: await accountHolding(person),
        }).toStrictEqual({
          statuses: [200, 200],
          saved: 200,
          again: 200,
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
        const opening = await postedOnLink(interviewVoicePath, {
          secret,
          action: "open",
          event: "start",
          locale: "en",
          facts: [],
          phase: "week",
          minutes: 1,
        });
        const joined: VoiceSessionJoin = await opening.json();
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
        const closing = await postedOnLink(interviewVoicePath, {
          secret,
          action: "close",
          pass: joined.pass,
        });
        await closing.body?.cancel();
        expect({
          opened: opening.status,
          token:
            "conversationToken" in joined ? joined.conversationToken : null,
          closed: closing.status,
          held: held >= platformAi.agent.maxConversationSeconds,
          after: await onboardingStore(env).voiceSaid(who),
        }).toStrictEqual({
          opened: 200,
          token: "conversation-token",
          closed: 204,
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
        await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progressWith(record),
        });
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
          session: await codeOf(await openedBare(secret)),
          saved: await codeOf(
            await onLink({
              action: "save",
              secret,
              version: 1,
              progress: progress(),
            })
          ),
          heard: await codeOf(await hear(secret)),
          voice: await codeOf(
            await postedOnLink(interviewVoicePath, {
              secret,
              action: "open",
              event: "start",
              locale: "en",
              facts: [],
              phase: "week",
              minutes: 1,
            })
          ),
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
          session: [404, "interview.link_invalid"],
          saved: [404, "interview.link_invalid"],
          heard: [404, "interview.link_invalid"],
          voice: [404, "interview.link_invalid"],
          listened: ["interview.link_invalid"],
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
          mark,
          linkCallerFor(mark).account
        );
        // A Worker isolate that still reads the flag as on asks the store,
        // whose env no longer has it.
        await setStoreEnv(store, { INTERVIEW_LINK_OPEN: "false" });
        const still = await store.transcriptionStill(
          mark,
          linkCallerFor(mark).account
        );
        const opened = await store.openLink(mark, linkCallerFor(mark));
        // Not even naming the address the link went to, as a sign-in would.
        const withAddress = await store.openLink(mark, {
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
          still: "interview.link_invalid",
          opened: "interview.link_invalid",
          withAddress: "interview.link_invalid",
        });
      });

      it("never takes a link from the person whose account holds it, and puts the interview in their Brain alone", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await linkOut();
        const mark = await sha256Hex(secret);
        const email = roster.people[0]?.email ?? "";
        const owner = personAccount();
        const store = onboardingStore(env);
        const signedIn = await store.openLink(mark, {
          account: owner,
          address: email,
        });
        // By its secret alone, on the same link.
        const bySecret = await openedBare(secret);
        const agreed = await takePart(secret);
        const record = `I file the claims ${uniqueLetters()}.`;
        await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progressWith(record),
        });
        const approved = await approve(
          { secret, cookie: "" },
          progressWith(record).facts
        );
        // Held as it was, and in their Brain alone, before they open it again.
        const held = await accountHolding(person);
        const brain = await inBrainOf(person);
        const again = await store.openLink(mark, {
          account: owner,
          address: email,
        });
        expect({
          signedIn: signedIn.ok,
          bySecret: bySecret.status,
          agreed: agreed.status,
          approved: approved.status,
          held,
          again: again.ok,
          brain,
        }).toStrictEqual({
          signedIn: true,
          bySecret: 200,
          agreed: 200,
          approved: 200,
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
        await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progressWith(record),
        });
        const approved = await approve(
          { secret, cookie: "" },
          progressWith(record).facts
        );
        const byLinkOnly = await inBrainOf(person);
        await setStoreEnv(onboardingStore(env), {
          INTERVIEW_LINK_OPEN: "false",
        });
        const store = onboardingStore(env);
        const stranger = await store.openLink(mark, {
          account: personAccount(),
          address: `someone-${unique()}@acme.test`,
        });
        const owner = personAccount();
        const claimed = await store.openLink(mark, {
          account: owner,
          address: email,
        });
        const bySecret = await store.openLink(mark, linkCallerFor(mark));
        expect({
          approved: approved.status,
          byLinkOnly,
          stranger: stranger.ok ? "ok" : stranger.code,
          claimed: claimed.ok,
          account: await accountHolding(person),
          bySecret: bySecret.ok ? "ok" : bySecret.code,
          brain: await inBrainOf(person),
        }).toStrictEqual({
          approved: 200,
          byLinkOnly: [],
          stranger: "interview.link_invalid",
          claimed: true,
          account: owner,
          bySecret: "interview.link_invalid",
          brain: [owner],
        });
      });

      it("takes nothing on a link not opened first, then everything once it is", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        const unopened = {
          agreed: await codeOf(await takePart(secret)),
          saved: await codeOf(
            await onLink({
              action: "save",
              secret,
              version: 0,
              progress: progress(),
            })
          ),
          heard: await codeOf(await hear(secret)),
        };
        const session = await openedBare(secret);
        const agreed = await takePart(secret);
        const saved = await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progress(),
        });
        expect({
          unopened,
          opened: [session.status, agreed.status, saved.status],
        }).toStrictEqual({
          unopened: {
            agreed: [404, "interview.link_invalid"],
            saved: [404, "interview.link_invalid"],
            heard: [404, "interview.link_invalid"],
          },
          opened: [200, 200, 200],
        });
      });
    });

    describe("what still guards it", () => {
      it("asks a production client to sign in, flag or not", async () => {
        await deployedAt(productionOrigin, "true");
        const { secret } = await linkOut();
        const asked = [
          await codeOf(await openedBare(secret)),
          await codeOf(await takePart(secret)),
          await codeOf(await speak(secret, "Hello there.")),
          await codeOf(await hear(secret)),
          await codeOf(
            await postedOnLink(interviewVoicePath, {
              secret,
              action: "open",
              event: "start",
              locale: "en",
              facts: [],
              phase: "week",
              minutes: 1,
            })
          ),
        ];
        const page = await listenOn(secret, productionOrigin);
        const { rest } = await page.ended();
        expect({ asked, listened: rest }).toStrictEqual({
          asked: Array.from({ length: 5 }, () => [401, "interview.sign_in"]),
          listened: ["interview.sign_in"],
        });
      });

      it('asks a staging client to sign in with the flag at anything but "true"', async () => {
        await deployedAt(stagingOrigin, "1");
        const { secret } = await linkOut();
        await expect(codeOf(await openedBare(secret))).resolves.toStrictEqual([
          401,
          "interview.sign_in",
        ]);
      });

      it("refuses another site, a secret that opens nothing, someone taken off the list, and the interviews paused", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret, person, roster } = await takingPart();
        const crossSite = await routed(interviewApiPath, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "cross-site",
          },
          body: JSON.stringify({ action: "session", secret }),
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
          unknown: await codeOf(unknown),
          paused: await codeOf(paused),
          gone: await codeOf(gone),
        }).toStrictEqual({
          crossSite: [403, "request.forbidden"],
          unknown: [404, "interview.link_invalid"],
          paused: [423, "interview.paused"],
          gone: [404, "interview.link_invalid"],
        });
      });

      it("takes nothing from someone who didn't agree to take part", async () => {
        await deployedAt(stagingOrigin, "true");
        const { secret } = await linkOut();
        const session = await openedBare(secret);
        const saved = await onLink({
          action: "save",
          secret,
          version: 0,
          progress: progress(),
        });
        const heard = await hear(secret);
        expect({
          session: session.status,
          saved: await codeOf(saved),
          heard: await codeOf(heard),
        }).toStrictEqual({
          session: 200,
          saved: [403, "interview.not_participating"],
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
