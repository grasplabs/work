import {
  alignedWordsOf,
  shownWordsOf,
  spokenOf,
} from "@grasp-os/shared/interview-speech";
import { boundedText } from "@grasp-os/shared/request-body";
import {
  maxSpeechChars,
  speechRequestSchema,
  speechStreamMime,
} from "@grasp-os/shared/voice";
import type { SpeechStreamEvent } from "@grasp-os/shared/voice";
import { z } from "zod";

import { elevenHost } from "./settings.ts";

const stephenUrl = `https://${elevenHost}/v1/text-to-speech/3svOJAOhuPHXwQC2H5eq/with-timestamps?enable_logging=false&output_format=mp3_44100_128`;

// Allow two minutes at 128 kbps for a 600-character line, plus both
// raw and normalized alignments. Check lengths before parsing each item.
const maxAudioChars = (120 * 16_000 * 4) / 3;
const maxResponseBytes = maxAudioChars + 128 * 1024;
const alignmentItems = z
  .unknown()
  .refine(
    (items) =>
      Array.isArray(items) &&
      items.length > 0 &&
      items.length <= maxSpeechChars * 2
  );
const times = alignmentItems.pipe(z.array(z.number().nonnegative()));
// One alignment item is one character as read: a letter, or an emoji of
// several code points (a skin tone, a joined family) as one.
const graphemes = new Intl.Segmenter();
const character = z
  .string()
  .min(1)
  .max(32)
  .refine((text) => [...graphemes.segment(text)].length === 1);
const spokenSchema = z.object({
  audio_base64: z.string().min(1).max(maxAudioChars).pipe(z.base64()),
  alignment: z.object({
    characters: alignmentItems.pipe(z.array(character)),
    character_start_times_seconds: times,
    character_end_times_seconds: times,
  }),
});

/** `text` as JSON, or null when it isn't. */
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const failure = (status: number) =>
  new Response(null, { status, headers: { "cache-control": "no-store" } });

const failed = (reason: string, status?: number) => {
  console.error("research.provider_failed", {
    provider: "elevenlabs",
    reason,
    status,
  });
  return failure(502);
};

/**
 * The line `body` asks for, if it is one of Stephen's lines for the guide
 * or the read-back: `body` is the page's JSON request, which the Worker
 * took no larger than `speechRequestMaxBytes`.
 */
export const speechLineOf = (body: string) => {
  const line = speechRequestSchema.safeParse(jsonOf(body));
  return line.success &&
    line.data.interview &&
    line.data.stream &&
    line.data.speaker === "stephen"
    ? line.data
    : undefined;
};

/**
 * Says one of Stephen's lines (`speechLineOf`) as the interview's NDJSON
 * player takes it, cancelled with `signal`. The agent hears the live
 * conversation directly, never through here.
 */
export const labSpeech = async (
  body: string,
  key: string | undefined,
  signal: AbortSignal
): Promise<Response> => {
  const line = speechLineOf(body);
  if (!line) {
    return failure(400);
  }
  if (key === undefined || key.trim() === "") {
    return failure(503);
  }
  const { text, language } = line;
  let response: Response;
  try {
    response = await fetch(stephenUrl, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      headers: { "content-type": "application/json", "xi-api-key": key.trim() },
      body: JSON.stringify({
        text: spokenOf(text, language),
        model_id: "eleven_v4",
        language_code: language,
        seed: 7,
        voice_settings: { stability: 0.7, similarity_boost: 0.8 },
      }),
    });
  } catch (error) {
    // The page went: the provider didn't fail, and nobody reads the answer.
    if (signal.aborted) {
      return failure(502);
    }
    return failed(
      error instanceof DOMException && error.name === "TimeoutError"
        ? "timeout"
        : "network"
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    return failed("http", response.status);
  }
  const answer = await boundedText(response, maxResponseBytes).catch(
    () => null
  );
  if (answer === undefined) {
    return failed("too_large");
  }
  if (answer === null) {
    return failed("network");
  }
  let spoken: z.infer<typeof spokenSchema>;
  try {
    spoken = spokenSchema.parse(JSON.parse(answer));
  } catch {
    return failed("schema");
  }
  const words = alignedWordsOf(spoken.alignment);
  if (!words) {
    return failed("schema");
  }
  const events: SpeechStreamEvent[] = [
    { audio: spoken.audio_base64 },
    { words: shownWordsOf(words, language) },
  ];
  return new Response(
    events.map((event) => `${JSON.stringify(event)}\n`).join(""),
    {
      headers: {
        "content-type": speechStreamMime,
        "cache-control": "no-store",
      },
    }
  );
};
