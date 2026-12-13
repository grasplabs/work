import { randomToken, toBase64 } from "@grasp-os/shared/encoding";
import { labNotice } from "@grasp-os/shared/interview-lab";
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  claim,
  manage,
  openVoice,
  origin,
  post,
  providerResponse,
  success,
} from "./interview.ts";
import type { Browser } from "./interview.ts";

const store = () => env.LAB.getByName("research");
const wave = (channels = 2, samples = 1600) => {
  const data = channels * 2 * samples;
  const buffer = new Uint8Array(44 + data);
  const header = new DataView(buffer.buffer);
  const encoder = new TextEncoder();
  buffer.set(encoder.encode("RIFF"));
  header.setUint32(4, 36 + data, true);
  buffer.set(encoder.encode("WAVEfmt "), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, 16_000, true);
  header.setUint32(28, 32_000 * channels, true);
  header.setUint16(32, 2 * channels, true);
  header.setUint16(34, 16, true);
  buffer.set(encoder.encode("data"), 36);
  header.setUint32(40, data, true);
  return buffer;
};
const join = async (browser: Browser) => {
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    providerResponse({
      token: "test-conversation",
      conversation_id: "conv_test",
    })
  );
  return z
    .object({ pass: z.string() })
    .parse(await success(await post(browser, "interview", openVoice))).pass;
};
const begin = async (record = true) => {
  const browser = await claim();
  await success(
    await post(browser, "interview", {
      action: "participate",
      input: labNotice,
      record,
    })
  );
  return {
    ...browser,
    pass: await join(browser),
    clip: crypto.randomUUID(),
    at: Date.now(),
  };
};
const upload = async (
  { id, cookie, pass, clip, at }: Awaited<ReturnType<typeof begin>>,
  body: BodyInit = wave(),
  extra: Record<string, string> = {}
) => {
  const response = await exports.default.fetch(`${origin}/api/audio`, {
    method: "POST",
    headers: {
      origin,
      cookie,
      "x-interview-id": id,
      "x-voice-pass": pass,
      "x-clip-id": clip,
      "x-clip-time": String(at),
      "content-type": "audio/wav",
      ...extra,
    },
    body,
  });
  expect(response.headers.get("cache-control")).toContain("no-store");
  return response.status;
};
const objects = async () => {
  const result = await env.RESEARCH_AUDIO.list();
  return result.objects.length;
};
const bucket = async (binding?: unknown) => {
  await runInDurableObject(store(), (instance) => {
    Reflect.set(instance, "env", { ...env, RESEARCH_AUDIO: binding });
  });
};
describe("Research recordings", () => {
  beforeEach(reset);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps the original opt-in choice when another tab attempts to change it", async () => {
    const browser = await begin(false);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ participating: true, recordingConsent: false });
    const stale = await post(browser, "interview", {
      action: "participate",
      input: labNotice,
      record: true,
    });
    expect(stale.ok).toBeFalsy();
    await expect(upload(browser)).resolves.toBe(403);
  });

  it("requires a bound bucket before accepting recording consent", async () => {
    await bucket();
    const other = await claim();
    await expect(
      success(await post(other, "session", {}))
    ).resolves.toMatchObject({
      recordingAvailable: false,
      recordingConsent: false,
    });
    const refused = await post(other, "interview", {
      action: "participate",
      input: labNotice,
      record: true,
    });
    expect(refused.status).toBe(403);
    await expect(objects()).resolves.toBe(0);
  });

  it("binds uploads to the origin, browser and voice pass", async () => {
    const browser = await begin();
    await expect(upload({ ...browser, pass: randomToken() })).resolves.toBe(
      403
    );
    await expect(
      upload({ ...browser, cookie: `__Host-lab=${randomToken()}` })
    ).resolves.toBe(403);
    await expect(
      upload(browser, wave(), { origin: "https://other.test" })
    ).resolves.toBe(403);
    await expect(
      upload(browser, wave(), { "content-type": "application/json" })
    ).resolves.toBe(403);
  });

  it("bounds both declared and streaming bodies", async () => {
    const browser = await begin();
    await expect(upload(browser, wave(1, 160_001))).resolves.toBe(400);
    await expect(upload(browser, wave(2, 160_001))).resolves.toBe(413);
    await expect(
      upload(
        browser,
        new ReadableStream({
          start(controller) {
            controller.enqueue(wave(2, 160_000));
            controller.enqueue(new Uint8Array(1));
            controller.close();
          },
        })
      )
    ).resolves.toBe(413);
  });

  it("validates every byte of the canonical PCM header", async () => {
    const browser = await begin();
    const broken = Array.from({ length: 44 }, async (_, index) => {
      const data = wave();
      data[index] = 255;
      return await upload(browser, data);
    });
    expect(new Set(await Promise.all(broken))).toStrictEqual(new Set([400]));
    await expect(objects()).resolves.toBe(0);
    await expect(upload(browser, wave(2, 160_000))).resolves.toBe(204);
  });

  it("deduplicates identical retries and rejects conflicting bytes", async () => {
    const browser = await begin();
    await expect(upload(browser)).resolves.toBe(204);
    await expect(upload(browser)).resolves.toBe(204);
    await expect(upload(browser, wave(1))).resolves.toBe(409);
    await expect(objects()).resolves.toBe(1);
  });

  it("audits private playback and displays the consent receipt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    const { id, clip } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    await expect(manage({ action: "audio", id, clip })).resolves.toStrictEqual({
      type: "audio",
      base64: toBase64(wave()),
    });
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: {
        recordedMs: 100,
        configuration: { recordingEnabled: true, trainingAllowed: false },
        access: [{ action: "read" }, { action: "audio" }, { action: "create" }],
        recording: {
          consentedAt: browser.at,
          clips: [
            {
              id: clip,
              channels: 2,
              durationMs: 100,
              bytes: 6444,
              at: browser.at,
            },
          ],
        },
      },
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      recordingConsent: true,
    });
  });

  it("erases the audio and keeps the interview and original receipt", async () => {
    const browser = await begin();
    const { id, clip } = browser;
    await upload(browser);
    await success(
      await post(browser, "interview", { action: "removeRecording" })
    );
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "error",
    });
    await expect(upload(browser)).resolves.toBe(403);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      recordingConsent: false,
    });
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: {
        configuration: { recordingEnabled: true },
        status: "started",
      },
    });
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });

  it("limits final clips to the latest pass and the first minute after closing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    vi.setSystemTime(browser.at + 120_000);
    await success(
      await post(browser, "interview", {
        action: "closeVoice",
        input: browser.pass,
      })
    );
    await expect(upload(browser, wave(1))).resolves.toBe(204);
    const pass = await join(browser);
    await expect(upload(browser)).resolves.toBe(403);
    await success(
      await post(browser, "interview", { action: "closeVoice", input: pass })
    );
    vi.setSystemTime(Date.now() + 60_000);
    await expect(
      upload({ ...browser, pass, clip: crypto.randomUUID() })
    ).resolves.toBe(403);
  });

  it("denies playback at expiry before the alarm and retries failed object removal", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    const { id, clip } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    const { expiresAt } = z
      .object({ expiresAt: z.number() })
      .parse(await success(await post(browser, "session", {})));
    await bucket({
      get: async (key: string) => {
        const object = await env.RESEARCH_AUDIO.get(key);
        vi.setSystemTime(expiresAt);
        return object;
      },
    });
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "error",
    });
    await bucket(env.RESEARCH_AUDIO);
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "error",
    });
    await bucket({
      delete: () => {
        throw new Error("unavailable");
      },
    });
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(1);
    await bucket(env.RESEARCH_AUDIO);
    vi.setSystemTime(expiresAt + 120_000);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });

  it("cleans up an uncertain put without deleting a successful retry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    await bucket({
      put: async (key: string, data: ArrayBuffer) => {
        await env.RESEARCH_AUDIO.put(key, data);
        throw new Error("lost acknowledgement");
      },
    });
    await expect(upload(browser)).resolves.toBe(503);
    await bucket(env.RESEARCH_AUDIO);
    await expect(upload(browser)).resolves.toBe(204);
    await expect(objects()).resolves.toBe(2);
    vi.setSystemTime(Date.now() + 120_000);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(1);
    await expect(
      manage({ action: "audio", id: browser.id, clip: browser.clip })
    ).resolves.toMatchObject({ type: "audio" });
  });

  it.each([
    { count: 720, duration: 1 },
    { count: 360, duration: 10_000 },
  ])(
    "enforces the limit after $count clips of $duration ms",
    async ({ count, duration }) => {
      const browser = await begin();
      await runInDurableObject(store(), (_, ctx) => {
        ctx.storage.sql.exec(
          "WITH RECURSIVE clips(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM clips WHERE n<?) INSERT INTO audio(key,interview,id,durationMs) SELECT n,?,n,? FROM clips",
          count,
          browser.id,
          duration
        );
      });
      await expect(upload(browser)).resolves.toBe(429);
      await expect(objects()).resolves.toBe(0);
    }
  );

  it("stops uploads on revocation and erases stored clips on staff deletion", async () => {
    const browser = await begin();
    const { id } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    await expect(manage({ action: "revoke", id })).resolves.toMatchObject({
      type: "done",
    });
    await expect(
      upload({ ...browser, clip: crypto.randomUUID() })
    ).resolves.toBe(403);
    await expect(manage({ action: "delete", id })).resolves.toMatchObject({
      type: "done",
    });
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });

  it("sweeps the pending object after the store dies between put and commit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    await runInDurableObject(store(), (instance, state) => {
      Reflect.set(instance, "env", {
        ...env,
        RESEARCH_AUDIO: {
          put: async (key: string, data: ArrayBuffer) => {
            await env.RESEARCH_AUDIO.put(key, data);
            state.abort("Simulated interruption after R2 write");
          },
        },
      });
    });
    await expect(upload(browser)).resolves.toBe(503);
    await expect(objects()).resolves.toBe(1);
    vi.setSystemTime(Date.now() + 120_000);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
    await expect(upload(browser)).resolves.toBe(204);
  });

  it("makes withdrawal win against an in-flight write", async () => {
    const browser = await begin();
    const started = Promise.withResolvers<boolean>();
    const resume = Promise.withResolvers<boolean>();
    await bucket({
      put: async (key: string, data: ArrayBuffer) => {
        started.resolve(true);
        await resume.promise;
        return await env.RESEARCH_AUDIO.put(key, data);
      },
      delete: async (keys: string[]) => {
        await env.RESEARCH_AUDIO.delete(keys);
      },
    });
    const pending = upload(browser);
    await started.promise;
    try {
      await success(await post(browser, "interview", { action: "withdraw" }));
    } finally {
      resume.resolve(true);
    }
    await expect(pending).resolves.toBe(403);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });
});
