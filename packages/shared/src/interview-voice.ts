import { z } from "zod";

import {
  interviewFactSchema,
  interviewLimits,
  interviewLineSchema,
  interviewPhases,
  interviewSecretSchema,
} from "./interview-links.ts";
import { interviewLocaleSchema } from "./onboarding.ts";

// An interview held as one live conversation with Grasp's ElevenLabs
// agent (core's onboarding/voice.ts). ElevenLabs listens, Stephen answers
// and speaks there, and the person can talk over him. Core asks for the
// conversation's token through connect with Grasp's key; the page starts
// the conversation with what core answers, through ElevenLabs's own SDK,
// and its audio goes between the browser and ElevenLabs. Someone who can't
// or won't talk types to the same agent, in a conversation without sound.
// The agent writes down what was said itself, as it talks, through a tool
// the page holds (`note`, the web app's interview/live.ts): the page checks
// each fact against what it heard and keeps it. Core writes nothing down.

export const interviewVoicePath = "/api/interview/voice";

/** The most bytes one request may carry: its facts and the conversation before, on a resume. */
export const interviewVoiceMaxBytes = 768 * 1024;

/**
 * The name of a function Stephen calls in a conversation, as a client
 * tool of the agent's: the part of the interview he moves to
 * (`interviewPhases`), so the page knows where it stands. The page
 * answers it.
 */
export const partFunction = "part";

/** Where the interview stands, as the page holds it: what it opens a conversation with. */
const standing = {
  secret: interviewSecretSchema,
  locale: interviewLocaleSchema,
  facts: z
    .array(interviewFactSchema.pick({ id: true, tag: true, text: true }))
    .max(interviewLimits.facts),
  phase: z.enum(interviewPhases),
  /** Minutes since they pressed start. */
  minutes: z.number().min(0).max(240),
  /** They agreed to the read-back before and are back to add something. */
  adding: z.boolean().default(false),
  /**
   * The conversation before this one, on a resume or when they came back
   * to add something: a new conversation doesn't know it.
   */
  before: z
    .array(interviewLineSchema.pick({ from: true, text: true }))
    .max(interviewLimits.lines)
    .default([]),
};

/** The signed pass that ties a conversation to the link it was opened on (core's voice.ts). */
export const voicePassSchema = z.string().min(1).max(1024);

export const interviewVoiceRequestSchema = z.discriminatedUnion("action", [
  /**
   * Open a conversation: at the start, or again when they come back to an
   * interview they left (`resume`), to add something after agreeing to
   * it (`add`), or when they switch the language on screen (`language`),
   * with the conversation so far, which a new one doesn't know.
   */
  z.strictObject({
    action: z.literal("open"),
    event: z.enum(["start", "resume", "add", "language"]),
    ...standing,
    /**
     * Without sound: they type. Held over a WebSocket, which ElevenLabs's
     * text-only conversations need, so core answers a signed address to
     * join it with (`signedUrl`), not a token.
     */
    textOnly: z.boolean().default(false),
  }),
  /**
   * The page left the conversation, which it ended at ElevenLabs itself:
   * it is over, paused, or they withdrew. Taken on the pass alone,
   * whatever the link's state. Core asks ElevenLabs how long it ran; the
   * close itself says nothing of that.
   */
  z.strictObject({
    action: z.literal("close"),
    secret: interviewSecretSchema,
    pass: voicePassSchema,
  }),
]);
export type InterviewVoiceRequest = z.output<
  typeof interviewVoiceRequestSchema
>;

/**
 * A conversation with Grasp's ElevenLabs agent as the page starts it,
 * through ElevenLabs's own client SDK: a token core asked for with
 * Grasp's key, never the key, and who it talks with.
 */
export type VoiceSessionJoin = VoiceJoining &
  (
    | {
        /** What the page starts a spoken conversation with, over WebRTC: it holds a few minutes. */
        conversationToken: string;
      }
    | {
        /** What the page starts a typed one with (`textOnly`), over a WebSocket: it holds a few minutes. */
        signedUrl: string;
      }
  );

/** What every conversation is joined with, spoken or typed. */
export interface VoiceJoining {
  /**
   * Where ElevenLabs holds the conversation, as its SDK names it: where
   * core asked the token, which is joined only there. Its EU data
   * residency on every deployment but a staging one set up for testing.
   */
  location: "eu-residency" | "us";
  /**
   * What is known of who the agent talks with, the language they chose,
   * what was written down so far and, on a resume, what was said before:
   * told to it as context as the conversation begins, never as an
   * instruction. Its prompt is its own; its first line is the page's one
   * dynamic variable, `{{opening}}`, in its first message only.
   */
  context: string;
  /** What the page sends back with the close. */
  pass: string;
}

/** A line of the conversation: theirs as heard or as typed, his as it was played. */
export interface VoiceLine {
  from: "person" | "stephen";
  text: string;
  /** They typed it. */
  typed?: true;
}
