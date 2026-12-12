import {
  agentConversationId,
  platformRouteOf,
} from "@grasp-os/shared/ai-providers";
import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewErrorCode } from "@grasp-os/shared/interview-links";
import type {
  VoiceSessionJoin,
  voiceOpenSchema,
} from "@grasp-os/shared/interview-voice";
import { NAMED } from "@grasp-os/shared/interviewers/stephen";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { companyNameOf } from "@grasp-os/shared/organization";
import { z } from "zod";

import { derivedHmacKey } from "../derived-keys.ts";
import { models } from "../models.ts";
import { readOrganization } from "../organization.ts";
import { platformAi } from "../platform-ai.ts";
import { usualHostsOf } from "../platform-hosts.ts";
import { onboardingStore } from "./store-stub.ts";
import type { LinkCaller, ListeningRefusal, TurnContext } from "./store.ts";
import { maxSessionSeconds } from "./transcription.ts";

// An interview held as one live conversation with Grasp's ElevenLabs
// agent (`platformAi.agent`), as the page asks for it over core's
// connection (interview-rpc.ts, @grasp-os/shared/interview-voice). ElevenLabs
// listens, Stephen answers and speaks there, and the person can talk over
// him, or types to him in a conversation without sound. The agent writes
// down what was said itself, as it talks, through a tool the page holds
// (the page's interview/live.ts, `note`): core calls no model for it.
//
// - Open: who they are comes from the store, from their own interview
//   (`turnContext`). Core asks ElevenLabs for a conversation token
//   through the model gateway, with Grasp's key, which connect holds, and
//   answers the page the token, who the agent talks with, which the page
//   tells it as context, and a pass that ties the conversation to the
//   interview and the account it was opened for. The page starts the
//   conversation with ElevenLabs's own SDK.
// - Close: the page left the conversation, which it ends at ElevenLabs
//   itself.
//
// What it must not do, and what stops it:
//
// - Run up Grasp's ElevenLabs bill on one link. Each conversation opened
//   is charged against the link's listening for the day at the longest
//   the agent holds one (`platformAi.agent.maxConversationSeconds`, set
//   on the agent to the same), before ElevenLabs is asked. What it didn't
//   use is given back only from what ElevenLabs reports for it, by the ID
//   core kept as it opened: over, held by Grasp's agent, and how long it
//   ran (`settle`), once. Nothing the page sends decides the amount, and
//   its close alone gives nothing back: it is only when core asks, and
//   again as the next one opens on the link. Each is charged at least a
//   minute, however short it ran. A conversation ElevenLabs named no ID
//   for is never given back; one it knows nothing of (a join that failed)
//   is given back whole once it is too old to start.
// - Hold more than its share of the agent. A link has one conversation
//   at a time (another window's is refused while it still runs at
//   ElevenLabs), and a deployment `deploymentConversations` at once, of
//   the agent's conversations every deployment shares: both checked in
//   the write that holds it (store `reserveListening`).
// - Let the page steer the agent. The agent takes no overrides, and one
//   dynamic variable alone: `{{opening}}`, his first line in the language
//   on screen, placed in its first message only and never in its prompt.
//   Whatever the browser puts there is a line he says once, never an
//   instruction, and what it can cost is bound by the conversation's
//   length, which the agent caps. Its prompt, voice and flow are its
//   dashboard's alone. What core knows of the person goes as a contextual update
//   (`agentContextOf`), worded as what is known of them, never as an
//   instruction; what others set (names, job titles, teams, the company,
//   the work the team's map has them on, what the team told of it) goes
//   in quotes, on one line and cut short.
// - Tell the person what they may not read. What the agent is told goes
//   through their page, where they can read every word, and a page they
//   changed can tell it anything else: it is a hint about their own
//   interview, never something core relies on. So it holds only what is
//   theirs to read: who they are and their team as the admin set them, a
//   lead's own team, and what the team told of their work once two
//   others did (told-work.ts), which every member reads in the Brain.
//   What the kickoff brought, what staff said to leave alone and the
//   documents (the store's `known`) never go this way.
//
// Its audio goes between the browser and ElevenLabs, never through
// connect: a Worker can't relay a live call. That exception to "every
// external call goes through connect" is the owner's decision, made for
// this.

/** The company's name, as the agent is told it: none where it has none. */
const companyOf = async (env: Env): Promise<string> => {
  const { name, signInDomains } = await readOrganization(env);
  return companyNameOf(name, signInDomains) ?? "";
};

/** What the gateway is told the conversation is for. */
const purpose = "onboarding.interview";

/** How long a pass holds: longer than any interview may run (`minutes`, at most 240). */
const passMs = 5 * 60 * 60_000;

/** What the pass is signed for, kept apart from every other key derived from the same secret. */
const passPurpose = "grasp-os onboarding voice session";

/** How a conversation stands at ElevenLabs once it is over: only then is what it ran known. */
const overStatuses = new Set(["done", "failed"]);

/**
 * How a conversation stands at ElevenLabs once it hung up, before it is
 * over: it holds none of the deployment's conversations any more, though
 * what it ran is known only once it is over. Any status but these and
 * `overStatuses` (running, or one ElevenLabs adds) keeps it live.
 */
const hungUpStatuses = new Set(["processing"]);

/**
 * The least a conversation is charged once it is settled, however short
 * it ran: opening and hanging up again and again still spends the link's
 * day.
 */
const chargedAtLeast = 60;

/**
 * Seconds of conversations a link may hold a day, against its listening
 * (shared with live transcription): two whole conversations held at once,
 * as one that just ended is held whole until ElevenLabs reports how long
 * it ran, and live transcription's hold as its socket opens. What is
 * really spent is what ElevenLabs reports as each settles. The amount
 * waits on Nick (review of #2669, 6.8).
 */
const conversationsRoom =
  2 * platformAi.agent.maxConversationSeconds + maxSessionSeconds;

/** The most of a name or label the agent is told, as it is told it (`quoted`). */
const quotedMax = 80;

/** The most of a line of what the team told, or of what they said is their own work. */
const toldMax = 160;

/** The most of a lead's team the agent is told by name: enough to ask who takes care of what. */
const membersMost = 12;

// ---- The pass ----------------------------------------------------------

const passClaimsSchema = z.strictObject({
  /** Whose interview: the conversation belongs to it. */
  person: z.string().min(1),
  /** The account it was opened for. */
  account: z.string().min(1),
  /** The conversation's own hold on the day's listening (store `reserveListening`). */
  hold: z.string().min(1),
  /** When it stops holding, in ms since the epoch. */
  until: z.int().positive(),
});
type PassClaims = z.input<typeof passClaimsSchema>;

const passKey = async (env: Env, usage: "sign" | "verify") =>
  await derivedHmacKey(env, passPurpose, [usage]);

/** The pass for `claims`: what it says, and core's mark on it. */
const passOf = async (env: Env, claims: PassClaims): Promise<string> => {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign(
    "HMAC",
    await passKey(env, "sign"),
    new TextEncoder().encode(payload)
  );
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
};

/**
 * The interview and the conversation `pass` is for, when core made it for
 * `account` and it still holds; null otherwise.
 */
const heldByPass = async (
  env: Env,
  pass: string,
  account: string
): Promise<{ person: string; hold: string } | null> => {
  const [payload, mac, ...rest] = pass.split(".");
  if (payload === undefined || mac === undefined || rest.length > 0) {
    return null;
  }
  try {
    const signed = await crypto.subtle.verify(
      "HMAC",
      await passKey(env, "verify"),
      fromBase64Url(mac),
      new TextEncoder().encode(payload)
    );
    if (!signed) {
      return null;
    }
    const claims = passClaimsSchema.safeParse(
      JSON.parse(new TextDecoder().decode(fromBase64Url(payload)))
    );
    return claims.success &&
      claims.data.account === account &&
      Date.now() < claims.data.until
      ? { person: claims.data.person, hold: claims.data.hold }
      : null;
  } catch {
    return null;
  }
};

// ---- ElevenLabs's answers ------------------------------------------------

const conversationIdSchema = z.string().regex(agentConversationId);

/** What ElevenLabs answers for a conversation token: the token, and the conversation's ID. */
const agentTokenSchema = z.object({
  token: z.string().min(1).max(8192),
  conversation_id: conversationIdSchema,
});
/**
 * What ElevenLabs answers for a typed conversation's signed address: a
 * WebSocket of its own, asked with its conversation's ID
 * (`include_conversation_id`), which the address carries.
 */
const agentSignedUrlSchema = z.object({
  signed_url: z
    .url({ protocol: /^wss$/u, hostname: /(?:^|\.)elevenlabs\.io$/u })
    .max(4096),
  conversation_id: conversationIdSchema.optional(),
});

/**
 * A typed conversation's ID: as ElevenLabs answers it beside its signed
 * address, or as the address carries it. Null when it names none: that
 * conversation is charged in full, and never given back.
 */
const signedConversationOf = (
  answered: z.output<typeof agentSignedUrlSchema>
): string | null => {
  const named = conversationIdSchema.safeParse(
    answered.conversation_id ??
      new URL(answered.signed_url).searchParams.get("conversation_id")
  );
  return named.success ? named.data : null;
};

// ---- Open and close ----------------------------------------------------

/** A 2xx answer's JSON; undefined for any other answer, or one that isn't JSON. Read once, whole. */
const jsonOrNothing = async (answered: Response): Promise<unknown> => {
  if (!answered.ok) {
    await answered.body?.cancel();
    return undefined;
  }
  try {
    const json: unknown = await answered.json();
    return json;
  } catch {
    return undefined;
  }
};

/** Why no conversation was held, as the page is told it. */
const notHeld = {
  elsewhere: "interview.voice_elsewhere",
  busy: "interview.voice_busy",
  closing: "interview.voice_closing",
  spent: "interview.voice_spent",
} as const satisfies Record<ListeningRefusal, InterviewErrorCode>;

/**
 * A name or label someone else set (the person's name, their team, the
 * company, the work their team's map has them on), as the agent is told
 * it: data in quotes, on one line and cut short, never words that read as
 * its own.
 */
const quoted = (text: string, most = quotedMax): string =>
  `"${text
    .replaceAll(/[\p{Cc}\p{Zl}\p{Zp}"\u201C\u201D\u201E\u00AB\u00BB]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, most)
    .trim()}"`;

/**
 * What Grasp's ElevenLabs agent is told as a conversation begins, as a
 * contextual update: what is known of who it talks with, the language
 * they chose, what was written down so far and, on a resume, what was
 * said before. Its prompt, its first line and its flow are the agent's
 * own, as its dashboard sets them: this is what is known of them, never
 * an instruction to it.
 */
const agentContextOf = (
  context: TurnContext,
  company: string,
  asked: z.output<typeof voiceOpenSchema>,
  before: readonly { from: "person" | "stephen"; text: string }[]
): string => {
  const team = context.team.trim();
  const title = context.title.trim();
  const work = context.work.trim();
  const instead = context.instead.trim();
  // An erased member counts, with no name to give (`eraseEntries`).
  const named = context.members.filter(({ name }) => name.trim() !== "");
  return [
    context.kind === "lead"
      ? "This is an interview with a team lead about the work of their whole team."
      : "This is an interview with an employee about their own work.",
    `Their name: ${quoted(context.name)}`,
    // As the admin typed it, which can be old or only roughly right.
    ...(title === ""
      ? []
      : [
          `Their job title as the admin entered it, not checked with them: ${quoted(title)}`,
        ]),
    ...(team === ""
      ? []
      : [
          context.kind === "lead"
            ? `The team they lead: ${quoted(team)}`
            : `Their team: ${quoted(team)}`,
        ]),
    ...(context.kind === "lead"
      ? [
          `People in the team besides them: ${context.members.length}.`,
          ...(named.length === 0
            ? []
            : [
                `By name and job as the admin entered them: ${named
                  .slice(0, membersMost)
                  .map(({ name, title: job }) =>
                    job.trim() === ""
                      ? quoted(name)
                      : `${quoted(name)} (${quoted(job)})`
                  )
                  .join("; ")}`,
              ]),
        ]
      : []),
    ...(company === "" ? [] : [`Their company: ${quoted(company)}`]),
    `They chose to talk in ${NAMED[asked.locale]}.`,
    // Written down in the language spoken, whatever the agent's prompt is in: two interviews had
    // their facts in another language than the one they talked in (2026-12-09 to 12-10).
    `Facts are written down in ${NAMED[asked.locale]}: each fact's text in ${NAMED[asked.locale]}, its quote in their own words as they said them.`,
    // Known as a question, never as a fact: the work is theirs by the team's map, which also
    // spreads people over work the lead never tied to them ("I understand you handle the container
    // tracker", said to road planners in a simulated run, 2026-11-29).
    ...(context.kind === "own" && work !== ""
      ? [
          `The work their team's map has them on, which nobody checked with them yet: ${quoted(work)}`,
        ]
      : []),
    ...(instead === ""
      ? []
      : [
          `They said earlier the work on the map is not theirs. Their own work, as they said it: ${quoted(instead, toldMax)}`,
        ]),
    // Only once two others told how it goes (told-work.ts): what the team says, never one person's,
    // so he asks to check it and skips nothing on its word. What nobody told yet goes with it under
    // the same rule: on one colleague's interview alone, it would say what that one left out.
    ...(context.told.length === 0
      ? []
      : [
          "How colleagues in the team described this work, never who said what, not checked with them yet:",
          ...context.told.map((line) => `- ${quoted(line, toldMax)}`),
          ...(context.open.length === 0
            ? []
            : [`Nobody in the team told yet: ${context.open.join("; ")}.`]),
        ]),
    ...(asked.facts.length === 0
      ? []
      : [
          "Written down so far:",
          ...asked.facts.map(
            ({ id, tag, text }) => `- [${id}] ${tag}: ${text}`
          ),
        ]),
    ...(before.length === 0
      ? []
      : [
          asked.event === "add"
            ? "They agreed to the summary before and came back to add or correct something."
            : "They are back to an interview they left.",
          "The conversation before:",
          ...before
            .slice(-40)
            .map(
              (line) =>
                `${line.from === "stephen" ? "Stephen" : "Them"}: ${line.text}`
            ),
        ]),
  ].join("\n");
};

/**
 * A typed conversation's signed address, at the host it was asked at: ElevenLabs answers its usual
 * host even when asked at its EU residency one, and the conversation is held where it is joined,
 * so one asked in the EU is joined there too.
 */
const signedUrlAt = (
  signedUrl: string,
  route: ReturnType<typeof platformRouteOf>
): string => {
  if (route === undefined) {
    return signedUrl;
  }
  const url = new URL(signedUrl);
  url.host = route.host;
  return url.href;
};

/**
 * Gives back what each of `held`, conversations of `who`'s, didn't use
 * of what it was charged, as ElevenLabs reports it: only once it is over
 * there, only when Grasp's agent held it, and only what it didn't run,
 * charging at least `chargedAtLeast`. One ElevenLabs knows nothing of
 * gives back all it held once it is old enough never to start
 * (`releaseUnjoined`), and counts as live until then. A conversation still going, or one that can't be
 * read, keeps all it held: it is asked again as the next one opens on the
 * link. Answers the holds ElevenLabs reports over (`over`), and those it
 * knows nothing of yet whose token may still join them (`unjoined`): those
 * still count against the deployment's share of the agent, but don't keep
 * the link from its next conversation, as a spoken join that failed goes
 * on typed at once. The link's room a day (two whole conversations) bounds
 * how many it can hold so.
 */
const settle = async (
  env: Env,
  who: string,
  held: readonly { hold: string; conversation: string }[]
): Promise<{ over: string[]; unjoined: string[] }> => {
  const { agent } = platformAi;
  const settled = await Promise.all(
    held.map(async ({ hold, conversation }) => {
      const read = await models(env).agentConversation(
        `${agent.provider}/${agent.id}`,
        conversation
      );
      if (read === undefined) {
        return { over: [], unjoined: [] };
      }
      if (read === "missing") {
        // Never started: over only once it is too old to start, as its
        // token may still join it until then.
        const released = await onboardingStore(env).releaseUnjoined(who, hold);
        return released
          ? { over: [hold], unjoined: [] }
          : { over: [], unjoined: [hold] };
      }
      if (!overStatuses.has(read.status) && !hungUpStatuses.has(read.status)) {
        return { over: [], unjoined: [] };
      }
      // Hung up and `processing`, or over for another agent: over for the
      // deployment's slots now, settled for the day once it is done.
      await (overStatuses.has(read.status) && read.agent === agent.id
        ? onboardingStore(env).settleListening(
            who,
            hold,
            Math.max(read.seconds, chargedAtLeast)
          )
        : onboardingStore(env).conversationEnded(who, hold));
      return { over: [hold], unjoined: [] };
    })
  );
  return {
    over: settled.flatMap(({ over }) => over),
    unjoined: settled.flatMap(({ unjoined }) => unjoined),
  };
};

/**
 * Opens a conversation with Grasp's ElevenLabs agent for `caller`'s own
 * interview, and answers the page what it starts it with: a token for it,
 * asked with Grasp's key through the gateway, and what the agent is told
 * as it begins (`agentContextOf`). Refused with an `interviewErrors` code.
 */
export const openVoice = async (
  env: Env,
  caller: LinkCaller,
  asked: z.output<typeof voiceOpenSchema>
): Promise<VoiceSessionJoin> => {
  const store = onboardingStore(env);
  // Who they are, and that their interview may be saved now.
  const found = await store.turnContext(caller.account);
  if (!found.ok) {
    throw interviewErrors.create(found.code);
  }
  const context = found.value;
  // A conversation listens as live transcription does, and from the same
  // budget a day: each one opened is charged at the longest it can run,
  // so an interview can't open them without end.
  const listening = await store.transcriptionOnLink(caller.account);
  if (!listening.ok) {
    throw interviewErrors.create(listening.code);
  }
  const { who, person } = listening.value;
  const { agent } = platformAi;
  const seconds = agent.maxConversationSeconds;
  // The ones before that are over now give back what they didn't use
  // first; those no longer live don't hold the interview.
  const { over, unjoined } = await settle(
    env,
    who,
    await store.heldConversations(who)
  );
  // What the agent is told is ready before anything is held: nothing
  // fails between holding the listening and asking ElevenLabs.
  const company = await companyOf(env);
  // Held before ElevenLabs is asked, in one write with the check, so
  // conversations opened side by side can't each find the budget unspent;
  // given back when none opens. Its own name, in its pass.
  const hold = crypto.randomUUID();
  const held = await store.reserveListening(who, {
    hold,
    seconds,
    budget: conversationsRoom,
    over,
    unjoined,
  });
  if ("refused" in held) {
    log.warn("interview.voice_not_held", { why: held.refused });
    throw interviewErrors.create(notHeld[held.refused]);
  }
  const notOpened = async (
    why: { code: string } | { status: number }
  ): Promise<never> => {
    log.warn("interview.voice_not_opened", why);
    await store.releaseListening(who, hold);
    throw interviewErrors.create("interview.voice_not_started");
  };
  const requestId = crypto.randomUUID();
  let answered: Response;
  try {
    answered = await models(env).converse(
      {
        model: `${agent.provider}/${agent.id}`,
        purpose,
        trigger: { type: "system" },
        work: { onboarding: true },
        requestId,
        seconds,
        textOnly: asked.textOnly,
      },
      AbortSignal.timeout(10_000)
    );
  } catch (error) {
    return await notOpened({ code: modelErrors.codeOf(error) ?? "unknown" });
  }
  // ElevenLabs's answer is read for its token, or a typed conversation's
  // signed address, and the conversation's ID alone: a refusal's status is
  // all the log keeps of it.
  const body = await jsonOrNothing(answered);
  const route = platformRouteOf(agent.provider, usualHostsOf(env));
  let joinWith: { signedUrl: string } | { conversationToken: string };
  let conversation: string | null;
  if (asked.textOnly) {
    const signed = agentSignedUrlSchema.safeParse(body);
    if (!signed.success) {
      return await notOpened({ status: answered.status });
    }
    joinWith = { signedUrl: signedUrlAt(signed.data.signed_url, route) };
    conversation = signedConversationOf(signed.data);
  } else {
    const token = agentTokenSchema.safeParse(body);
    if (!token.success) {
      return await notOpened({ status: answered.status });
    }
    joinWith = { conversationToken: token.data.token };
    conversation = token.data.conversation_id;
  }
  if (conversation === null) {
    log.warn("interview.voice_unnamed", { requestId });
  }
  // In the onboarding's use, at what it holds until it is settled.
  await store.conversationOpened(who, hold, conversation);
  return {
    ...joinWith,
    location: route?.region === "eu" ? "eu-residency" : "us",
    context: agentContextOf(
      context,
      company,
      asked,
      asked.event === "start" ? [] : asked.before
    ),
    pass: await passOf(env, {
      person,
      account: caller.account,
      hold,
      until: Date.now() + passMs,
    }),
  };
};

/**
 * The page left the conversation `pass` is for, which it ended at
 * ElevenLabs itself: taken on its pass alone, signed for this account,
 * also once they withdrew or the interviews were paused. What it didn't
 * use is given back only as ElevenLabs reports it (`settle`).
 */
export const closeVoice = async (
  env: Env,
  caller: LinkCaller,
  pass: string
): Promise<void> => {
  const closing = await heldByPass(env, pass, caller.account);
  if (closing === null) {
    log.warn("interview.voice_pass_refused", {});
    throw interviewErrors.create("interview.invalid");
  }
  // Counted as a call on the interview: a page can't have core ask
  // ElevenLabs without end.
  const store = onboardingStore(env);
  const listener = await store.listenerOf(closing.person);
  if (listener === "limited") {
    throw interviewErrors.create("interview.limited");
  }
  if (listener !== null) {
    await settle(
      env,
      listener.who,
      await store.heldConversations(listener.who, closing.hold)
    );
  }
};
