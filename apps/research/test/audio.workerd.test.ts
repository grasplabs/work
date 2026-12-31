import {
  randomToken,
  sha256HexOfBytes,
  toBase64,
} from "@grasp-os/shared/encoding";
import { labNoticeFor } from "@grasp-os/shared/interview-lab";
import { factRevision } from "@grasp-os/shared/interview-links";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import worker from "../src/index.ts";
import type { StudyInterview } from "../src/record.ts";
import { wave, join, upload, uploadHeaders } from "./audio.ts";
import {
  claim,
  manage,
  openVoice,
  origin,
  post,
  resetLab,
  setPreviousNotice,
  storedInterview,
  storeInterview,
  success,
} from "./interview.ts";

const labNotice = labNoticeFor(undefined, "benchmarked");
const optionalNotice = labNoticeFor(undefined, "optional");

const store = () => env.LAB.getByName("research");
const begin = async (record = true) => {
  const browser = await claim();
  await (record
    ? success(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
          record: true,
          training: true,
        })
      )
    : runInDurableObject(store(), (_, ctx) => {
        const previous = storedInterview(ctx, browser.id);
        if (!previous) {
          throw new Error("Missing interview");
        }
        previous.notice = optionalNotice;
        previous.state.consentAt = Date.now();
        storeInterview(ctx, previous);
      }));
  if (!record) {
    await success(
      await post(browser, "interview", {
        action: "agreeVoiceProcessing",
        input: 1,
      })
    );
  }
  return {
    ...browser,
    pass: record ? await join(browser) : randomToken(),
    clip: crypto.randomUUID(),
    at: Date.now(),
  };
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

// Interleave on the actual R2 operation, without suspending a Worker
// request on a promise owned by another request in the test runtime.
const eraseDuringTransfer = async (
  { id, pass }: Awaited<ReturnType<typeof begin>>,
  action: "withdraw" | "discardVoice"
) => {
  await runInDurableObject(store(), (instance, ctx) => {
    const session = storedInterview(ctx, id)?.session;
    if (session === null || session === undefined) {
      throw new Error("Missing session");
    }
    const erase = async () => {
      await instance.act(
        { id, session },
        action === "withdraw" ? { action } : { action, input: pass }
      );
    };
    Reflect.set(instance, "env", {
      ...env,
      RESEARCH_AUDIO: {
        get: async (key: string) => {
          const object = await env.RESEARCH_AUDIO.get(key);
          await erase();
          return object;
        },
        put: async (key: string, data: ArrayBuffer) => {
          await erase();
          return await env.RESEARCH_AUDIO.put(key, data);
        },
      },
    });
  });
};

const fact = {
  id: "f1",
  tag: "step",
  text: "Check orders",
  record: "Check orders",
} as const;
const progress = {
  person: "completed",
  told: true,
  mode: "talk",
  lines: [{ from: "person", text: fact.text }],
  facts: [fact],
  phase: "steps",
  wants: "end",
  startedAt: 100,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const fillRecording = async (id: string, count: number, duration: number) => {
  await runInDurableObject(store(), (_, ctx) => {
    ctx.storage.sql.exec(
      "WITH RECURSIVE clips(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM clips WHERE n<?) INSERT INTO audio_clips(object_key, interview_id, clip_id, status, duration_ms) SELECT n, ?, n, 'stored', ? FROM clips",
      count,
      id,
      duration
    );
  });
};

describe("Research recordings", () => {
  beforeEach(resetLab);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps the original opt-in choice when another tab attempts to change it", async () => {
    const browser = await begin(false);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingRequired: false,
      recordingConsent: false,
    });
    const stale = await post(browser, "interview", {
      action: "participate",
      input: optionalNotice,
      record: true,
    });
    expect(stale.ok).toBeFalsy();
    await stale.json();
    await expect(upload(browser)).resolves.toBe(403);
  });

  it("requires a bound bucket before accepting recording consent", async () => {
    const other = await claim();
    await bucket();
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
      training: true,
    });
    expect(refused.status).toBe(403);
    await refused.json();
    await expect(objects()).resolves.toBe(0);
  });

  it("refuses new calls and renewals if recording storage becomes unavailable", async () => {
    const browser = await begin();
    await bucket();
    const renewal = await post(browser, "interview", {
      action: "renewVoice",
      input: browser.pass,
    });
    await expect(renewal.json()).resolves.toMatchObject({
      code: "interview.voice_not_started",
    });
    await success(
      await post(browser, "interview", {
        action: "closeVoice",
        input: browser.pass,
      })
    );
    const joinAgain = await post(browser, "interview", openVoice);
    await expect(joinAgain.json()).resolves.toMatchObject({
      code: "interview.voice_not_started",
    });
    await success(await post(browser, "interview", { action: "delete" }));
  });

  it("keeps audio and transcript across a pause, then erases both on deletion", async () => {
    const browser = await begin();
    const { id, clip, pass } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    await success(
      await post(browser, "interview", { action: "closeVoice", input: pass })
    );
    await success(
      await post(browser, "interview", {
        action: "save",
        input: {
          version: 0,
          progress: { ...progress, person: "progress", wants: "answer" },
        },
      })
    );
    await expect(
      success(await post(browser, "interview", { action: "open" }))
    ).resolves.toMatchObject({
      progress: { lines: progress.lines },
    });
    await join(browser);
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "audio",
    });
    await success(await post(browser, "interview", { action: "delete" }));
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      type: "error",
    });
    await runDurableObjectAlarm(store());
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

  it("gives up on a body that stops arriving", async () => {
    const browser = await begin();
    // The Worker's own handler: its deadline runs on this test's clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const answered = worker.fetch(
      new Request(`${origin}/api/audio`, {
        method: "POST",
        headers: uploadHeaders(browser),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1));
          },
        }),
      }),
      env
    );
    await vi.waitUntil(() => vi.getTimerCount() > 0);
    await vi.advanceTimersByTimeAsync(30_000);

    const { status } = await answered;
    expect(status).toBe(408);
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

  it("rejects mono before reserving a required clip", async () => {
    const browser = await begin();
    await expect(upload(browser, wave(1))).resolves.toBe(400);
    await expect(objects()).resolves.toBe(0);
    await expect(upload(browser)).resolves.toBe(204);
  });

  it("refuses new mono clips even when recording is optional, but still plays an earlier one", async () => {
    const browser = await begin();
    const { id, clip } = browser;
    await runInDurableObject(store(), (_, ctx) => {
      const record = storedInterview(ctx, id);
      if (!record) {
        throw new Error("Missing interview");
      }
      record.notice = optionalNotice;
      if (record.configuration) {
        record.configuration.trainingAllowed = false;
      }
      storeInterview(ctx, record);
    });
    await expect(upload(browser, wave(1))).resolves.toBe(400);
    await expect(objects()).resolves.toBe(0);
    // A clip from before the recorder went stereo.
    const mono = wave(1);
    const key = crypto.randomUUID();
    await env.RESEARCH_AUDIO.put(key, mono);
    const sha256 = await sha256HexOfBytes(mono.buffer);
    await runInDurableObject(store(), (_, ctx) => {
      ctx.storage.sql.exec(
        "INSERT INTO audio_clips (object_key, interview_id, clip_id, attempt, status, channels, duration_ms, size_bytes, sha256, recorded_at) VALUES (?, ?, ?, 1, 'stored', 1, 100, ?, ?, ?)",
        key,
        id,
        clip,
        mono.byteLength,
        sha256,
        Date.now()
      );
    });
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      base64: toBase64(mono),
    });
  });

  it("deduplicates identical retries and rejects conflicting bytes", async () => {
    const browser = await begin();
    await expect(upload(browser)).resolves.toBe(204);
    await expect(upload(browser)).resolves.toBe(204);
    await expect(upload(browser, wave(2, 1599))).resolves.toBe(409);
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
        recordingRequired: true,
        recordedMs: 100,
        configuration: { recordingEnabled: true, trainingAllowed: true },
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
    // Back on the link, the page knows audio of the interview is kept already.
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      recordingConsent: true,
      recorded: true,
    });
  });

  it("records one playback per staff member and interview each quarter hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    const { id, clip } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    const playbacks = async () => {
      const result = await manage({ action: "read", id });
      if (result.type !== "detail") {
        throw new Error("Missing interview");
      }
      return result.interview.access.filter(({ action }) => action === "audio")
        .length;
    };
    const play = async () => await manage({ action: "audio", id, clip });
    await play();
    await play();
    await play();
    await expect(playbacks()).resolves.toBe(1);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await play();
    await expect(playbacks()).resolves.toBe(2);
    // Reading the interview in between leaves the listening session open.
    await manage({ action: "read", id });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await play();
    await expect(playbacks()).resolves.toBe(2);
  });

  it("refuses an older tab that promised optional recording could stop without ending participation", async () => {
    const browser = await begin();
    await runInDurableObject(store(), (_, ctx) => {
      const previous = storedInterview(ctx, browser.id);
      if (!previous) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, {
        ...previous,
        notice: optionalNotice,
        voiceProcessingConsentAt: Date.now(),
      });
    });
    // Even when the removal request never arrives, the old tab cannot continue.
    const rejected = await Promise.all(
      [
        { action: "renewVoice", input: browser.pass },
        openVoice,
        { action: "save", input: { version: 0, progress } },
      ].map(async (command) => {
        const response = await post(browser, "interview", command);
        return await response.json();
      })
    );
    expect(rejected).toMatchObject([
      { code: "interview.voice_not_started" },
      { code: "interview.notice_changed" },
      { code: "interview.notice_changed" },
    ]);
    const answer = await post(browser, "interview", {
      action: "removeRecording",
    });
    await expect(answer.json()).resolves.toMatchObject({
      code: "interview.notice_changed",
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      recordingConsent: true,
      recordingRequired: false,
    });
    await expect(
      success(
        await post(browser, "interview", { ...openVoice, recordingProtocol: 2 })
      )
    ).resolves.toHaveProperty("pass");
  });

  it("preserves earlier optional consent and recordings on resume", async () => {
    const browser = await begin();
    const { id, clip } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    await runInDurableObject(store(), (_, ctx) => {
      const previous = storedInterview(ctx, id);
      if (!previous) {
        throw new Error("Missing interview");
      }
      if (previous.configuration) {
        previous.configuration.trainingAllowed = false;
      }
      storeInterview(ctx, { ...previous, notice: optionalNotice });
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingRequired: false,
      recordingConsent: true,
    });
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: optionalNotice,
        record: true,
      })
    );
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "audio",
    });
    await success(
      await post(browser, "interview", {
        action: "removeRecording",
        endInterview: true,
      })
    );
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      recordingConsent: false,
      recordingRequired: true,
    });
    const rejected = await Promise.all(
      [
        openVoice,
        { action: "renewVoice", input: browser.pass },
        { action: "save", input: { version: 0, progress } },
      ].map(async (command) => {
        const response = await post(browser, "interview", command);
        return await response.json();
      })
    );
    expect(rejected).toMatchObject([
      { code: "interview.voice_not_started" },
      { code: "interview.voice_not_started" },
      { code: "interview.withdrawn" },
    ]);
  });

  it.each([{}, { record: false }, { record: true, input: optionalNotice }])(
    "requires explicit consent to the new notice for %j",
    async (choice) => {
      const browser = await claim();
      const response = await post(browser, "interview", {
        action: "participate",
        input: labNotice,
        ...choice,
      });
      expect(response.ok).toBeFalsy();
      await response.json();
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({
        participating: false,
        recordingRequired: true,
        recordingConsent: false,
      });
    }
  );

  it("refuses a stale audio-only request without losing any data under current terms", async () => {
    const browser = await begin();
    await upload(browser);
    const response = await post(browser, "interview", {
      action: "removeRecording",
    });
    await expect(response.json()).resolves.toMatchObject({
      code: "interview.notice_changed",
    });
    await expect(
      manage({ action: "audio", id: browser.id, clip: browser.clip })
    ).resolves.toMatchObject({ type: "audio" });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ recordingConsent: true, recorded: true });
  });

  it("preserves earlier audio erasure on revoked links without reopening the interview", async () => {
    const browser = await begin();
    await upload(browser);
    await setPreviousNotice(browser, 16);
    await manage({ action: "revoke", id: browser.id });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ revoked: true, separateAudioDeletion: true });
    await success(
      await post(browser, "interview", { action: "removeRecording" })
    );
    await expect(
      manage({ action: "audio", id: browser.id, clip: browser.clip })
    ).resolves.toMatchObject({ type: "error" });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.not.toHaveProperty("separateAudioDeletion");
    const refused = await post(browser, "interview", openVoice);
    expect(refused.ok).toBeFalsy();
    await refused.json();
    await success(await post(browser, "interview", { action: "delete" }));
  });

  it("erases the audio and keeps the interview and original receipt", async () => {
    const browser = await begin();
    await setPreviousNotice(browser, 16);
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
      recorded: false,
    });
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: {
        configuration: { recordingEnabled: true },
        status: "started",
      },
    });
    await Promise.all(
      [
        openVoice,
        { action: "renewVoice", input: browser.pass },
        { action: "participate", input: labNotice, record: true },
      ].map(async (request) => {
        const response = await post(browser, "interview", request);
        expect(response.ok).toBeFalsy();
        await response.json();
      })
    );
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });

  it("blocks speech and completion after required recording removal but allows deletion", async () => {
    const browser = await begin();
    await setPreviousNotice(browser, 16);
    await success(
      await post(browser, "interview", { action: "removeRecording" })
    );
    const speech = await post(browser, "speech", {
      interview: {},
      language: "en",
      text: "Hi",
      stream: true,
    });
    expect(speech.status).toBe(403);
    await speech.arrayBuffer();
    const completion = await post(browser, "interview", {
      action: "save",
      input: { version: 0, progress },
    });
    await expect(completion.json()).resolves.toMatchObject({
      code: "interview.withdrawn",
    });
    const revision = await factRevision(fact);
    const refused = await Promise.all(
      [
        { action: "approve", input: [{ id: fact.id, revision }] },
        { action: "giveFeedback", input: "Great" },
      ].map(async (request) => {
        const response = await post(browser, "interview", request);
        return await response.json();
      })
    );
    expect(refused).toMatchObject([
      { code: "interview.withdrawn" },
      { code: "interview.withdrawn" },
    ]);
    await expect(
      success(await post(browser, "interview", { action: "delete" }))
    ).resolves.toMatchObject({ deleted: true });
  });

  it("does not turn a historical optional audio removal into withdrawal", async () => {
    const browser = await begin();
    await runInDurableObject(store(), (_, ctx) => {
      const previous = storedInterview(ctx, browser.id);
      if (!previous?.configuration) {
        throw new Error("Missing interview configuration");
      }
      previous.configuration.trainingAllowed = false;
      previous.configuration.recordingEnabled = true;
      previous.notice = optionalNotice;
      previous.recordingConsent = undefined;
      storeInterview(ctx, previous);
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingRequired: false,
      recordingConsent: false,
    });
    await expect(
      success(
        await post(browser, "interview", {
          action: "giveFeedback",
          input: "Great",
        })
      )
    ).resolves.toMatchObject({ feedback: "Great" });
  });

  it("preserves an earlier agreement to participate without recording", async () => {
    const browser = await begin(false);
    await success(
      await post(browser, "interview", { action: "removeRecording" })
    );
    await expect(
      success(
        await post(browser, "interview", {
          action: "giveFeedback",
          input: "Great",
        })
      )
    ).resolves.toMatchObject({ feedback: "Great" });
  });

  it("keeps a call exclusive through uploads and heartbeats until the hard deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    const renew = async () =>
      await post(browser, "interview", {
        action: "renewVoice",
        input: browser.pass,
      });
    vi.setSystemTime(browser.at + 120_000);
    await expect(upload(browser)).resolves.toBe(204);
    const keepAlive = async (elapsed: number): Promise<void> => {
      vi.setSystemTime(browser.at + elapsed);
      await success(await renew());
      if (elapsed + 120_000 < 3_600_000) {
        await keepAlive(elapsed + 120_000);
      }
    };
    await keepAlive(240_000);
    vi.setSystemTime(browser.at + 3_599_999);
    const secondTab = await post(browser, "interview", openVoice);
    await expect(secondTab.json()).resolves.toMatchObject({
      code: "interview.voice_elsewhere",
    });
    const last = { ...browser, clip: crypto.randomUUID(), at: Date.now() };
    await expect(upload(last)).resolves.toBe(204);
    vi.setSystemTime(browser.at + 3_600_000);
    const expired = await renew();
    await expect(expired.json()).resolves.toMatchObject({
      code: "interview.voice_not_started",
    });
    await success(
      await post(browser, "interview", {
        action: "closeVoice",
        input: browser.pass,
      })
    );
    await expect(upload({ ...last, clip: crypto.randomUUID() })).resolves.toBe(
      403
    );
    await join(browser);
  });

  it("prevents a new call under an earlier agreement without recording", async () => {
    const browser = await begin(false);
    const response = await post(browser, "interview", openVoice);
    await expect(response.json()).resolves.toMatchObject({
      code: "interview.voice_not_started",
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      voiceLimitReached: true,
      recordingConsent: false,
    });
  });

  it("renews a call and releases it after a silent exit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    vi.setSystemTime(browser.at + 130_000);
    await success(
      await post(browser, "interview", {
        action: "renewVoice",
        input: browser.pass,
      })
    );
    vi.setSystemTime(browser.at + 200_000);
    const secondTab = await post(browser, "interview", openVoice);
    await expect(secondTab.json()).resolves.toMatchObject({
      code: "interview.voice_elsewhere",
    });
    vi.setSystemTime(browser.at + 280_000);
    await expect(join(browser)).resolves.not.toBe(browser.pass);
  });

  it("cannot revive an abandoned recording by uploading or closing it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin();
    vi.setSystemTime(browser.at + 150_000);
    await expect(upload(browser)).resolves.toBe(403);
    await success(
      await post(browser, "interview", {
        action: "closeVoice",
        input: browser.pass,
      })
    );
    await expect(upload(browser)).resolves.toBe(403);
  });

  it("preserves completed writes during approval and rating hashes", async () => {
    const browser = await begin();
    await expect(upload(browser)).resolves.toBe(204);
    await success(
      await post(browser, "interview", {
        action: "save",
        input: { version: 0, progress },
      })
    );
    const revision = await factRevision(fact);
    await runInDurableObject(store(), async (instance, ctx) => {
      const read = () => {
        const record = storedInterview(ctx, browser.id);
        if (!record) {
          throw new Error("Missing interview");
        }
        return record;
      };
      const { session } = read();
      if (session === null) {
        throw new Error("Missing session");
      }
      const who = { id: browser.id, session };
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      // Complete another writer at the exact await inside each mutation.
      const duringHash = (changes: Partial<StudyInterview>) => {
        vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(
          async (algorithm, data) => {
            storeInterview(ctx, { ...read(), ...changes });
            return await digest(algorithm, data);
          }
        );
      };
      duringHash({ recordedMs: 100, delivery: "sent" });
      await expect(
        instance.act(who, {
          action: "approve",
          input: [{ id: fact.id, revision }],
        })
      ).resolves.toMatchObject({ approved: true });
      expect(read()).toMatchObject({ recordedMs: 100, delivery: "sent" });
      duringHash({
        voice: null,
        recordedMs: 200,
        reviewStatus: "ready",
        grader: "test-grader",
      });
      await expect(
        instance.act(who, {
          action: "save",
          input: { version: 1, progress: { ...progress, rating: 4 } },
        })
      ).resolves.toMatchObject({ saved: true });
      expect(read()).toMatchObject({
        recordedMs: 200,
        voice: null,
        reviewStatus: "ready",
        grader: "test-grader",
        state: { progress: { rating: 4, facts: [{ agreed: true }] } },
      });
    });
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
    await expect(upload(browser)).resolves.toBe(204);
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

  it("keeps a completed optional interview until the first clip of an addition is saved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = await begin(false);
    await success(
      await post(browser, "interview", {
        action: "save",
        input: { version: 0, progress },
      })
    );
    // Older optional recording terms allowed completion before the first upload.
    await runInDurableObject(store(), (_, ctx) => {
      const record = storedInterview(ctx, browser.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, {
        ...record,
        recordingConsent: Date.now(),
        voiceStarts: 7,
        voice: null,
      });
    });
    const pass = await join(browser);
    const add = async () =>
      await post(browser, "interview", {
        action: "save",
        recordingProtocol: 2,
        input: {
          version: 1,
          progress: {
            ...progress,
            person: "progress",
            adding: true,
            wants: "answer",
          },
        },
      });
    const pending = await add();
    await expect(pending.json()).resolves.toMatchObject({
      code: "interview.voice_closing",
    });
    await success(
      await post(browser, "interview", { action: "closeVoice", input: pass })
    );
    vi.setSystemTime(Date.now() + 61_000);
    await expect(success(await add())).resolves.toMatchObject({
      saved: false,
      version: 1,
      progress: { person: "completed" },
    });
    // The original result is still available to rate.
    await expect(
      success(
        await post(browser, "interview", {
          action: "save",
          recordingProtocol: 2,
          input: { version: 1, progress: { ...progress, rating: 4 } },
        })
      )
    ).resolves.toMatchObject({ saved: true, version: 2 });
  });

  it("keeps a delayed first addition save after the last call has already closed", async () => {
    const browser = await begin();
    await upload(browser);
    await success(
      await post(browser, "interview", {
        action: "save",
        input: { version: 0, progress },
      })
    );
    await runInDurableObject(store(), (_, ctx) => {
      const record = storedInterview(ctx, browser.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, { ...record, voice: null, voiceStarts: 7 });
    });
    const pass = await join(browser);
    await expect(
      upload({ ...browser, pass, clip: crypto.randomUUID() })
    ).resolves.toBe(204);
    await success(
      await post(browser, "interview", { action: "closeVoice", input: pass })
    );
    const lines = [
      ...progress.lines,
      { from: "person", text: "And I check the totals." },
    ];
    await expect(
      success(
        await post(browser, "interview", {
          action: "save",
          input: {
            version: 1,
            progress: {
              ...progress,
              person: "incomplete",
              adding: true,
              addedAt: progress.lines.length,
              wants: "answer",
              lines,
            },
          },
        })
      )
    ).resolves.toMatchObject({ saved: true, version: 2 });
    await expect(
      success(await post(browser, "interview", { action: "open" }))
    ).resolves.toMatchObject({ progress: { lines } });
  });

  it.each(["recording", "starts"])(
    "keeps a completed result available for rating at the %s limit",
    async (limit) => {
      const browser = await begin();
      await expect(upload(browser)).resolves.toBe(204);
      await success(
        await post(browser, "interview", {
          action: "save",
          input: { version: 0, progress },
        })
      );
      await (limit === "recording"
        ? fillRecording(browser.id, 719, 1)
        : runInDurableObject(store(), (_, ctx) => {
            const record = storedInterview(ctx, browser.id);
            if (!record) {
              throw new Error("Missing interview");
            }
            storeInterview(ctx, { ...record, voice: null, voiceStarts: 8 });
          }));
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject(
        limit === "recording"
          ? { recordingFull: true }
          : { voiceLimitReached: true }
      );
      const add = await post(browser, "interview", {
        action: "save",
        input: {
          version: 1,
          progress: {
            ...progress,
            person: "progress",
            adding: true,
            wants: "answer",
          },
        },
      });
      await expect(success(add)).resolves.toMatchObject({
        saved: false,
        version: 1,
        progress: { person: "completed" },
      });
      await expect(
        success(
          await post(browser, "interview", {
            action: "save",
            input: { version: 1, progress: { ...progress, rating: 4 } },
          })
        )
      ).resolves.toMatchObject({ saved: true });
      await expect(
        success(await post(browser, "interview", { action: "open" }))
      ).resolves.toMatchObject({
        progress: { person: "completed", rating: 4 },
      });
    }
  );

  it.each([
    { count: 720, duration: 1 },
    { count: 360, duration: 10_000 },
    { count: 360, duration: 9999 },
  ])(
    "enforces the limit after $count clips of $duration ms",
    async ({ count, duration }) => {
      const browser = await begin();
      await fillRecording(browser.id, count, duration);
      await expect(upload(browser, wave(2, 160_000))).resolves.toBe(422);
      const renewal = await post(browser, "interview", {
        action: "renewVoice",
        input: browser.pass,
      });
      await expect(renewal.json()).resolves.toMatchObject({
        code: "interview.voice_not_started",
      });
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({ recordingFull: true });
      await success(
        await post(browser, "interview", {
          action: "closeVoice",
          input: browser.pass,
        })
      );
      const resume = await post(browser, "interview", openVoice);
      await expect(resume.json()).resolves.toMatchObject({
        code: "interview.voice_limit_reached",
      });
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
    await expect(upload(browser)).resolves.toBe(500);
    await expect(objects()).resolves.toBe(1);
    vi.setSystemTime(Date.now() + 120_000);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
    await expect(upload(browser)).resolves.toBe(204);
  });

  it("discards only the returning call even when close arrives first", async () => {
    const browser = await begin();
    const { id, clip } = browser;
    await upload(browser);
    const close = async (input: string) =>
      await success(
        await post(browser, "interview", { action: "closeVoice", input })
      );
    await close(browser.pass);
    const pass = await join(browser);
    const returning = { ...browser, pass, clip: crypto.randomUUID() };
    await expect(upload(returning)).resolves.toBe(204);
    await close(pass);
    await expect(
      upload({ ...returning, clip: crypto.randomUUID() })
    ).resolves.toBe(204);
    await success(
      await post(browser, "interview", { action: "discardVoice", input: pass })
    );
    await runDurableObjectAlarm(store());
    await expect(upload(returning)).resolves.toBe(403);
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: { recordedMs: 100, recording: { clips: [{ id: clip }] } },
    });
    await expect(objects()).resolves.toBe(1);
  });

  it("requires the current session and leaves a new call alone on retry", async () => {
    const browser = await begin();
    const discard = { action: "discardVoice", input: browser.pass };
    const other = { ...browser, cookie: `__Host-lab=${randomToken()}` };
    const refused = await post(other, "interview", discard);
    expect(refused.ok).toBeFalsy();
    await refused.json();
    await success(
      await post(browser, "interview", {
        action: "renewVoice",
        input: browser.pass,
      })
    );
    await success(await post(browser, "interview", discard));
    await success(
      await post(browser, "interview", {
        action: "closeVoice",
        input: browser.pass,
      })
    );
    const next = { ...browser, pass: await join(browser) };
    await expect(upload(next)).resolves.toBe(204);
    await expect(
      success(await post(browser, "interview", discard))
    ).resolves.toBeNull();
    await expect(upload({ ...next, clip: crypto.randomUUID() })).resolves.toBe(
      204
    );
  });

  it("stops playback when the call is discarded during a read", async () => {
    const browser = await begin();
    const { id, clip } = browser;
    await expect(upload(browser)).resolves.toBe(204);
    await eraseDuringTransfer(browser, "discardVoice");
    await expect(manage({ action: "audio", id, clip })).resolves.toMatchObject({
      type: "error",
    });
    await bucket(env.RESEARCH_AUDIO);
    await runDurableObjectAlarm(store());
    await expect(objects()).resolves.toBe(0);
  });

  it.each(["withdraw", "discardVoice"] as const)(
    "makes %s win against an in-flight write",
    async (action) => {
      const browser = await begin();
      await eraseDuringTransfer(browser, action);
      await expect(upload(browser)).resolves.toBe(403);
      await bucket(env.RESEARCH_AUDIO);
      await expect(objects()).resolves.toBe(1);
      await runDurableObjectAlarm(store());
      await expect(objects()).resolves.toBe(0);
    }
  );
});
