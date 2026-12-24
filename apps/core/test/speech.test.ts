import type { AuditEvent } from "@grasp-os/shared/audit";
import { maxDirectionChars, maxSpeechChars } from "@grasp-os/shared/voice";
import type { SpeechSynthesis } from "@grasp-os/shared/voice";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { models } from "../src/models.ts";
import { platformSpeech } from "../src/speech.ts";
import {
  secondsPerCharacter,
  speechBytesPerChar,
} from "./ai-providers-fake.ts";
import { allEvents } from "./audit-events.ts";
import { platformElevenLabsKey } from "./connect-providers.ts";
import { fakeProviderFor } from "./model-provider.ts";
import { spentMicros } from "./model-usage.ts";
import { carrying, keyPlaces, plan } from "./platform-providers.ts";
import { outcome, uniqueLetters } from "./sign-in.ts";

// Speech through the model gateway: one of its speech models
// (src/voice-models.ts), ElevenLabs's Eleven v4, says a line, judged by
// the deployment's rules, charged per character to Grasp's own key (never
// the organization's spend) and audited
// like any model call, through connect with Grasp's own key.
// ElevenLabs is the outside system: a fake behind connect's fetch
// (test/ai-providers-fake.ts), which says each character in 30 ms.
// Connect, the rules, the usage record and the audit log are real.

const speechModel = "elevenlabs/eleven_v4";
/** A text model, as an organization chooses one: no speech model. */
const textModel = "mistral/mistral-large-latest";

/** A voice of Grasp's at ElevenLabs, by its ID there. */
const voice = "3svOJAOhuPHXwQC2H5eq";

/** What a line of `characters` costs at Eleven v4's $0.08 a thousand: 80 micros each. */
const lineMicrosOf = (characters: number): number => characters * 80;

/** When the fake has said `characters` characters of a line, in whole ms. */
const ms = (characters: number): number =>
  Math.round(characters * secondsPerCharacter * 1000);

/** A line no other test says, so what reached the provider with it is this test's. */
const newLine = (): string => `Hello there, ${uniqueLetters()}.`;

const busy = { status: 429, headers: { "retry-after": "7" } };

/** What `promise` threw, or `undefined` if it didn't. */
const thrown = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
};

let monthsUsed = 0;

/** A month no other test counts spend in: from 2700, clear of other files. */
const newMonth = (): string => {
  monthsUsed += 1;
  return `${2700 + Math.floor(monthsUsed / 12)}-${String((monthsUsed % 12) + 1).padStart(2, "0")}`;
};

/** Core's env with model spend counted in a month of its own. */
const withRules = () => {
  const month = newMonth();
  const rulesEnv: Env = { ...env, SPEND_MONTH: month };
  return { rulesEnv, month };
};

/** A person no other test uses, so their audit events are this test's. */
const newPerson = () =>
  ({ type: "person", userId: `person-${crypto.randomUUID()}` }) as const;

/** One of Stephen's lines, said for `trigger`: in `speechModel`, unless the line names another. */
const stephen = (
  rulesEnv: Env,
  trigger: ReturnType<typeof newPerson>
): SpeechSynthesis => {
  const speech = platformSpeech(rulesEnv, {
    purpose: "onboarding.speech",
    trigger,
    work: { onboarding: true },
  });
  return {
    speak: async (line, signal) =>
      await speech.speak({ model: speechModel, ...line }, signal),
  };
};

/** The audit events triggered by `userId`, once `count` have arrived. */
const auditedFor = async (
  userId: string,
  count: number
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    return events.filter(
      ({ actor }) => actor.type === "person" && actor.userId === userId
    );
  };
  await vi.waitFor(
    async () => {
      await expect(mine()).resolves.toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await mine();
};

/**
 * Waits until Grasp's own key spent `micros` in `month`: a line is
 * recorded there after it is said, never to the organization's spend.
 */
const graspSpent = async (month: string, micros: number) => {
  await vi.waitFor(
    async () => {
      await expect(
        spentMicros(month, { credential: "platform" })
      ).resolves.toBe(micros);
    },
    { timeout: 5000, interval: 20 }
  );
};

/** A request's body, read as JSON. */
const jsonOf = (body: string): unknown => JSON.parse(body);

/** The requests that reached the provider with `line`, as JSON bodies. */
const sentWith = async (line: string) => {
  const carried = await carrying(line);
  return carried.map(({ host, path, body }) => ({
    host,
    path,
    body: jsonOf(body),
  }));
};

// A test waits up to 10 seconds for a line's audit events (`auditedFor`).
describe("speech through the model gateway", { timeout: 30_000 }, () => {
  it("says a line as audio, with its words timed as the provider aligned them, and names the line's language to it", async () => {
    const { rulesEnv } = withRules();
    const line = newLine();

    const speech = await stephen(rulesEnv, newPerson()).speak({
      text: line,
      voice,
      language: "en",
    });

    expect({ bytes: speech.audio.byteLength, mime: speech.mime }).toStrictEqual(
      { bytes: line.length * speechBytesPerChar, mime: "audio/mpeg" }
    );
    // Each word from its first character to its last, as the fake says
    // them: 30 ms a character, the spaces between them too.
    const [hello = "", there = ""] = line.split(" ");
    expect(speech.words).toStrictEqual([
      { text: hello, startMs: 0, endMs: ms(hello.length) },
      {
        text: there,
        startMs: ms(hello.length + 1),
        endMs: ms(hello.length + 1 + there.length),
      },
      {
        text: line.split(" ").at(-1),
        startMs: ms(hello.length + there.length + 2),
        endMs: ms(line.length),
      },
    ]);
    await expect(sentWith(line)).resolves.toStrictEqual([
      {
        host: "api.elevenlabs.io",
        // Kept by neither side.
        path: `/v1/text-to-speech/${voice}/with-timestamps?enable_logging=false&output_format=mp3_44100_128`,
        body: {
          text: line,
          model_id: "eleven_v4",
          language_code: "en",
          seed: 7,
          voice_settings: { stability: 0.7, similarity_boost: 0.8 },
        },
      },
    ]);
  });

  it("charges nothing for a line the provider refuses", async () => {
    const { rulesEnv, month } = withRules();
    const person = newPerson();
    const line = newLine();

    await expect(
      outcome(
        stephen(rulesEnv, person).speak({
          text: line,
          voice: "voice0000000000000000",
          language: "en",
        })
      )
    ).resolves.toBe("model.failed");
    // On record, so whatever it cost is counted by now.
    await auditedFor(person.userId, 1);
    await expect(spentMicros(month, { credential: "platform" })).resolves.toBe(
      0
    );
  });

  it("sends Grasp's key only from connect, once, to ElevenLabs alone, and never logs or hands it back", async () => {
    const lines: string[] = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const { rulesEnv } = withRules();
    const person = newPerson();
    const said = newLine();
    const refused = newLine();

    const speech = await stephen(rulesEnv, person).speak({
      text: said,
      voice,
      language: "nl",
    });
    await plan(platformElevenLabsKey, [busy, busy]);
    const failed = await thrown(
      stephen(rulesEnv, person).speak({
        text: refused,
        voice,
        language: "nl",
      })
    );

    const events = await auditedFor(person.userId, 2);
    await expect(keyPlaces(said, platformElevenLabsKey)).resolves.toStrictEqual(
      {
        hosts: ["api.elevenlabs.io"],
        headers: ["xi-api-key"],
        inBody: false,
        placeholder: false,
      }
    );
    const seen = JSON.stringify([speech.words, failed, String(failed), events]);
    expect({
      logged: lines.some((logged) => logged.includes("model.failed")),
      inLogs: lines.some((logged) => logged.includes(platformElevenLabsKey)),
      handedBack: seen.includes(platformElevenLabsKey),
    }).toStrictEqual({ logged: true, inLogs: false, handedBack: false });
  });

  it("charges the line's characters to Grasp's own key, never to the organization's spend, and audits it as a platform call", async () => {
    const { rulesEnv, month } = withRules();
    const person = newPerson();
    const line = newLine();
    const lineMicros = lineMicrosOf(line.length);

    await stephen(rulesEnv, person).speak({
      text: line,
      voice,
      language: "en",
      model: speechModel,
    });

    await graspSpent(month, lineMicros);
    await expect(spentMicros(month, { personId: person.userId })).resolves.toBe(
      0
    );
    const [event] = await auditedFor(person.userId, 1);
    expect(event).toMatchObject({
      action: "model.call",
      model: { provider: "elevenlabs", model: "eleven_v4" },
      cost: { amount: lineMicros / 1_000_000, currency: "USD" },
      detail: {
        purpose: "onboarding.speech",
        outcome: "answered",
        characters: line.length,
        transport: "connect",
        credential: "platform",
        region: "us",
      },
    });
    // Never the line itself.
    expect(JSON.stringify(event)).not.toContain(line);
  });

  it("refuses a model that isn't a speech model of the gateway's, and a speech model for a text call, sending nothing", async () => {
    // The organization chose a text model, which its text calls may use.
    const provider = await fakeProviderFor([textModel]);
    const { rulesEnv } = withRules();
    const line = newLine();
    const speak = async (model: string) =>
      await stephen(rulesEnv, newPerson()).speak({
        text: line,
        voice,
        language: "en",
        model,
      });

    // One the gateway doesn't offer, one of a provider that says no line
    // for Grasp, and a text model, which can't say a line.
    await expect(
      Promise.all(
        ["elevenlabs/eleven_v9", "mistral/voxtral-mini-tts-3-0", textModel].map(
          async (model) => await outcome(speak(model))
        )
      )
    ).resolves.toStrictEqual([
      "model.not_allowed",
      "model.not_allowed",
      "model.not_allowed",
    ]);
    // Nor can a speech model answer a text call.
    await expect(
      outcome(
        models(rulesEnv).call({
          model: speechModel,
          input: line,
          purpose: "onboarding.kickoff",
          trigger: newPerson(),
          work: { onboarding: true },
        })
      )
    ).resolves.toBe("model.not_allowed");
    await expect(carrying(line)).resolves.toStrictEqual([]);
    expect(provider.requests).toStrictEqual([]);
  });

  it("asks once more when the provider is busy, charging only the line it said", async () => {
    const { rulesEnv, month } = withRules();
    const person = newPerson();
    const line = newLine();
    await plan(platformElevenLabsKey, [
      { status: 429, body: { error: { type: "too_many_requests" } } },
    ]);

    const speech = await stephen(rulesEnv, person).speak({
      text: line,
      voice,
      language: "en",
    });

    expect(speech.words).toHaveLength(3);
    await expect(carrying(line)).resolves.toHaveLength(2);
    await graspSpent(month, lineMicrosOf(line.length));
    const [event] = await auditedFor(person.userId, 1);
    expect(event?.detail).toMatchObject({ outcome: "answered" });
  });

  it("gives up after asking once more, and says when to try again", async () => {
    const { rulesEnv } = withRules();
    const line = newLine();
    await plan(platformElevenLabsKey, [busy, busy]);

    await expect(
      stephen(rulesEnv, newPerson()).speak({
        text: line,
        voice,
        language: "en",
      })
    ).rejects.toMatchObject({
      code: "model.rate_limited",
      details: { retryAfterSeconds: 7 },
    });
    await expect(carrying(line)).resolves.toHaveLength(2);
  });

  it("refuses a line longer than one request may have said", async () => {
    const { rulesEnv } = withRules();
    const line = `${newLine()}${"a".repeat(maxSpeechChars + maxDirectionChars)}`;

    await expect(
      outcome(
        stephen(rulesEnv, newPerson()).speak({
          text: line,
          voice,
          language: "en",
        })
      )
    ).resolves.toBe("model.invalid_call");
    await expect(carrying(line)).resolves.toStrictEqual([]);
  });
});
