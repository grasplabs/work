import type { VoiceOpen } from "@grasp-os/shared/interview-voice";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ClipRefusedError } from "../../web/src/interview/research-clip.ts";
import {
  beginResearchMetrics,
  clearResearchMetrics,
} from "../../web/src/interview/research-metrics.ts";
import { enroll, labTransport, voiceRenewMs } from "./transport.ts";

// Each request must have its own consumable response body.
const reply = async () => await Promise.resolve(Response.json({}));

const setup = () => {
  const page = new EventTarget();
  const document = { visibilityState: "visible" };
  const request = vi.fn<typeof fetch>(reply);
  const lost = vi.fn<(pass: string) => void>();
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", document);
  vi.stubGlobal("fetch", request);
  return { page, document, request, lost, ...labTransport("test", lost) };
};

const voiceOpen: VoiceOpen = {
  event: "start",
  locale: "en",
  facts: [],
  phase: "open",
  minutes: 0,
};

/** The Worker's answer to opening a live call on `pass`. */
const joined = (pass: string) =>
  Response.json({
    pass,
    conversationToken: "token",
    location: "us",
    context: "",
  });

const bodiesOf = (request: ReturnType<typeof setup>["request"]) =>
  request.mock.calls.map(([, options]) => options?.body);

const renewal = (pass: string) =>
  JSON.stringify({ action: "renewVoice", input: pass, recordingProtocol: 2 });

describe("Interview lab transport", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearResearchMetrics();
  });

  it("ends only matching sibling tabs after confirmed removal, never on a refusal or a training change", async () => {
    const sender = setup();
    const ended = vi.fn<() => void>();
    const sibling = vi.fn<() => void>();
    const unrelated = vi.fn<() => void>();
    const close = [
      sender.onEndedElsewhere(ended),
      labTransport("test", sender.lost).onEndedElsewhere(sibling),
      labTransport("other", sender.lost).onEndedElsewhere(unrelated),
    ];
    try {
      sender.request.mockResolvedValueOnce(Response.json({}, { status: 403 }));
      await expect(sender.call("delete")).rejects.toThrow(
        "Interview unavailable"
      );
      await sender.withdrawTraining();
      await sender.removeLegacyAudio();
      await sender.call("withdraw");
      await sender.call("delete");
      await vi.waitFor(() => {
        expect(sibling).toHaveBeenCalledTimes(3);
      });
      expect(ended).not.toHaveBeenCalled();
      expect(unrelated).not.toHaveBeenCalled();
    } finally {
      for (const disconnect of close) {
        disconnect();
      }
    }
  });

  it("sends the latest measurements with saves only, once a voice attempt began", async () => {
    const { request, call } = setup();
    await call("save", "before");
    let now = 0;
    const metrics = beginResearchMetrics(400, () => now);
    metrics.listen(true);
    now = 1500;
    metrics.failure("microphoneFailures");
    await call("save", "after");
    await call("closeVoice", "x".repeat(43));
    // The whole snapshot, as read at the save: never summed with an earlier one.
    expect(
      request.mock.calls.map(([, options]) => options?.body)
    ).toStrictEqual([
      JSON.stringify({ action: "save", input: "before", recordingProtocol: 2 }),
      JSON.stringify({
        action: "save",
        input: "after",
        recordingProtocol: 2,
        metrics: {
          device: "phone",
          participantMs: 0,
          interviewerMs: 1500,
          silenceMs: 0,
          overlapMs: 0,
          responses: 0,
          responseMs: 0,
          interruptions: 0,
          connectionFailures: 0,
          microphoneFailures: 1,
        },
      }),
      JSON.stringify({ action: "closeVoice", input: "x".repeat(43) }),
    ]);
  });

  it("sends the voice processing agreement separately from claiming the link", async () => {
    const { claim, request, agreeVoiceProcessing } = setup();
    const invitation = { locale: "en", needsVoiceConsent: "resume" };
    request.mockResolvedValueOnce(Response.json(invitation));
    await expect(claim("")).resolves.toStrictEqual(invitation);
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(Response.json(null));
    await expect(agreeVoiceProcessing()).resolves.toBeNull();
    expect(request).toHaveBeenLastCalledWith(
      "/api/interview",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "agreeVoiceProcessing", input: 1 }),
      })
    );
  });

  it("sends a staff invitation's choice once and answers the claim as it stands, or the refusal", async () => {
    const { chooseInterview, request } = setup();
    const chosen = { locale: "nl", expiresAt: 1, recordingRequired: true };
    request.mockResolvedValueOnce(Response.json(chosen));
    request.mockResolvedValueOnce(
      Response.json({ code: "interview.invalid" }, { status: 400 })
    );
    const choice = { locale: "nl", role: "random" } as const;
    await expect(chooseInterview(choice)).resolves.toStrictEqual(chosen);
    await expect(chooseInterview(choice)).rejects.toMatchObject({
      code: "interview.invalid",
    });
    expect(
      request.mock.calls.map(([path, options]) => [path, options?.body])
    ).toStrictEqual([
      [
        "/api/interview",
        JSON.stringify({ action: "chooseInterview", input: choice }),
      ],
      [
        "/api/interview",
        JSON.stringify({ action: "chooseInterview", input: choice }),
      ],
    ]);
  });

  it("leaves a damaged fragment out of a session request so the cookie can resume it", async () => {
    const { claim, request } = setup();
    const token = "x".repeat(43);
    await claim(token.slice(1));
    await claim(token);
    expect(
      request.mock.calls.map(([, options]) => options?.body)
    ).toStrictEqual(["{}", JSON.stringify({ token })]);
  });

  it("keeps the departure save alive until the browser restores the page", async () => {
    const { page, request, call } = setup();
    await call("save");
    page.dispatchEvent(new Event("pagehide"));
    await call("save");
    page.dispatchEvent(new Event("pageshow"));
    await call("save");
    expect(
      request.mock.calls.map(([, options]) => options?.keepalive)
    ).toStrictEqual([false, true, false]);
  });

  it("shares the byte limit across hidden saves and closing voice, releasing it on failure", async () => {
    const { page, document, request, call } = setup();
    document.visibilityState = "hidden";
    const first = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(first.promise);
    const input = "é".repeat(20_000);
    const hidden = call("save", input);
    page.dispatchEvent(new Event("pagehide"));
    await call("closeVoice", "x".repeat(43));
    await call("save", input);
    first.reject(new TypeError("disconnected"));
    await expect(hidden).rejects.toThrow("disconnected");
    await call("save", input);
    expect(
      request.mock.calls.map(([, options]) => options?.keepalive)
    ).toStrictEqual([true, true, false, true]);
  });

  it("reads results with the interview's own credentials, and none before it is complete", async () => {
    const { request, results } = setup();
    const assessment = {
      score: null,
      discovered: ["Runs payroll"],
      missed: [],
      suggestions: [],
      pending: false,
    };
    request.mockResolvedValueOnce(
      Response.json({ code: "interview.closed" }, { status: 409 })
    );
    request.mockResolvedValueOnce(Response.json(assessment));
    request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(results()).resolves.toBeNull();
    await expect(results()).resolves.toStrictEqual(assessment);
    await expect(results()).rejects.toThrow("Results unavailable");
    const [path, options] = request.mock.calls[0] ?? [];
    expect([path, options?.headers, options?.body]).toStrictEqual([
      "/api/results",
      { "content-type": "application/json", "x-interview-id": "test" },
      "{}",
    ]);
  });

  it("sends both permissions for the new notice and allows training withdrawal", async () => {
    const { request, participate, withdrawTraining } = setup();
    await participate(14, true, false);
    await participate(17, true, true);
    request.mockResolvedValueOnce(Response.json(null));
    await expect(withdrawTraining()).resolves.toBeNull();
    expect(bodiesOf(request)).toStrictEqual([
      JSON.stringify({ action: "participate", input: 14, record: true }),
      JSON.stringify({
        action: "participate",
        input: 17,
        record: true,
        training: true,
      }),
      JSON.stringify({ action: "withdrawTraining" }),
    ]);
  });

  it("asks for recording only beside taking part, and sends clips with the pass in a header", async () => {
    const { request, participate, upload } = setup();
    request.mockResolvedValueOnce(
      Response.json({ notice: 6, at: "2026-12-13T10:00:00Z" })
    );
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    request.mockResolvedValueOnce(new Response(null, { status: 200 }));
    request.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(participate(6, true)).resolves.toStrictEqual({
      notice: 6,
      at: "2026-12-13T10:00:00Z",
    });
    const wav = new Blob(["RIFF"], { type: "audio/wav" });
    const { signal } = new AbortController();
    await upload("p".repeat(43), "clip-1", 1_765_620_000_000, wav, signal);
    // Anything but 204 is a clip not kept: one the capture may try again, or a refusal it can't.
    const again = await upload("p".repeat(43), "clip-2", 1, wav, signal).catch(
      (error: unknown) => error
    );
    const full = await upload("p".repeat(43), "clip-3", 1, wav, signal).catch(
      (error: unknown) => error
    );
    expect([
      again instanceof ClipRefusedError,
      full instanceof ClipRefusedError && full.status,
    ]).toStrictEqual([false, 429]);
    expect(
      request.mock.calls.slice(0, 1).map(([, options]) => options?.body)
    ).toStrictEqual([
      JSON.stringify({ action: "participate", input: 6, record: true }),
    ]);
    const [path, options] = request.mock.calls[1] ?? [];
    expect([
      path,
      options?.headers,
      options?.body,
      options?.signal,
    ]).toStrictEqual([
      "/api/audio",
      {
        "content-type": "audio/wav",
        "x-interview-id": "test",
        "x-voice-pass": "p".repeat(43),
        "x-clip-id": "clip-1",
        "x-clip-time": "1765620000000",
      },
      wav,
      signal,
    ]);
  });

  it.each([
    { voiceLimitReached: true },
    { recordingFull: true },
    { revoked: true },
    { recordingRequired: true, recordingConsent: false },
  ])("checks %j before offering a further call", async (limits) => {
    const { request, openVoice, closeVoice, canResume } = setup();
    await expect(canResume()).resolves.toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(joined("last"));
    await openVoice(voiceOpen);
    await closeVoice("last");
    request.mockResolvedValueOnce(Response.json(limits));
    await expect(canResume()).resolves.toBeFalsy();
    expect(request.mock.calls.at(-1)?.[0]).toBe("/api/session");
  });

  it("renews a live call every 30 seconds through failures that pass, until it is closed", async () => {
    vi.useFakeTimers();
    const { request, lost, openVoice, closeVoice } = setup();
    request.mockResolvedValueOnce(joined("p1"));
    await openVoice(voiceOpen);
    request.mockRejectedValueOnce(new TypeError("offline"));
    request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    request.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    request.mockResolvedValueOnce(Response.json(null));
    await vi.advanceTimersByTimeAsync(4 * voiceRenewMs);
    await closeVoice("p1");
    await vi.advanceTimersByTimeAsync(4 * voiceRenewMs);
    expect(bodiesOf(request)).toStrictEqual([
      JSON.stringify({
        action: "openVoice",
        input: voiceOpen,
        recordingProtocol: 2,
      }),
      ...Array.from({ length: 4 }, () => renewal("p1")),
      JSON.stringify({ action: "closeVoice", input: "p1" }),
    ]);
    expect(lost).not.toHaveBeenCalled();
  });

  it("stops renewing a call the Worker no longer holds and says so once, but not for a closed one", async () => {
    vi.useFakeTimers();
    const { request, lost, openVoice, closeVoice } = setup();
    request.mockResolvedValueOnce(joined("p1"));
    request.mockResolvedValueOnce(joined("p2"));
    await openVoice(voiceOpen);
    await openVoice(voiceOpen);
    const expired = Response.json(
      { code: "interview.voice_not_started" },
      { status: 409 }
    );
    // p2's renewal is still out as the page closes it: its refusal tells nothing.
    const late = Promise.withResolvers<Response>();
    request.mockResolvedValueOnce(expired);
    request.mockReturnValueOnce(late.promise);
    await vi.advanceTimersByTimeAsync(voiceRenewMs);
    await closeVoice("p2");
    late.resolve(
      Response.json({ code: "interview.voice_not_started" }, { status: 409 })
    );
    await vi.advanceTimersByTimeAsync(3 * voiceRenewMs);
    expect(lost.mock.calls).toStrictEqual([["p1"]]);
    expect(bodiesOf(request).slice(2)).toStrictEqual([
      renewal("p1"),
      renewal("p2"),
      JSON.stringify({ action: "closeVoice", input: "p2" }),
    ]);
  });

  it("sends one renewal at a time, and none once the page goes", async () => {
    vi.useFakeTimers();
    const { page, request, lost, openVoice } = setup();
    request.mockResolvedValueOnce(joined("p1"));
    await openVoice(voiceOpen);
    const slow = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(slow.promise);
    await vi.advanceTimersByTimeAsync(2 * voiceRenewMs);
    slow.resolve(Response.json(null));
    await vi.advanceTimersByTimeAsync(voiceRenewMs);
    page.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(4 * voiceRenewMs);
    // Opened while the page is going, a call is closed by its farewell: never renewed.
    request.mockResolvedValueOnce(joined("p2"));
    await openVoice(voiceOpen);
    await vi.advanceTimersByTimeAsync(4 * voiceRenewMs);
    expect(bodiesOf(request).slice(1)).toStrictEqual([
      renewal("p1"),
      renewal("p1"),
      JSON.stringify({
        action: "openVoice",
        input: voiceOpen,
        recordingProtocol: 2,
      }),
    ]);
    expect(lost).not.toHaveBeenCalled();
  });

  it("erases a stranger's call kept alive, renews it no more and never tells it lost", async () => {
    vi.useFakeTimers();
    const { request, lost, openVoice, discardVoice } = setup();
    request.mockResolvedValueOnce(joined("p1"));
    await openVoice(voiceOpen);
    // A renewal still out as the call is erased: its refusal tells nothing.
    const late = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(late.promise);
    await vi.advanceTimersByTimeAsync(voiceRenewMs);
    await discardVoice("p1");
    late.resolve(
      Response.json({ code: "interview.voice_not_started" }, { status: 409 })
    );
    await vi.advanceTimersByTimeAsync(4 * voiceRenewMs);
    expect(
      request.mock.calls
        .slice(1)
        .map(([, options]) => [options?.body, options?.keepalive])
    ).toStrictEqual([
      [renewal("p1"), false],
      [JSON.stringify({ action: "discardVoice", input: "p1" }), true],
    ]);
    expect(lost).not.toHaveBeenCalled();
  });

  it("retries a lost discard on departure for that pass alone", async () => {
    const { request, page, discardVoice, closeVoice } = setup();
    request.mockRejectedValueOnce(new TypeError("offline"));
    await expect(discardVoice("p1")).rejects.toThrow("offline");
    page.dispatchEvent(new Event("pagehide"));
    await closeVoice("p1");
    await closeVoice("p2");
    const discard = JSON.stringify({ action: "discardVoice", input: "p1" });
    expect(bodiesOf(request)).toStrictEqual([
      discard,
      discard,
      JSON.stringify({ action: "closeVoice", input: "p2" }),
    ]);
    expect(request.mock.calls[1]?.[1]?.keepalive).toBeTruthy();
  });

  it("treats 408 and 409 clip upload responses as retryable, not permanent refusals", async () => {
    const { request, upload } = setup();
    const wav = new Blob([new Uint8Array(44)], { type: "audio/wav" });
    const checkRetryable = async (status: number) => {
      request.mockResolvedValueOnce(new Response(null, { status }));
      const caught = await upload(
        "p1",
        "clip-1",
        0,
        wav,
        new AbortController().signal
      ).catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(ClipRefusedError);
    };
    await checkRetryable(408);
    await checkRetryable(409);
    request.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(
      upload("p1", "clip-1", 0, wav, new AbortController().signal)
    ).rejects.toBeInstanceOf(ClipRefusedError);
  });

  it("says how a sign-up went without telling whether an address is known", async () => {
    const { request } = setup();
    const input = {
      email: "ada@example.com",
      locale: "en",
      turnstileToken: "token",
      role: "random",
    } as const;
    const statuses = [202, 400, 403, 429, 503, 500];
    for (const status of statuses) {
      request.mockResolvedValueOnce(Response.json({}, { status }));
    }
    request.mockRejectedValueOnce(new TypeError("offline"));
    const outcomes = await Promise.all(
      [...statuses, "network"].map(async () => await enroll(input))
    );
    expect(outcomes).toStrictEqual([
      "sent",
      "invalid",
      "refused",
      "busy",
      "closed",
      "offline",
      "offline",
    ]);
  });
});
