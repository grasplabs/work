import {
  alignedWordsOf,
  shownWordsOf,
  spokenOf,
} from "@grasp-os/shared/interview-speech";
import {
  speechPath,
  speechRequestSchema,
  speechStreamMime,
} from "@grasp-os/shared/voice";
import type { SpeechStreamEvent } from "@grasp-os/shared/voice";
import { z } from "zod";

import { elevenHost } from "./settings.ts";

const stephenUrl = `https://${elevenHost}/v1/text-to-speech/3svOJAOhuPHXwQC2H5eq/with-timestamps?enable_logging=false&output_format=mp3_44100_128`;

const spokenSchema = z.object({
  audio_base64: z.base64().min(1),
  alignment: z.object({
    characters: z.array(z.string()).min(1),
    character_start_times_seconds: z.array(z.number().nonnegative()),
    character_end_times_seconds: z.array(z.number().nonnegative()),
  }),
});

const failure = (status: number) =>
  new Response(null, { status, headers: { "cache-control": "no-store" } });

/** The guide and readback use the interview's NDJSON player. The agent hears the conversation directly. */
export const labSpeech = async (
  request: Request,
  keys: { LAB_ELEVENLABS_KEY?: string; LAB_MISTRAL_KEY?: string }
): Promise<Response> => {
  if (new URL(request.url).pathname !== speechPath) {
    return failure(404);
  }
  if (request.method !== "POST") {
    return failure(405);
  }
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    return failure(415);
  }
  const line = speechRequestSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (
    !line.success ||
    !line.data.interview ||
    !line.data.stream ||
    line.data.speaker !== "stephen"
  ) {
    return failure(400);
  }
  const key = keys.LAB_ELEVENLABS_KEY?.trim();
  if (key === undefined || key === "") {
    return failure(503);
  }
  const { text, language } = line.data;
  try {
    const response = await fetch(stephenUrl, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]),
      headers: { "content-type": "application/json", "xi-api-key": key },
      body: JSON.stringify({
        text: spokenOf(text, language),
        model_id: "eleven_v4",
        language_code: language,
        seed: 7,
        voice_settings: { stability: 0.7, similarity_boost: 0.8 },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return failure(502);
    }
    const spoken = spokenSchema.parse(await response.json());
    const words = alignedWordsOf(spoken.alignment);
    if (!words) {
      return failure(502);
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
  } catch {
    return failure(502);
  }
};
