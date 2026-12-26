import {
  agentConfigPath,
  agentConversationPath,
  agentSignedUrlQuery,
  agentTokenQuery,
  aiProviders,
} from "@grasp-os/shared/ai-providers";
import type { PlatformRoute } from "@grasp-os/shared/ai-providers";
import {
  auditIdentifierMaxLength,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { deadline } from "@grasp-os/shared/deadline";
import type { Deadline, Stopped } from "@grasp-os/shared/deadline";
import { fromBase64 } from "@grasp-os/shared/encoding";
import { alignedWordsOf } from "@grasp-os/shared/interview-speech";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { PlatformAiFeature } from "@grasp-os/shared/platform-ai";
import { maxDirectionChars, maxSpeechChars } from "@grasp-os/shared/voice";
import type { Speech } from "@grasp-os/shared/voice";
import { z } from "zod";

import { judgeCall } from "./model-rules.ts";
import { connectRequest, connectSocket } from "./model-transport-connect.ts";
import type { ConnectTarget } from "./model-transport-connect.ts";
import { keepingProvenance, recordResponse } from "./model-usage.ts";
import {
  chatOf,
  modelNameSchema,
  parseCall,
  pause,
  platformOf,
  platformTargetOf,
  providerLogIdOf,
  rateLimitedSeconds,
  refusalOf,
  refuse,
  routesOrFailed,
  sessionShape,
  timeoutMsSchema,
  workflowRunOf,
} from "./models.ts";
import type { Outcome, Session, Way } from "./models.ts";
import {
  charactersOf,
  conversationCostOf,
  hearingCostOf,
  parseAgentRef,
  parseHearingRef,
  parseVoiceRef,
  speechCostOf,
} from "./voice-models.ts";
import type { AgentRef, HearingRef, VoiceRef } from "./voice-models.ts";

// Speech and listening: Grasp's own voice features, which Grasp pays for
// (src/platform-ai.ts). A speech model says a line, and a
// transcription model writes down what someone says (voice-models.ts),
// each fixed in code at its provider's EU host. They go through the gateway
// like any model call, as what is said and heard is interview content:
// the rules judge it, and once it ended, what it used is recorded at its
// price per character or per second, with its audit event, never anything
// said or heard (model-usage.ts). They go to the provider's own
// API through connect, with Grasp's own key for it, which connect holds
// (`platformSecret` in @grasp-os/shared/ai-providers): core holds no key,
// and a provider Grasp has no key for is refused (`model.not_allowed`,
// because `platform`), never served by another.

/** What each voice call carries of its session, whatever it says or hears. */
const voiceShape = {
  model: modelNameSchema,
  purpose: sessionShape.purpose,
  trigger: sessionShape.trigger,
  provenance: sessionShape.provenance,
  work: sessionShape.work,
  requestId: sessionShape.requestId,
};

/** The model a voice call is for: a speech, transcription or agent one. */
type VoiceModel = VoiceRef | HearingRef | AgentRef;

/** What the audit log records of one voice call, however it ended. */
interface VoiceRecord {
  /** Where its route went (`platformRouteOf`). */
  region: Way["region"];
  cost: number;
  outcome: Outcome;
  /** What it counts instead of tokens, and what else its kind records. */
  detail: Record<string, string | number | null>;
}

/** The most any voice call can add to its audit event besides its `detail` (`largestRecord`). */
const largestVoice: Omit<VoiceRecord, "detail"> = {
  region: "custom",
  cost: Number.MAX_VALUE,
  outcome: "invalid_output",
};

/** A voice call's audit entry: a `model.call`, as any model call's. */
const voiceEntry = (
  call: Session,
  ref: VoiceModel,
  recorded: VoiceRecord
): AuditEntry =>
  keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.call",
    requestId: call.requestId,
    provenance,
    // Billed by the character, second or minute (`detail`), not by tokens.
    model: {
      provider: ref.provider,
      model: ref.id,
      inputTokens: 0,
      outputTokens: 0,
    },
    cost: { amount: recorded.cost, currency: "USD" },
    detail: {
      purpose: call.purpose,
      outcome: recorded.outcome,
      attempt: 1,
      ...recorded.detail,
      transport: "connect",
      region: recorded.region,
      credential: "platform",
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...workflowRunOf(call),
      ...platformOf(call),
    },
  }));

/**
 * Where a platform voice feature goes: Grasp's own key for `provider`,
 * through connect; refused, and audited, when Grasp has no key for it.
 */
const platformTarget = async (
  env: Env,
  call: Session,
  provider: ConnectTarget["provider"]
): Promise<ConnectTarget & { platform: PlatformRoute }> => {
  const target = platformTargetOf(env, await routesOrFailed(env), provider);
  if (target === "model.not_allowed") {
    return await refuse(env, call, { code: target, because: "platform" });
  }
  if (target === "model.unconfigured") {
    throw modelErrors.create(target);
  }
  return target;
};

/** A voice call the gateway admitted. */
interface AdmittedVoice<Ref extends VoiceModel> {
  ref: Ref;
  /** Where its requests go, on Grasp's own key. */
  target: ConnectTarget;
  /** The way it goes, as its audit event and usage record it. */
  way: Way;
}

/**
 * Checks a voice call against the deployment's rules, as `admit` does a
 * text model's (models.ts), before anything is sent. A model that isn't
 * one of the gateway's for this `feature` (no `ref`), one the rules don't
 * let it use, or one whose provider Grasp has no key for refuses it,
 * audited as a refused model call. `largest` is the most its audit event
 * can record in `detail`.
 */
const admitVoice = async <Ref extends VoiceModel>(
  env: Env,
  call: Session,
  {
    ref,
    feature,
    largest,
  }: {
    ref: Ref | undefined;
    feature: PlatformAiFeature;
    largest: VoiceRecord["detail"];
  }
): Promise<AdmittedVoice<Ref>> => {
  if (ref === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  try {
    createAuditEvent(
      voiceEntry(call, ref, { ...largestVoice, detail: largest }),
      "core"
    );
  } catch {
    // Never expected, as for a text model's call (`admit`).
    throw modelErrors.create("model.invalid_call");
  }
  const target = await platformTarget(env, call, ref.provider);
  const verdict = await judgeCall(env, call);
  if (!verdict.ok) {
    return await refuse(env, call, verdict);
  }
  return {
    ref,
    target,
    way: {
      transport: "connect",
      provider: ref.provider,
      region: target.platform.region,
      credential: "platform",
      feature,
    },
  };
};

// Speech: a speech model says a line.

/** A voice's ID as ElevenLabs names one: letters and digits; `_` and `-` pass too. */
const voiceIdPattern = /^[A-Za-z0-9_-]{1,64}$/u;

/** An ISO 639-1 language code. */
const languagePattern = /^[a-z]{2}$/u;

const speechSchema = z.strictObject({
  ...voiceShape,
  timeoutMs: timeoutMsSchema,
  /**
   * The line to say: at most `maxSpeechChars`, with the direction its
   * caller may lead it with, which bounds what it costs.
   */
  text: z
    .string()
    .trim()
    .min(1)
    .max(maxSpeechChars + maxDirectionChars),
  voice: z.string().regex(voiceIdPattern),
  language: z.string().regex(languagePattern),
});
type SpeechSession = z.output<typeof speechSchema>;

/** One line for a speech model to say. */
export type SpeechCall = z.input<typeof speechSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof speechSchema>["work"]>;
};

/** How long a line may take to say when the call doesn't say, retry included. */
const speechTimeoutMs = 60_000;

/**
 * Retries for a line the provider refused for a moment (429 or 5xx): it
 * says so many lines at a time and turns the rest away, which is over in
 * a moment.
 */
const speechRetries = 1;

/** The wait before a line turned away is asked for again. */
const speechRetryMs = 500;

/** The audio asked of ElevenLabs: MP3 at 44.1 kHz, 128 kbit/s, its default. */
const elevenLabsFormat = {
  query: "mp3_44100_128",
  mime: "audio/mpeg",
} as const;

/**
 * Steadier than ElevenLabs's default: a voice says many separate lines,
 * so one line should sound like the next more than it should surprise.
 */
const elevenLabsVoiceSettings = { stability: 0.7, similarity_boost: 0.8 };

/** The same seed for every line ElevenLabs says, so the same words sound the same. */
const elevenLabsSeed = 7;

/** ElevenLabs's answer: the audio, and when each character is said. */
const elevenLabsSpokenSchema = z.object({
  audio_base64: z.string().min(1),
  alignment: z.object({
    characters: z.array(z.string()),
    character_start_times_seconds: z.array(z.number().nonnegative()),
    character_end_times_seconds: z.array(z.number().nonnegative()),
  }),
});

/**
 * A line's provider request: ElevenLabs's, which tells when each
 * character is said, with the line's language, and kept by neither side
 * (`enable_logging=false`).
 */
const speechRequestOf = (
  call: SpeechSession,
  ref: VoiceRef
): { path: string; body: string } => {
  const query = new URLSearchParams({
    enable_logging: "false",
    output_format: elevenLabsFormat.query,
  });
  return {
    path: `/v1/text-to-speech/${call.voice}/with-timestamps?${query.toString()}`,
    body: JSON.stringify({
      text: call.text,
      model_id: ref.id,
      language_code: call.language,
      seed: elevenLabsSeed,
      voice_settings: elevenLabsVoiceSettings,
    }),
  };
};

/** Base64 as bytes; `undefined` for text that isn't base64. */
const bytesOf = (base64: string): Uint8Array | undefined => {
  try {
    return fromBase64(base64);
  } catch {
    return undefined;
  }
};

/** What a line's audit event records in `detail`, besides what every voice call's does. */
const speechDetail = (
  { voice, language }: SpeechSession,
  recorded: {
    /** Characters said; 0 when the provider said nothing. */
    characters: number;
    logId: string | undefined;
    status: number | undefined;
    errorType: string | undefined;
  }
): VoiceRecord["detail"] => ({
  status: recorded.status ?? null,
  errorType: recorded.errorType ?? null,
  characters: recorded.characters,
  voice,
  language,
  gatewayLogId:
    recorded.logId !== undefined &&
    recorded.logId.length <= auditIdentifierMaxLength
      ? recorded.logId
      : null,
});

/** A line's way to the speech model, through connect. */
interface SpeechRoute {
  env: Env;
  call: SpeechSession;
  ref: VoiceRef;
  way: Way;
  /** Sends the line once, as provider request `id`. */
  send: (id: string, limit: Deadline) => Promise<Response>;
  /** What the line's text is charged as (`charactersOf`). */
  characters: number;
}

/** Admits a line (`admitVoice`): the way it is sent. */
const admitSpeech = async (
  env: Env,
  call: SpeechSession
): Promise<SpeechRoute> => {
  const { ref, target, way } = await admitVoice(env, call, {
    ref: parseVoiceRef(call.model),
    feature: "speech",
    largest: speechDetail(call, {
      characters: maxSpeechChars + maxDirectionChars,
      logId: "x".repeat(auditIdentifierMaxLength),
      status: 599,
      errorType: "x".repeat(64),
    }),
  });
  const { path, body } = speechRequestOf(call, ref);
  return {
    env,
    call,
    ref,
    way,
    send: async (id, limit) =>
      await connectRequest(
        env,
        target,
        path,
        {
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
        },
        { providerRequest: id, endsAt: limit.endsAt, signal: limit.signal }
      ),
    characters: charactersOf(call.text),
  };
};

/** What one line's provider requests came to. */
interface SpeechSent {
  /** The provider's last response, if one came. */
  answered: Response | undefined;
  /** The ID of the request the provider answered, once one did. */
  answering: string | undefined;
}

/**
 * Sends one provider request for a line: `again` when the provider
 * refused it for a moment (429 or 5xx), which may be asked once more;
 * `done` once it ended any other way.
 */
const sendSpeechOnce = async (
  route: SpeechRoute,
  limit: Deadline,
  sent: SpeechSent
): Promise<"again" | "done"> => {
  if (limit.signal.aborted) {
    return "done";
  }
  const id = crypto.randomUUID();
  let answered: Response | undefined;
  try {
    answered = await route.send(id, limit);
  } catch {
    return "done";
  }
  sent.answered = answered;
  if (answered.ok) {
    sent.answering = id;
    return "done";
  }
  return answered.status === 429 || answered.status >= 500 ? "again" : "done";
};

/**
 * Sends a line, and once more when the provider refused it for a moment,
 * as the model gateway does a text model's request. One that didn't
 * connect is not sent again: it may have been said, and billed.
 */
const sendSpeech = async (
  route: SpeechRoute,
  limit: Deadline
): Promise<SpeechSent> => {
  const sent: SpeechSent = { answered: undefined, answering: undefined };
  for (let request = 0; request <= speechRetries; request += 1) {
    if (request > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time
      await sent.answered?.body?.cancel();
      // Only the last request's response says how the line ended.
      sent.answered = undefined;
      // oxlint-disable-next-line no-await-in-loop -- one request at a time
      await pause(speechRetryMs, limit.signal);
    }
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const ended = await sendSpeechOnce(route, limit, sent);
    if (ended === "done") {
      break;
    }
  }
  return sent;
};

/**
 * What a line's answer holds, read; `undefined` when it isn't a line. Its
 * words are timed as ElevenLabs aligned them.
 */
const readSpeech = async (answered: Response): Promise<Speech | undefined> => {
  const answer: unknown = await answered.json().catch(() => null);
  const aligned = elevenLabsSpokenSchema.safeParse(answer);
  if (!aligned.success) {
    return undefined;
  }
  const audio = bytesOf(aligned.data.audio_base64);
  const words = alignedWordsOf(aligned.data.alignment);
  return audio === undefined || words === undefined
    ? undefined
    : { audio, mime: elevenLabsFormat.mime, words };
};

/** The line the provider answered with, read; none when it said nothing. */
const heardSpeech = async ({
  answered,
  answering,
}: SpeechSent): Promise<Speech | undefined> => {
  if (answered === undefined || answering === undefined) {
    return undefined;
  }
  try {
    return await readSpeech(answered);
  } catch {
    // Cut off while its answer came in: said and billed all the same.
    return undefined;
  }
};

/** How a line ended, as the audit log records it. */
const speechOutcome = (
  speech: Speech | undefined,
  said: boolean,
  stopped: Stopped | undefined
): Outcome => {
  if (speech !== undefined) {
    return "answered";
  }
  if (stopped === "cancelled") {
    return "cancelled";
  }
  // Said, but not as a line can be read.
  return said && stopped === undefined ? "invalid_output" : "failed";
};

/**
 * Records a line, however it ended, after it (model-usage.ts): its audit
 * event, and once the provider said it, its characters, which it bills
 * whether its answer could be read or not.
 */
const recordSpeech = async (
  route: SpeechRoute,
  sent: SpeechSent,
  { outcome, stopped }: { outcome: Outcome; stopped: Stopped | undefined }
): Promise<void> => {
  const { env, call, ref, way } = route;
  const { answering } = sent;
  const status = sent.answered?.status;
  const refusal =
    sent.answered !== undefined && !sent.answered.ok
      ? refusalOf(await sent.answered.text().catch(() => ""))
      : undefined;
  const errorType = stopped ?? refusal?.type;
  if (outcome !== "answered") {
    log.warn("model.failed", {
      model: call.model,
      status,
      errorType,
      providerErrorCode: refusal?.code,
    });
  }
  const characters = answering === undefined ? 0 : route.characters;
  const cost = speechCostOf(ref, characters);
  await recordResponse(env, {
    entry: voiceEntry(call, ref, {
      region: way.region,
      cost,
      outcome,
      detail: speechDetail(call, {
        characters,
        logId: providerLogIdOf(sent.answered?.headers),
        status,
        errorType,
      }),
    }),
    at: Date.now(),
    spend: call,
    ...(answering === undefined
      ? {}
      : {
          // A speech model's input is the characters it says.
          usage: {
            id: answering,
            model: call.model,
            purpose: call.purpose,
            credential: way.credential,
            feature: "speech",
            inputTokens: characters,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost,
            estimated: false,
          },
        }),
  });
};

// Listening: a transcription model writes down what someone says
// (voice-models.ts), live over the provider's realtime socket
// (transcription.ts). The rules
// judge it before anything is sent, and the audit log records it once it
// ended, with the seconds heard and what they cost (model-usage.ts), never
// anything heard. The caller reaches the provider only through what its
// admission hands it (`Listening.socket`), through
// connect with Grasp's key, and is held to the seconds admitted. The
// provider's own limit on sockets at once, the relay's per person, and the
// router's per address bound how many are open.

/** The most seconds one listening may hear: above any socket's. */
const maxListeningSeconds = 60 * 60;

/** The longest one listening may stay open. */
const maxListeningOpenMs = 60 * 60 * 1000;

const listeningSchema = z.strictObject({
  ...voiceShape,
  /** The most seconds of audio it may hear: what the caller holds the upstream to. */
  seconds: z.int().positive().max(maxListeningSeconds),
  /** How long it may stay open, in ms. */
  openMs: z.int().positive().max(maxListeningOpenMs),
});

/** A transcription model asked to listen. */
export type ListeningCall = z.input<typeof listeningSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof listeningSchema>["work"]>;
};

/** How a listening ended, as the audit log records it. */
export type ListeningOutcome = "answered" | "failed" | "cancelled";

/** A listening the gateway admitted: the way to the provider, and how it is recorded. */
export interface Listening {
  /** The model as its provider's API names it, such as `voxtral-mini-transcribe-realtime-3`. */
  modelId: string;
  /**
   * Opens its realtime socket to `pathAndQuery` at the provider, through
   * connect, which relays it with Grasp's key until it may no longer be
   * open. Throws when it won't open.
   */
  socket: (pathAndQuery: string) => Promise<WebSocket>;
  /** The seconds admitted: the most it may hear. */
  seconds: number;
  /**
   * Records the seconds it heard (whole seconds, rounded up, and never
   * more than admitted), and audits it as a model call. Once: a second
   * call does nothing. Never throws.
   */
  heard: (seconds: number, outcome: ListeningOutcome) => Promise<void>;
}

/** The seconds a listening is recorded as: whole, rounded up, at most `most`. */
const chargedSeconds = (heard: number, most: number): number =>
  Number.isFinite(heard) ? Math.min(most, Math.ceil(Math.max(0, heard))) : most;

/** Admits a listening (`admitVoice`), before its socket opens. */
const listenThrough = async (
  env: Env,
  fields: ListeningCall
): Promise<Listening> => {
  const call = parseCall(listeningSchema, fields);
  const { ref, target, way } = await admitVoice(env, call, {
    ref: parseHearingRef(call.model),
    feature: "transcription",
    largest: { seconds: maxListeningSeconds },
  });
  // One provider request a listening, whatever its length.
  const id = crypto.randomUUID();
  const endsAt = Date.now() + call.openMs;
  let ended = false;
  return {
    modelId: ref.id,
    socket: async (pathAndQuery) =>
      await connectSocket(env, target, pathAndQuery, {
        providerRequest: id,
        endsAt,
      }),
    seconds: call.seconds,
    heard: async (heard, outcome) => {
      if (ended) {
        return;
      }
      ended = true;
      const seconds = chargedSeconds(heard, call.seconds);
      const cost = hearingCostOf(ref, seconds);
      // Once the listening ended: no answer waits on it.
      await recordResponse(
        env,
        {
          entry: voiceEntry(call, ref, {
            region: way.region,
            cost,
            outcome,
            detail: { seconds },
          }),
          at: Date.now(),
          spend: call,
          // A transcription model's input is the seconds it hears.
          usage: {
            id,
            model: call.model,
            purpose: call.purpose,
            credential: way.credential,
            feature: "transcription",
            inputTokens: seconds,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost,
            estimated: false,
          },
        },
        { awaited: true }
      );
    },
  };
};

// A conversation with one of Grasp's own voice agents (ElevenLabs's
// agents: listening, the model and the voice in one live conversation,
// which the browser joins itself with a token): admitted, judged and
// refused like a listening; once its token is asked, recorded as one model
// call, with what the conversation is expected to last and cost,
// estimated, as its length is known only to ElevenLabs. Its audio never
// passes core or connect; what core sends is the agent's ID, never
// anything said.

/** The longest a conversation's cost is estimated at. */
const maxConversationSeconds = 60 * 60;

/** How long asking for a conversation's token may take. */
const agentTokenRequestMs = 20_000;

const conversingSchema = z.strictObject({
  ...voiceShape,
  /** `<provider>/<agent's ID>`: one of Grasp's own agents (`parseAgentRef`). */
  model: modelNameSchema,
  /** How long the conversation is expected to last: what its cost is estimated at. */
  seconds: z.int().positive().max(maxConversationSeconds),
  /**
   * Without sound, typed: held over a WebSocket, so the provider is asked
   * for a signed address to join it with (`agentSignedUrls`), not a token.
   */
  textOnly: z.boolean().default(false),
});
type ConversingSession = z.output<typeof conversingSchema>;

/** A conversation with a voice agent asked to open. */
export type ConversingCall = z.input<typeof conversingSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof conversingSchema>["work"]>;
};

/** How long the voice an agent was read with stands before it is read again, in ms. */
const agentVoiceMs = 10 * 60_000;
/** The voice each agent was read with, and when, in this isolate. */
const agentVoices = new Map<string, { voice: string; at: number }>();
/**
 * How long reading an agent's voice may take, in ms: a line waits on it
 * before it is said, so a slow read gives up soon and the line is said in
 * the voice kept before, or the one fixed in code.
 */
const agentVoiceReadMs = 3000;

const agentSetupSchema = z.object({
  conversation_config: z.object({
    tts: z.object({ voice_id: z.string().regex(voiceIdPattern) }),
  }),
});

/**
 * The voice one of Grasp's own agents speaks with, as its dashboard sets
 * it: read from the agent through connect with Grasp's key (no model is
 * called, nothing is said), and kept a few minutes. A read that takes
 * longer than `agentVoiceReadMs` gives up. Undefined when it can't be
 * read; the caller keeps the voice fixed in code.
 */
const agentVoice = async (
  env: Env,
  model: string
): Promise<string | undefined> => {
  const ref = parseAgentRef(model);
  if (ref === undefined) {
    return undefined;
  }
  const path = `/v1/convai/agents/${ref.id}`;
  const kept = agentVoices.get(model);
  if (kept !== undefined && Date.now() - kept.at < agentVoiceMs) {
    return kept.voice;
  }
  const target = platformTargetOf(env, await routesOrFailed(env), ref.provider);
  if (typeof target === "string" || !agentConfigPath.test(path)) {
    return kept?.voice;
  }
  try {
    const answered = await connectRequest(
      env,
      target,
      path,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: crypto.randomUUID(),
        endsAt: Date.now() + agentVoiceReadMs,
        signal: AbortSignal.timeout(agentVoiceReadMs),
      }
    );
    const setup = agentSetupSchema.safeParse(
      answered.ok ? await answered.json() : null
    );
    if (!setup.success) {
      log.warn("model.agent_voice_unread", { status: answered.status });
      return kept?.voice;
    }
    const voice = setup.data.conversation_config.tts.voice_id;
    agentVoices.set(model, { voice, at: Date.now() });
    return voice;
  } catch (error) {
    log.warn("model.agent_voice_unread", errorFields(error));
    return kept?.voice;
  }
};

/** What core reads of a conversation that ended (`agentConversation`): nothing it said. */
const agentConversationSchema = z.object({
  conversation_id: z.string(),
  agent_id: z.string(),
  status: z.string(),
  metadata: z.object({ call_duration_secs: z.number().min(0) }),
});

/** How a conversation with one of Grasp's own voice agents stands, as its provider says. */
export interface AgentConversation {
  /** `initiated`, `in-progress`, `processing`, `done` or `failed`, as ElevenLabs names them. */
  status: string;
  /** How long it ran, in seconds. */
  seconds: number;
}

/**
 * How one conversation with one of Grasp's own voice agents stands, read
 * from its provider through connect with Grasp's key, by the ID it was
 * opened with: no model is called and nothing is said. What the provider
 * answers holds the conversation's transcript too; only whose agent held
 * it, whether it is over and how long it ran are read, and nothing of it
 * is kept or logged. `missing` when the provider knows no such
 * conversation (one never joined); undefined when it can't be read.
 */
const agentConversation = async (
  env: Env,
  model: string,
  conversation: string
): Promise<AgentConversation | "missing" | undefined> => {
  const ref = parseAgentRef(model);
  const path = `/v1/convai/conversations/${conversation}`;
  if (ref === undefined || !agentConversationPath.test(path)) {
    return undefined;
  }
  const target = platformTargetOf(env, await routesOrFailed(env), ref.provider);
  if (typeof target === "string") {
    return undefined;
  }
  try {
    const answered = await connectRequest(
      env,
      target,
      path,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: crypto.randomUUID(),
        endsAt: Date.now() + agentTokenRequestMs,
      }
    );
    if (answered.status === 404) {
      await answered.body?.cancel();
      return "missing";
    }
    const read = agentConversationSchema.safeParse(
      answered.ok ? await answered.json() : null
    );
    if (!answered.ok) {
      await answered.body?.cancel();
    }
    // A reply about another call or agent cannot free this call's slot
    // or give back any of its listening.
    if (
      !read.success ||
      read.data.conversation_id !== conversation ||
      read.data.agent_id !== ref.id
    ) {
      log.warn("model.agent_conversation_unread", { status: answered.status });
      return undefined;
    }
    return {
      status: read.data.status,
      seconds: read.data.metadata.call_duration_secs,
    };
  } catch (error) {
    log.warn("model.agent_conversation_unread", errorFields(error));
    return undefined;
  }
};

/** The agent a conversation is asked of, and the path that asks for it. */
type AskedAgent = AgentRef & { path: string };

/**
 * The agent a conversation is with, and where it is asked at its
 * provider: a token, or for a typed one (`textOnly`) a signed address,
 * which comes with its conversation's ID, as a token does by itself: what
 * the conversation is read by once it ended (`agentConversation`). None
 * when the model names no agent, or its provider has none.
 */
const askedAgentOf = ({
  model,
  textOnly,
}: ConversingSession): AskedAgent | undefined => {
  const ref = parseAgentRef(model);
  if (ref === undefined) {
    return undefined;
  }
  const spec = aiProviders[ref.provider];
  const tokens = textOnly ? spec.agentSignedUrls : spec.agentTokens;
  const query = `?agent_id=${encodeURIComponent(ref.id)}${textOnly ? "&include_conversation_id=true" : ""}`;
  return tokens !== undefined &&
    (textOnly ? agentSignedUrlQuery : agentTokenQuery).test(query)
    ? { ...ref, path: `${tokens}${query}` }
    : undefined;
};

/**
 * Opens a conversation with one of Grasp's own voice agents through the
 * gateway: asks its provider for a conversation token with Grasp's key,
 * through connect, which the browser joins the conversation with, never
 * the key. Refused, and audited, before anything is sent when the rules or
 * Grasp's keys don't let it through, as a listening is; otherwise asked
 * once, and recorded as one model call whatever came of it. The agent is
 * the caller's own, Grasp's (src/platform-ai.ts), never one a page names.
 * Answers the provider's response, which the caller reads; throws when
 * none came.
 */
const openConversation = async (
  env: Env,
  fields: ConversingCall,
  signal?: AbortSignal
): Promise<Response> => {
  const call = parseCall(conversingSchema, fields);
  const { ref, target, way } = await admitVoice(env, call, {
    ref: askedAgentOf(call),
    feature: "conversation",
    largest: { status: 599, seconds: maxConversationSeconds },
  });
  const id = crypto.randomUUID();
  let answered: Response | undefined;
  try {
    answered = await connectRequest(
      env,
      target,
      ref.path,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: id,
        endsAt: Date.now() + agentTokenRequestMs,
        ...(signal === undefined ? {} : { signal }),
      }
    );
    return answered;
  } finally {
    const opened = answered?.ok === true;
    const cost = opened ? conversationCostOf(call.seconds) : 0;
    await recordResponse(
      env,
      {
        entry: voiceEntry(call, ref, {
          region: way.region,
          cost,
          outcome: opened ? "answered" : "failed",
          detail: {
            status: answered?.status ?? null,
            seconds: opened ? call.seconds : 0,
          },
        }),
        at: Date.now(),
        spend: call,
        usage: {
          id,
          model: call.model,
          purpose: call.purpose,
          credential: way.credential,
          feature: "conversation",
          inputTokens: opened ? call.seconds : 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cost,
          // Its length is ElevenLabs's to know: the cost is what it is expected to last.
          estimated: true,
        },
      },
      { awaited: true }
    );
  }
};

/**
 * Says a line through the gateway: refused, audited, before anything is
 * sent when the rules or Grasp's keys don't let it through; otherwise
 * sent, and recorded with its characters, however it ended.
 */
const speakLine = async (
  env: Env,
  fields: SpeechCall,
  signal: AbortSignal | undefined
): Promise<Speech> => {
  const call = parseCall(speechSchema, fields);
  const route = await admitSpeech(env, call);
  const limit = deadline(call.timeoutMs ?? speechTimeoutMs, signal);
  try {
    const sent = await sendSpeech(route, limit);
    const speech = await heardSpeech(sent);
    const stopped = limit.stopped();
    const outcome = speechOutcome(
      speech,
      sent.answering !== undefined,
      stopped
    );
    await recordSpeech(route, sent, { outcome, stopped });
    if (speech !== undefined) {
      return speech;
    }
    if (sent.answered?.status === 429 && stopped === undefined) {
      throw modelErrors.create("model.rate_limited", {
        model: call.model,
        retryAfterSeconds: rateLimitedSeconds(sent.answered.headers),
      });
    }
    throw modelErrors.create("model.failed");
  } finally {
    limit.clear();
  }
};

/**
 * The model gateway's voice calls (models.ts has the text models').
 *
 * `await voiceModels(env).speak({ model, text, voice, language, purpose,
 * trigger, work }, signal)` has a speech model say a line, with Grasp's
 * key for its provider: judged by the same rules, charged per character,
 * and audited like a call. It returns the audio and when each word is
 * said.
 *
 * `await voiceModels(env).listen({ model, seconds, openMs, purpose,
 * trigger, work })` admits a transcription model to hear at most `seconds`
 * of audio, with Grasp's key for its provider: judged by the same rules,
 * refused and audited like a call when they don't let it through. It
 * returns the way to the provider, and `heard`, which records what was
 * heard and audits it once it ended.
 */
export const voiceModels = (env: Env) => ({
  speak: async (call: SpeechCall, signal?: AbortSignal): Promise<Speech> =>
    await speakLine(env, call, signal),
  listen: async (call: ListeningCall): Promise<Listening> =>
    await listenThrough(env, call),
  /**
   * Opens a conversation with one of Grasp's own voice agents
   * (`openConversation`): judged, refused and audited like a listening;
   * answers the provider's response, which holds the token to join it with,
   * or for a typed one (`textOnly`) its signed address.
   */
  converse: async (
    call: ConversingCall,
    signal?: AbortSignal
  ): Promise<Response> => await openConversation(env, call, signal),
  /**
   * The voice one of Grasp's own agents speaks with (`agentVoice`), as its
   * dashboard sets it; undefined when it can't be read.
   */
  agentVoice: async (model: string): Promise<string | undefined> =>
    await agentVoice(env, model),
  /**
   * How a conversation with one of Grasp's own voice agents stands
   * (`agentConversation`), by its ID; `missing` when the provider knows
   * none, undefined when it can't be read.
   */
  agentConversation: async (
    model: string,
    conversation: string
  ): Promise<AgentConversation | "missing" | undefined> =>
    await agentConversation(env, model, conversation),
});
