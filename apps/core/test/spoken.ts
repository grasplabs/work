import { speechPath } from "@grasp-os/shared/voice";
import { env } from "cloudflare:workers";

import { keptLine } from "../src/speech-cache.ts";
import { speechModelOf, speechOf } from "../src/speech.ts";
import type { SpeechAudience } from "../src/speech.ts";
import { routed } from "./sign-in.ts";

// The interviewer's voice as the pages ask for it (GRA-1897): through the
// speech endpoint, one piece of text at a time (the interview page says a
// line a sentence at a time, the read-back as the sentences of its
// story), in Stephen's voice in English; and whether the voice's cache
// still keeps a piece, under the key the endpoint kept it by.

/** Asks for `text` to be said in someone's interview, as the interview page does. */
export const sayOnLink = async (
  { cookie, link }: { cookie: string; link?: string },
  text: string
): Promise<number> => {
  const response = await routed(speechPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      cookie,
    },
    body: JSON.stringify({
      text,
      language: "en",
      interview: link === undefined ? {} : { link },
    }),
  });
  await response.body?.cancel();
  return response.status;
};

/** Asks for `text` to be said for an admin signed in as `session`, as their onboarding does. */
export const sayForAdmin = async (
  session: string,
  text: string
): Promise<number> => {
  const response = await routed(speechPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: session,
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({ text, language: "en" }),
  });
  await response.body?.cancel();
  return response.status;
};

/**
 * Whether the voice's cache keeps `text` as the endpoint said it: on
 * someone's interview (`interview`), or for an admin (`onboarding`).
 */
export const stillKept = async (
  text: string,
  audience: SpeechAudience = "interview"
): Promise<boolean> =>
  (await keptLine(env, {
    text,
    spoken: text,
    voice: speechOf(audience).voices.stephen,
    model: speechModelOf(audience),
    language: "en",
  })) !== undefined;
