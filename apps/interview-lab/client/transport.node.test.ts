import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { labTransport } from "./transport.ts";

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
});
