import { once } from "node:events";

import { maxSpeechChars, speechStreamMime } from "@grasp-os/shared/voice";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { labSpeech, speechLineOf } from "../src/speech.ts";

const key = "test";
const line = { interview: {}, language: "nl", text: "Hoi daar!", stream: true };
/** `body` as the Worker reads it. */
const lineOf = (body: unknown) => speechLineOf(JSON.stringify(body));
/** Says `body`, a line of Stephen's. */
const say = async (body: unknown, signal = new AbortController().signal) => {
  const asked = lineOf(body);
  if (asked === undefined) {
    throw new TypeError("Not a line of Stephen's");
  }
  return await labSpeech(asked, key, signal);
};

describe("lab speech", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes only a line of Stephen's in the interview's own terms", () => {
    const taken = [
      { ...line, text: "[laughs] Hi" },
      { ...line, text: "a".repeat(maxSpeechChars + 1) },
      { ...line, interview: undefined },
      { ...line, voice: "another" },
      { ...line, language: "invalid" },
      { ...line, speaker: "mark" },
    ].filter((body) => lineOf(body) !== undefined);

    expect(taken).toStrictEqual([]);
    expect(speechLineOf("{")).toBeUndefined();
    expect(lineOf(line)).toMatchObject(line);
  });

  it("asks the provider nothing without a key", async () => {
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", network);
    const asked = lineOf(line);
    const unavailable =
      asked &&
      (await labSpeech(asked, undefined, new AbortController().signal));

    expect(unavailable?.status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });

  it("says the guide in Stephen's voice and returns only the visible words with their timings", async () => {
    const text = "[Netherlands Dutch accent] Hoi daar!";
    const characters = text.split("");
    const network = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        audio_base64: "SUQz",
        alignment: {
          characters,
          character_start_times_seconds: characters.map(
            (_, index) => index / 100
          ),
          character_end_times_seconds: characters.map(
            (_, index) => (index + 1) / 100
          ),
        },
      })
    );
    vi.stubGlobal("fetch", network);
    const response = await say(line);
    const [url, options] = network.mock.calls[0] ?? [];
    expect({ url, ...options }).toMatchObject({
      url: "https://api.elevenlabs.io/v1/text-to-speech/3svOJAOhuPHXwQC2H5eq/with-timestamps?enable_logging=false&output_format=mp3_44100_128",
      method: "POST",
      redirect: "manual",
      headers: { "xi-api-key": key },
    });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    const body = options?.body;
    expect(JSON.parse(typeof body === "string" ? body : "")).toMatchObject({
      text,
      model_id: "eleven_v4",
      language_code: "nl",
    });
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "cache-control": "no-store",
      "content-type": speechStreamMime,
    });
    const stream = await response.text();
    expect(
      stream
        .trim()
        .split("\n")
        .map((event): unknown => JSON.parse(event))
    ).toStrictEqual([
      { audio: "SUQz" },
      {
        words: [
          { text: "Hoi", startMs: 270, endMs: 300 },
          { text: "daar!", startMs: 310, endMs: 360 },
        ],
      },
    ]);
  });

  it("rejects oversized audio and alignments even within the response budget", async () => {
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", network);
    const replies = [
      ["A".repeat(2_560_004), ["a"]],
      ["SUQz", Array.from({ length: maxSpeechChars * 2 + 1 }, () => "a")],
      ["SUQz", ["oversized"]],
    ] as const;
    for (const [audio, characters] of replies) {
      network.mockResolvedValueOnce(
        Response.json({
          audio_base64: audio,
          alignment: {
            characters,
            character_start_times_seconds: characters.map(() => 0),
            character_end_times_seconds: characters.map(() => 1),
          },
        })
      );
    }
    for (const response of await Promise.all(
      replies.map(async () => await say(line))
    )) {
      expect(response.status).toBe(502);
      expect(response.body).toBeNull();
    }
  });

  it("keeps provider errors, malformed replies and timeouts private", async () => {
    const network = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("private", { status: 429 }))
      .mockResolvedValueOnce(Response.json({ audio_base64: "private" }))
      .mockRejectedValueOnce(new Error("private"));
    vi.stubGlobal("fetch", network);
    for (const response of await Promise.all(
      Array.from({ length: 3 }, async () => await say(line))
    )) {
      expect(response.status).toBe(502);
      expect(response.body).toBeNull();
    }
  });

  it("cancels the provider request with the participant's", async () => {
    const network = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_, init) => {
        const signal = init?.signal;
        if (!signal) {
          throw new Error("No signal");
        }
        await once(signal, "abort");
        throw signal.reason;
      });
    vi.stubGlobal("fetch", network);
    const failures = vi.spyOn(console, "error").mockImplementation(() => {});
    const participant = new AbortController();
    const reply = say(line, participant.signal);
    participant.abort();
    await expect(reply).resolves.toMatchObject({ status: 502 });
    // The participant left: no provider failure to report.
    expect(failures).not.toHaveBeenCalled();
  });

  it("keeps an emoji of several code points as one aligned character", async () => {
    const text = "Hoi 👋🏽!";
    const characters = ["H", "o", "i", " ", "👋🏽", "!"];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          audio_base64: "SUQz",
          alignment: {
            characters,
            character_start_times_seconds: characters.map((_, i) => i / 100),
            character_end_times_seconds: characters.map(
              (_, i) => (i + 1) / 100
            ),
          },
        })
      )
    );
    const response = await say({ ...line, text });
    expect(response.status).toBe(200);
  });
});
