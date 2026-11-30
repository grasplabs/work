import {
  agentConversationId,
  platformRouteOf,
} from "@grasp-os/shared/ai-providers";
import {
  fromBase64Url,
  sha256Hex,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { requestErrors } from "@grasp-os/shared/errors";
import {
  interviewVoiceMaxBytes,
  interviewVoiceRequestSchema,
} from "@grasp-os/shared/interview-voice";
import type {
  InterviewVoiceRequest,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";
import { NAMED } from "@grasp-os/shared/interviewers/stephen";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { companyNameOf } from "@grasp-os/shared/organization";
import { z } from "zod";

import { derivedHmacKey } from "../derived-keys.ts";
import { errorResponse } from "../errors.ts";
import { models } from "../models.ts";
import { readOrganization } from "../organization.ts";
import { platformAi } from "../platform-ai.ts";
import { usualHostsOf } from "../platform-hosts.ts";
import { boundedText, jsonOf } from "../request-body.ts";
import { interviewCaller } from "./interview-caller.ts";
import { linkHeaders, linkRefusal, noCallerRefusal } from "./links.ts";
import { onboardingStore } from "./store.ts";
import type { TurnContext } from "./store.ts";
import { heardBudgets } from "./transcription.ts";

// An interview held as one live conversation with Grasp's ElevenLabs
// agent (`platformAi.agent`), as the page asks for it at
// /api/interview/voice (@grasp-os/shared/interview-voice). ElevenLabs
// listens, Stephen answers and speaks there, and the person can talk over
// him, or types to him in a conversation without sound. The agent writes
// down what was said itself, as it talks, through a tool the page holds
// (the page's interview/live.ts, `note`): core calls no model for it.
//
// - Open: who they are comes from the store, on their own link
//   (`turnContext`). Core asks ElevenLabs for a conversation token
//   through the model gateway, with Grasp's key, which connect holds, and
//   answers the page the token, who the agent talks with, which the page
//   tells it as context, and a pass that ties the conversation to the link
//   and the account it was opened for. The page starts the conversation
//   with ElevenLabs's own SDK.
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
//   again as the next one opens on the link. A conversation ElevenLabs
//   named no ID for is never given back.
// - Let the page steer the agent. The agent takes no overrides, and one
//   dynamic variable alone: `{{opening}}`, his first line in the language
//   on screen, placed in its first message only and never in its prompt.
//   Whatever the browser puts there is a line he says once, never an
//   instruction, and what it can cost is bound by the conversation's
//   length, which the agent caps. Its prompt, voice and flow are its
//   dashboard's alone. What core knows of the person goes as a contextual update
//   (`agentContextOf`), worded as what is known of them, never as an
//   instruction.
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

// ---- The pass ----------------------------------------------------------

const passClaimsSchema = z.strictObject({
  /** The link's secret mark: the conversation belongs to that link. */
  link: z.string().min(1),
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
 * The conversation `pass` is for, when core made it for this link and
 * account and it still holds; null otherwise.
 */
const heldByPass = async (
  env: Env,
  pass: string,
  link: string,
  account: string
): Promise<string | null> => {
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
      claims.data.link === link &&
      claims.data.account === account &&
      Date.now() < claims.data.until
      ? claims.data.hold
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

// ---- The route ----------------------------------------------------------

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

/** Why a request went wrong, as the page is told it. */
const failed = (message: string, status: number): Response =>
  Response.json({ error: message, status }, { status, headers: linkHeaders });

interface Asked {
  env: Env;
  context: TurnContext;
  secretMark: string;
  account: string;
  requestId: string;
}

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
  asked: Extract<InterviewVoiceRequest, { action: "open" }>,
  before: readonly { from: "person" | "stephen"; text: string }[]
): string => {
  const team = context.team.trim();
  const work = context.work.trim();
  return [
    context.kind === "lead"
      ? `This is an interview with a team lead about the work of their whole team. You are talking with ${context.name}, who leads ${team === "" ? "a team" : team}${company === "" ? "" : ` at ${company}`}.`
      : `This is an interview with an employee about their own work. You are talking with ${context.name}${team === "" ? "" : `, from ${team}`}${company === "" ? "" : ` at ${company}`}.`,
    `They chose to talk in ${NAMED[asked.locale]}.`,
    // Known as a question, never as a fact: the work is theirs by the team's map, which also
    // spreads people over work the lead never tied to them ("I understand you handle the container
    // tracker", said to road planners in a simulated run, 2026-11-29).
    ...(context.kind === "own" && work !== ""
      ? [
          `Their team's map has them on ${work}; nobody checked that with them yet.`,
        ]
      : []),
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
                `${line.from === "stephen" ? "Stephen" : context.name}: ${line.text}`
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
 * there, only when Grasp's agent held it, and only what it didn't run. A
 * conversation still going, or one that can't be read, keeps all it
 * held: it is asked again as the next one opens on the link.
 */
const settle = async (
  env: Env,
  who: string,
  held: readonly { hold: string; conversation: string }[]
): Promise<void> => {
  const { agent } = platformAi;
  await Promise.all(
    held.map(async ({ hold, conversation }) => {
      const read = await models(env).agentConversation(
        `${agent.provider}/${agent.id}`,
        conversation
      );
      if (
        read !== undefined &&
        overStatuses.has(read.status) &&
        read.agent === agent.id
      ) {
        await onboardingStore(env).settleListening(who, hold, read.seconds);
      }
    })
  );
};

/**
 * Opens a conversation with Grasp's ElevenLabs agent, and answers the
 * page what it starts it with: a token for it, asked with Grasp's key
 * through the gateway, and what the agent is told as it begins
 * (`agentContextOf`).
 */
const open = async (
  { env, context, secretMark, account, requestId }: Asked,
  asked: Extract<InterviewVoiceRequest, { action: "open" }>
): Promise<Response> => {
  // A conversation listens as live transcription does, and from the same
  // budget a day: each one opened is charged at the longest it can run,
  // so a link can't open them without end.
  const listening = await onboardingStore(env).transcriptionOnLink(
    secretMark,
    account
  );
  if (!listening.ok) {
    return linkRefusal(listening.code, requestId);
  }
  const { who } = listening.value;
  const { agent } = platformAi;
  const seconds = agent.maxConversationSeconds;
  // The ones before that are over now give back what they didn't use first.
  await settle(env, who, await onboardingStore(env).heldConversations(who));
  // What the agent is told is ready before anything is held: nothing
  // fails between holding the listening and asking ElevenLabs.
  const company = await companyOf(env);
  // Held before ElevenLabs is asked, in one write with the check, so
  // conversations opened side by side can't each find the budget unspent;
  // given back when none opens. Its own name, in its pass.
  const hold = crypto.randomUUID();
  const held = await onboardingStore(env).reserveListening(
    who,
    seconds,
    heardBudgets.link,
    hold
  );
  if (held === null) {
    log.warn("interview.voice_budget_spent", { requestId });
    return failed(
      "That is as long as the interview can run today. Come back tomorrow to go on.",
      429
    );
  }
  const notOpened = async (
    why: { code: string } | { status: number }
  ): Promise<Response> => {
    log.warn("interview.voice_not_opened", { requestId, ...why });
    await onboardingStore(env).releaseListening(who, hold);
    return failed("The interview could not start. Try again.", 503);
  };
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
  } else {
    await onboardingStore(env).conversationOpened(who, hold, conversation);
  }
  // In the onboarding's use, as a line said is.
  await onboardingStore(env).meter({
    purpose: "interviews",
    // Its own kind, never Stephen's voice alone: the agent listens,
    // answers and speaks.
    model: "conversation",
    seconds,
  });
  const join: VoiceSessionJoin = {
    ...joinWith,
    location: route?.region === "eu" ? "eu-residency" : "us",
    context: agentContextOf(
      context,
      company,
      asked,
      asked.event === "start" ? [] : asked.before
    ),
    pass: await passOf(env, {
      link: secretMark,
      account,
      hold,
      until: Date.now() + passMs,
    }),
  };
  return Response.json(join, { headers: linkHeaders });
};

/** Someone's live conversation, as the page asks for it: open, or close. */
export const interviewVoiceResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      405,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  // Who asks, before anything they sent is read (interview-caller.ts).
  const caller = await interviewCaller(env, request.headers);
  if (typeof caller === "string") {
    return noCallerRefusal(caller, requestId);
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  const raw =
    length > interviewVoiceMaxBytes
      ? undefined
      : await boundedText(request.body, interviewVoiceMaxBytes);
  const parsed = interviewVoiceRequestSchema.safeParse(
    raw === undefined ? undefined : jsonOf(raw)
  );
  if (!parsed.success) {
    return linkRefusal("interview.invalid", requestId);
  }
  const asked = parsed.data;
  const secretMark = await sha256Hex(asked.secret);
  // A close is taken on its pass alone, signed for this link and this
  // account: also once they withdrew or the interviews were paused. The
  // page ended the conversation at ElevenLabs itself; what it didn't use
  // is given back only as ElevenLabs reports it (`settle`).
  if (asked.action === "close") {
    const closing = await heldByPass(
      env,
      asked.pass,
      secretMark,
      caller.account
    );
    if (closing === null) {
      log.warn("interview.voice_pass_refused", { requestId });
      return linkRefusal("interview.invalid", requestId);
    }
    const who = await onboardingStore(env).listenerOnLink(secretMark);
    if (who !== null) {
      await settle(
        env,
        who,
        await onboardingStore(env).heldConversations(who, closing)
      );
    }
    return new Response(null, { status: 204, headers: linkHeaders });
  }
  const found = await onboardingStore(env).turnContext(
    secretMark,
    caller.account
  );
  if (!found.ok) {
    if (found.code === "interview.link_invalid") {
      log.warn("interview.link_invalid", { requestId });
    }
    return linkRefusal(found.code, requestId);
  }
  return await open(
    {
      env,
      context: found.value,
      secretMark,
      account: caller.account,
      requestId,
    },
    asked
  );
};
