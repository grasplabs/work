import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  beginResearchMetrics,
  clearResearchMetrics,
} from "../../web/src/interview/research-metrics.ts";
import { enroll, labTransport } from "./transport.ts";

// Each request must have its own consumable response body.
const reply = async () => await Promise.resolve(Response.json({}));

const setup = () => {
  const page = new EventTarget();
  const document = { visibilityState: "visible" };
  const request = vi.fn<typeof fetch>(reply);
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", document);
  vi.stubGlobal("fetch", request);
  return { page, document, request, ...labTransport("test") };
};

describe("Interview lab transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearResearchMetrics();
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
      JSON.stringify({ action: "save", input: "before" }),
      JSON.stringify({
        action: "save",
        input: "after",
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

  it("asks for recording only beside taking part, takes it back alone, and sends clips with the pass in a header", async () => {
    const { request, participate, removeRecording, upload } = setup();
    request.mockResolvedValueOnce(
      Response.json({ notice: 6, at: "2026-12-13T10:00:00Z" })
    );
    request.mockResolvedValueOnce(Response.json({ removed: true }));
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    request.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(participate(6, true)).resolves.toStrictEqual({
      notice: 6,
      at: "2026-12-13T10:00:00Z",
    });
    await expect(removeRecording()).resolves.toStrictEqual({ removed: true });
    const wav = new Blob(["RIFF"], { type: "audio/wav" });
    await upload("p".repeat(43), "clip-1", 1_765_620_000_000, wav);
    // Anything but 204 is a clip not kept: the capture tries again or says it failed.
    await expect(upload("p".repeat(43), "clip-2", 1, wav)).rejects.toThrow(
      "Recording not saved"
    );
    expect(
      request.mock.calls.slice(0, 2).map(([, options]) => options?.body)
    ).toStrictEqual([
      JSON.stringify({ action: "participate", input: 6, record: true }),
      JSON.stringify({ action: "removeRecording" }),
    ]);
    const [path, options] = request.mock.calls[2] ?? [];
    expect([path, options?.headers, options?.body]).toStrictEqual([
      "/api/audio",
      {
        "content-type": "audio/wav",
        "x-interview-id": "test",
        "x-voice-pass": "p".repeat(43),
        "x-clip-id": "clip-1",
        "x-clip-time": "1765620000000",
      },
      wav,
    ]);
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
