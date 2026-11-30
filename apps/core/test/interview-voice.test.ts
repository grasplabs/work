import { errorPayloadSchema } from "@grasp-os/shared/errors";
import { interviewVoicePath } from "@grasp-os/shared/interview-voice";
import type { VoiceSessionJoin } from "@grasp-os/shared/interview-voice";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store.ts";
import { platformAi } from "../src/platform-ai.ts";
import { allEvents } from "./audit-events.ts";
import { platformElevenLabsKey } from "./connect-providers.ts";
import {
  codeOf,
  holdAlarm,
  onLink,
  opened,
  openedFor,
  openLinkAs,
  participate,
  postedOnLink,
  signedInAs,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import { carrying, plan } from "./platform-providers.ts";
import { unique } from "./sign-in.ts";

// An interview held as one live conversation with Grasp's ElevenLabs agent
// (src/onboarding/voice.ts), over its endpoint, as the page asks for it.
// ElevenLabs is the outside system, answered by the providers' fake behind
// connect with Grasp's key. The agent writes down what was said itself,
// through a tool of the page's: core calls no model for it. The ways it
// can fail, tried here:
//
// - Grasp's key reaching the page: the page gets a conversation token and
//   a pass.
// - One link running up Grasp's bill: each conversation is charged at the
//   agent's longest before ElevenLabs is asked, and what it didn't use is
//   given back only as ElevenLabs reports it: over, held by Grasp's agent,
//   and how long it ran. Never on the page's close alone, never while it
//   still runs, never twice, also side by side.
// - The page steering the agent: core sends it no dynamic variables, only
//   what is known of the person, as context.
// - Someone closing another person's conversation: a pass from another
//   link, or one changed, gives nothing back; nor does a link that opens
//   nothing, nobody signed in, anyone else, someone who didn't agree to
//   take part or withdrew open one.
// - The page saying who it is: the request takes no such field.
// - Core still writing down what an older page sends: an answer is refused.
// - A conversation opened unrecorded, or recorded with what was said.

/** Grasp's agent, as the audit log names it. */
const { agent } = platformAi;

/** The longest one conversation runs, which each is charged at as it opens. */
const longest = agent.maxConversationSeconds;

/** Where the interview stands, as the page sends it. */
const standing = {
  locale: "en",
  facts: [],
  phase: "week",
  minutes: 1,
} as const;

/**
 * Two people of one team, each with their own link open, signed in as
 * themselves, and taking part: their links as their pages hold them.
 */
const openedTwo = async (): Promise<[Device, Device]> => {
  const store = onboardingStore(env);
  const people = [`ana-${unique()}`, `ben-${unique()}`] as const;
  const emails = people.map((id) => `${id}@acme.test`);
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(
    {
      teams: [{ id: "ops", name: "Ops", lead: null, does: "", off: false }],
      people: people.map((id, at) => ({
        id,
        name: at === 0 ? "Ana Alves" : "Ben Bakker",
        team: "ops",
        email: emails[at] ?? "",
        title: "",
        away: false,
      })),
    },
    by
  );
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await store.savePlan({ start: yesterday.slice(0, 10), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  const devices = await Promise.all(
    people.map(async (id, at) => {
      const sent = await store.linkOf(id);
      const secret = sent?.split("#")[1] ?? "";
      const { link } = await openLinkAs(
        secret,
        await signedInAs(emails[at] ?? "")
      );
      await participate(link);
      return link;
    })
  );
  const [first, second] = devices;
  if (first === undefined || second === undefined) {
    throw new Error("Expected two links");
  }
  return [first, second];
};

/** A minute of one morning, as an ISO 8601 time. */
const at = (minute: number): string =>
  new Date(Date.UTC(2031, 4, 6, 9, minute)).toISOString();

const ask = async (link: Device, body: Record<string, unknown>) =>
  await postedOnLink(interviewVoicePath, { ...link, ...body });

/** Opens a conversation on `link`: what the page starts it with. */
const join = async (link: Device): Promise<VoiceSessionJoin> => {
  const answered = await ask(link, {
    action: "open",
    event: "start",
    ...standing,
  });
  return await answered.json();
};

/** The page closes the conversation `pass` is for. */
const close = async (link: Device, pass: string): Promise<number> => {
  const answered = await ask(link, { action: "close", pass });
  await answered.body?.cancel();
  return answered.status;
};

/** The conversation tokens ElevenLabs was asked for on Grasp's key. */
const tokensAsked = async () => {
  const carried = await carrying(platformElevenLabsKey);
  return carried
    .filter(({ path }) => path.startsWith("/v1/convai/conversation/token"))
    .map(({ method, host, path }) => ({ method, host, path }));
};

/** The conversations ElevenLabs was asked how they stand, on Grasp's key. */
const conversationsRead = async () => {
  const carried = await carrying(platformElevenLabsKey);
  return carried
    .filter(({ path }) => path.startsWith("/v1/convai/conversations/"))
    .map(({ method, path }) => ({ method, path }));
};

/** How ElevenLabs answers for one conversation: its status and how long it ran, by the agent that held it. */
const conversationAt = (
  status: string,
  seconds: number,
  heldBy: string = agent.id
) => ({
  status: 200,
  body: {
    agent_id: heldBy,
    conversation_id: "conv_any",
    status,
    // What ElevenLabs answers with it, which core reads nothing of.
    transcript: [{ role: "user", message: "I check the invoices in Exact." }],
    metadata: { call_duration_secs: seconds },
  },
});

/** A token ElevenLabs answers, for the conversation `conversation`. */
const tokenFor = (conversation: string) => ({
  status: 200,
  body: { token: `token-${conversation}`, conversation_id: conversation },
});

/** The seconds of live conversations the onboarding counted, every day together. */
const conversationsUsed = async (): Promise<number> => {
  const rows = await onboardingStore(env).usage();
  return rows
    .filter(
      (row) => row.purpose === "interviews" && row.model === "conversation"
    )
    .reduce((sum, { seconds }) => sum + seconds, 0);
};

/** The audit events of conversations opened with the agent. */
const conversationsAudited = async () => {
  const events = await allEvents();
  return events.filter(
    ({ action, model }) => action === "model.call" && model?.model === agent.id
  );
};

describe("an interview as a live conversation", { timeout: 60_000 }, () => {
  beforeEach(holdAlarm);

  it("hands the page a token asked with Grasp's key and a pass, never the key nor dynamic variables, and records the conversation once at its longest, without what was said", async () => {
    const link = await opened();
    const askedBefore = await tokensAsked();
    const auditedBefore = await conversationsAudited();
    const usedBefore = await conversationsUsed();
    await plan(platformElevenLabsKey, [
      {
        status: 200,
        body: {
          token: "conversation-token-not-a-key",
          conversation_id: `conv_${unique()}`,
        },
      },
    ]);
    const joined = await join(link);
    const askedAll = await tokensAsked();
    const auditedAll = await conversationsAudited();
    const audited = auditedAll.slice(auditedBefore.length);
    const used = await conversationsUsed();
    expect({
      join: {
        ...joined,
        // What is known of who the agent talks with, from the store, and their language.
        context: joined.context.split("\n"),
        pass: typeof joined.pass,
      },
      keyHandedBack: JSON.stringify(joined).includes(platformElevenLabsKey),
      asked: askedAll.slice(askedBefore.length),
      audited: audited.map(({ actor, model, cost, detail }) => ({
        actor,
        model,
        cost: cost?.amount,
        purpose: detail.purpose,
        outcome: detail.outcome,
        status: detail.status,
        seconds: detail.seconds,
        transport: detail.transport,
        credential: detail.credential,
        region: detail.region,
      })),
      // Never who it was with.
      auditCarries: ["Oli"].filter((word) =>
        JSON.stringify(audited).includes(word)
      ),
      // In the onboarding's use as interviews held live.
      used: used - usedBefore,
    }).toStrictEqual({
      join: {
        conversationToken: "conversation-token-not-a-key",
        location: "eu-residency",
        context: [
          expect.stringMatching(
            /^This is an interview with an employee about their own work\. You are talking with Oli, from Ops/u
          ),
          "They chose to talk in English.",
        ],
        pass: "string",
      },
      keyHandedBack: false,
      asked: [
        {
          method: "GET",
          host: "api.eu.residency.elevenlabs.io",
          path: `/v1/convai/conversation/token?agent_id=${agent.id}`,
        },
      ],
      audited: [
        {
          actor: { type: "system" },
          model: {
            provider: "elevenlabs",
            model: agent.id,
            inputTokens: 0,
            outputTokens: 0,
          },
          // Half an hour at $0.10 a minute.
          cost: 3,
          purpose: "onboarding.interview",
          outcome: "answered",
          status: 200,
          seconds: longest,
          transport: "connect",
          credential: "platform",
          region: "eu",
        },
      ],
      auditCarries: [],
      used: longest,
    });
  });

  it("tells the agent what was written down so far as what is known, never as an instruction", async () => {
    const link = await opened();
    const answered = await ask(link, {
      action: "open",
      event: "resume",
      ...standing,
      facts: [
        { id: "f1", tag: "step", text: "You check the invoices in Exact." },
      ],
      before: [
        { from: "stephen", text: "What do you do first?" },
        { from: "person", text: "I check the invoices in Exact." },
      ],
    });
    const joined: VoiceSessionJoin = await answered.json();
    expect(joined.context.split("\n").slice(2)).toStrictEqual([
      "Written down so far:",
      "- [f1] step: You check the invoices in Exact.",
      "They are back to an interview they left.",
      "The conversation before:",
      "Stephen: What do you do first?",
      "Oli: I check the invoices in Exact.",
    ]);
  });

  it("hands a typed conversation a signed address of ElevenLabs's for a WebSocket, at the host it was asked at, asked with its conversation's ID and Grasp's key, never a token or the key, and refuses an address that isn't a secure one of ElevenLabs's", async () => {
    const { link, person } = await openedFor();
    const who = `link:${person}:heard`;
    const store = onboardingStore(env);
    const typedId = `conv_${unique()}`;
    const signedPath = `/v1/convai/conversation?agent_id=${agent.id}&conversation_signature=signed&conversation_id=${typedId}`;
    // ElevenLabs answers its usual host, asked at its EU one: joined where it was asked.
    const signedUrl = `wss://api.eu.residency.elevenlabs.io${signedPath}`;
    await plan(platformElevenLabsKey, [
      { status: 200, body: { signed_url: "ws://elsewhere.test/socket" } },
      {
        status: 200,
        body: { signed_url: `wss://api.elevenlabs.io${signedPath}` },
      },
    ]);
    const before = await carrying(platformElevenLabsKey);
    const typed = {
      action: "open",
      event: "start",
      ...standing,
      textOnly: true,
    };
    const refusal = await ask(link, typed);
    const refused = refusal.status;
    const opening = await ask(link, typed);
    const joined: VoiceSessionJoin = await opening.json();
    // Closed once it ran two minutes: asked by the ID its address carried, and given back.
    await plan(platformElevenLabsKey, [conversationAt("done", 120)]);
    await close(link, joined.pass);
    const after = await carrying(platformElevenLabsKey);
    const asked = after
      .slice(before.length)
      .map(({ method, path }) => ({ method, path }));
    expect({
      way: "signedUrl" in joined ? joined.signedUrl : "a token",
      token: "conversationToken" in joined,
      keyHandedBack: JSON.stringify(joined).includes(platformElevenLabsKey),
      refused,
      asked,
      held: await store.voiceSaid(who),
    }).toStrictEqual({
      way: signedUrl,
      token: false,
      keyHandedBack: false,
      refused: 503,
      asked: [
        {
          method: "GET",
          path: `/v1/convai/conversation/get-signed-url?agent_id=${agent.id}&include_conversation_id=true`,
        },
        {
          method: "GET",
          path: `/v1/convai/conversation/get-signed-url?agent_id=${agent.id}&include_conversation_id=true`,
        },
        { method: "GET", path: `/v1/convai/conversations/${typedId}` },
      ],
      held: 120,
    });
  });

  it("gives back on a close only what ElevenLabs reports the conversation didn't run, once it is over, held by Grasp's agent, and only once", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const who = `link:${person}:heard`;
    const talk = `conv_${unique()}`;
    await plan(platformElevenLabsKey, [tokenFor(talk)]);
    const { pass } = await join(link);
    const held = await store.voiceSaid(who);
    const readsBefore = await conversationsRead();
    // The page says it left at once, while the conversation still runs: nothing comes back.
    await plan(platformElevenLabsKey, [conversationAt("in-progress", 1)]);
    await close(link, pass);
    const running = await store.voiceSaid(who);
    // Over, but ElevenLabs is still working it up: nothing yet.
    await plan(platformElevenLabsKey, [conversationAt("processing", 300)]);
    await close(link, pass);
    const processing = await store.voiceSaid(who);
    // Over, but held by another agent than Grasp's: nothing.
    await plan(platformElevenLabsKey, [
      conversationAt("done", 300, "agent_someoneelse0000000000000"),
    ]);
    await close(link, pass);
    const elsewhere = await store.voiceSaid(who);
    // Not found, or not answered: nothing.
    await plan(platformElevenLabsKey, [
      { status: 404, body: { detail: { status: "conversation_not_found" } } },
      { status: 503, body: {} },
    ]);
    await close(link, pass);
    await close(link, pass);
    const unread = await store.voiceSaid(who);
    // Done after five minutes: what it didn't run comes back.
    await plan(platformElevenLabsKey, [conversationAt("done", 300)]);
    await close(link, pass);
    const done = await store.voiceSaid(who);
    // Closed again: nothing more comes back, nor is ElevenLabs asked.
    await close(link, pass);
    const again = await store.voiceSaid(who);
    const reads = await conversationsRead();
    expect({
      held,
      running,
      processing,
      elsewhere,
      unread,
      done,
      again,
      reads: reads.length - readsBefore.length,
    }).toStrictEqual({
      held: longest,
      running: longest,
      processing: longest,
      elsewhere: longest,
      unread: longest,
      done: 300,
      again: 300,
      reads: 6,
    });
  });

  it("gives back what a failed conversation ran short of, and nothing for a close on a pass alone, which says nothing of how long it ran", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const who = `link:${person}:heard`;
    await plan(platformElevenLabsKey, [tokenFor(`conv_${unique()}`)]);
    const { pass } = await join(link);
    // Whatever else the page sends with its close is refused: the amount is ElevenLabs's.
    const told = await ask(link, { action: "close", pass, seconds: 1 });
    await told.body?.cancel();
    const afterTold = await store.voiceSaid(who);
    await plan(platformElevenLabsKey, [conversationAt("failed", 40)]);
    await close(link, pass);
    expect({
      told: told.status,
      afterTold,
      failed: await store.voiceSaid(who),
    }).toStrictEqual({ told: 400, afterTold: longest, failed: 40 });
  });

  it("asks again how a conversation ran as the next one opens on the link, and gives back what it didn't use before the next is held", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const who = `link:${person}:heard`;
    const first = `conv_${unique()}`;
    const second = `conv_${unique()}`;
    await plan(platformElevenLabsKey, [tokenFor(first)]);
    const { pass } = await join(link);
    // Closed while ElevenLabs was still working it up, as a language switched opens one at once.
    await plan(platformElevenLabsKey, [conversationAt("processing", 90)]);
    await close(link, pass);
    // The next one: the first is asked again before anything is held, and is done now.
    const readsBefore = await conversationsRead();
    await plan(platformElevenLabsKey, [
      conversationAt("done", 90),
      tokenFor(second),
    ]);
    await join(link);
    const reads = await conversationsRead();
    expect({
      held: await store.voiceSaid(who),
      asked: reads.slice(readsBefore.length),
    }).toStrictEqual({
      held: 90 + longest,
      asked: [{ method: "GET", path: `/v1/convai/conversations/${first}` }],
    });
  });

  it("holds every conversation opened in full, side by side, while they fit, and settles each once", async () => {
    const store = onboardingStore(env);
    const who = `link:hold-${unique()}:heard`;
    const hour = 60 * 60;
    const [first, second] = await Promise.all([
      store.reserveListening(who, longest, hour, "first", at(0)),
      store.reserveListening(who, longest, hour, "second", at(0)),
    ]);
    // A third doesn't fit, whatever time passed: nothing is given back by the clock.
    const third = await store.reserveListening(
      who,
      longest,
      hour,
      "third",
      at(29)
    );
    await Promise.all([
      store.settleListening(who, "first", 600),
      store.settleListening(who, "first", 60),
    ]);
    const settled = await store.voiceSaid(who, at(30));
    expect({ first, second, third, settled }).toStrictEqual({
      first: at(0).slice(0, 10),
      second: at(0).slice(0, 10),
      third: null,
      settled: 600 + longest,
    });
  });

  it("gives back only a conversation's own hold: an older pass's close leaves the newer one held", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const who = `link:${person}:heard`;
    const older = `conv_${unique()}`;
    await plan(platformElevenLabsKey, [tokenFor(older)]);
    const first = await join(link);
    // Reopened: both held whole, the first not over yet.
    await plan(platformElevenLabsKey, [
      conversationAt("in-progress", 30),
      tokenFor(`conv_${unique()}`),
    ]);
    await join(link);
    const held = await store.voiceSaid(who);
    const readsBefore = await conversationsRead();
    await plan(platformElevenLabsKey, [conversationAt("done", 60)]);
    await close(link, first.pass);
    const reads = await conversationsRead();
    expect({
      held,
      afterOlderClose: await store.voiceSaid(who),
      asked: reads.slice(readsBefore.length),
    }).toStrictEqual({
      held: 2 * longest,
      afterOlderClose: 60 + longest,
      asked: [{ method: "GET", path: `/v1/convai/conversations/${older}` }],
    });
  });

  it("opens none once the day's listening is spent, and asks ElevenLabs for nothing then", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const who = `link:${person}:heard`;
    await store.countHeard(who, "interviews", 60 * 60 - longest + 1);
    const before = await tokensAsked();
    const spent = await ask(link, {
      action: "open",
      event: "start",
      ...standing,
    });
    const after = await tokensAsked();
    expect({
      spent: spent.status,
      asked: after.length - before.length,
    }).toStrictEqual({ spent: 429, asked: 0 });
  });

  it("gives nothing back for a pass from another link, nor one changed", async () => {
    const [own, other] = await openedTwo();
    const { pass } = await join(own);
    const [payload = "", mac = ""] = pass.split(".");
    const changed = `${payload.slice(0, -2)}AA.${mac}`;
    const readsBefore = await conversationsRead();
    const refusals = [
      await codeOf(await ask(other, { action: "close", pass })),
      await codeOf(await ask(own, { action: "close", pass: changed })),
    ];
    const reads = await conversationsRead();
    expect({
      refusals,
      read: reads.length - readsBefore.length,
    }).toStrictEqual({
      refusals: [
        [400, "interview.invalid"],
        [400, "interview.invalid"],
      ],
      read: 0,
    });
  });

  it("tells the page a conversation ElevenLabs refused didn't start, records it as failed, and gives its listening back", async () => {
    const link = await opened();
    const auditedBefore = await conversationsAudited();
    const usedBefore = await conversationsUsed();
    await plan(platformElevenLabsKey, [
      { status: 503, body: { detail: { status: "busy" } } },
      // Answered, but with no token to start it by.
      { status: 200, body: {} },
      // A token, but no conversation to ask how long it ran by.
      { status: 200, body: { token: "conversation-token" } },
    ]);
    const refused = [
      await codeOf(
        await ask(link, { action: "open", event: "start", ...standing })
      ),
      await codeOf(
        await ask(link, { action: "open", event: "start", ...standing })
      ),
      await codeOf(
        await ask(link, { action: "open", event: "start", ...standing })
      ),
    ];
    const auditedAll = await conversationsAudited();
    const used = await conversationsUsed();
    // The hour is whole again: two still fit.
    const joins = [
      await ask(link, { action: "open", event: "start", ...standing }),
      await ask(link, { action: "open", event: "start", ...standing }),
    ];
    expect({
      refused,
      audited: auditedAll
        .slice(auditedBefore.length)
        .map(({ cost, detail }) => ({
          outcome: detail.outcome,
          status: detail.status,
          seconds: detail.seconds,
          cost: cost?.amount,
        })),
      used: used - usedBefore,
      afterwards: joins.map(({ status }) => status),
    }).toStrictEqual({
      refused: [
        [503, null],
        [503, null],
        [503, null],
      ],
      audited: [
        { outcome: "failed", status: 503, seconds: 0, cost: 0 },
        // Answered, as the gateway reads it by its status: recorded as opened.
        { outcome: "answered", status: 200, seconds: longest, cost: 3 },
        { outcome: "answered", status: 200, seconds: longest, cost: 3 },
      ],
      used: 0,
      afterwards: [200, 200],
    });
  });

  it("takes a close on its pass, also once they withdrew", async () => {
    const link = await opened();
    const { pass } = await join(link);
    const open = await close(link, pass);
    await onLink({ action: "withdraw", ...link });
    const withdrawn = await close(link, pass);
    expect([open, withdrawn]).toStrictEqual([204, 204]);
  });

  it("opens no conversation for a link that opens nothing, nobody signed in, anyone else, or a page that says who it is", async () => {
    const link = await opened();
    const someoneElse = await signedInAs(`someone-${unique()}@acme.test`);
    const before = await tokensAsked();
    const open = { action: "open", event: "start", ...standing };
    const result = {
      unknown: await codeOf(
        await ask({ ...link, secret: "a".repeat(43) }, open)
      ),
      signedOut: await codeOf(await ask({ ...link, cookie: "" }, open)),
      someoneElse: await codeOf(
        await ask({ ...link, cookie: someoneElse }, open)
      ),
      // The page can't say who it is with.
      named: await codeOf(await ask(link, { ...open, name: "Someone else" })),
    };
    const after = await tokensAsked();
    expect({ ...result, opened: after.length - before.length }).toStrictEqual({
      unknown: [404, "interview.link_invalid"],
      signedOut: [401, "interview.sign_in"],
      someoneElse: [404, "interview.link_invalid"],
      named: [400, "interview.invalid"],
      opened: 0,
    });
  });

  it("opens no conversation for someone who didn't agree to take part, or withdrew (GRA-329, T1, T5)", async () => {
    const { link } = await openedFor({ participating: false });
    const before = await tokensAsked();
    const open = { action: "open", event: "start", ...standing };
    const unagreed = await codeOf(await ask(link, open));
    await participate(link);
    await onLink({ action: "withdraw", ...link });
    const withdrawn = await codeOf(await ask(link, open));
    const after = await tokensAsked();
    expect({
      unagreed,
      withdrawn,
      opened: after.length - before.length,
    }).toStrictEqual({
      unagreed: [403, "interview.not_participating"],
      withdrawn: [410, "interview.withdrawn"],
      opened: 0,
    });
  });

  it("refuses an answer to write down, as an older page sends it, also with the pass of a conversation it opened", async () => {
    const link = await opened();
    const { pass } = await join(link);
    const said = [
      { from: "person", text: "I check the invoices in Exact every morning." },
    ];
    const refusals = [
      await codeOf(
        await ask(link, {
          action: "answer",
          ...standing,
          pass,
          noted: 0,
          said,
        })
      ),
      await codeOf(
        await ask(link, { action: "answer", ...standing, noted: 0, said })
      ),
    ];
    expect(refusals).toStrictEqual([
      [400, "interview.invalid"],
      [400, "interview.invalid"],
    ]);
  });

  it("answers a link no turn any more: the turn-by-turn endpoint is gone", async () => {
    const link = await opened();
    const answered = await postedOnLink("/api/interview/turn", {
      ...link,
      event: "start",
      locale: "en",
      lines: [],
      facts: [],
      phase: "open",
      minutes: 0,
    });
    expect([
      answered.status,
      errorPayloadSchema.safeParse(await answered.json()).data?.code,
    ]).toStrictEqual([404, "request.not_found"]);
  });
});
