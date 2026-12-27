import { describe, expect, it } from "vite-plus/test";

import { fileChannel } from "../src/app/page/file-channel.ts";

// How long the file channel waits before it asks again after a refusal for
// the request budget (file-requests.ts).

/** The wait core says: longer than a first retry's own, at most 250 ms. */
const retryAfterMs = 400;

const tooMuch = () =>
  Response.json(
    {
      code: "page.rate_limited",
      message: "Too much at once.",
      details: { retryAfterMs },
    },
    { status: 429 }
  );

describe("an upload", () => {
  it("waits as long as each refusal for the request budget says, of its start and of a chunk, and is published", async () => {
    const refused = new Set<string>();
    let refusedAt: number | undefined;
    const waits: number[] = [];
    const channel = fileChannel(async (path) => {
      if (refusedAt !== undefined) {
        waits.push(performance.now() - refusedAt);
        refusedAt = undefined;
      }
      const request = path.includes("/chunks/") ? "chunk" : "other";
      if (!refused.has(request)) {
        refused.add(request);
        refusedAt = performance.now();
        return await Promise.resolve(tooMuch());
      }
      return await Promise.resolve(
        Response.json({
          file: "file-1",
          state: path.endsWith("/finish") ? "published" : "uploading",
          received: [],
        })
      );
    });

    const file = await channel.upload(
      "files",
      new Blob(["Pricing"], { type: "text/plain" }),
      "pricing.txt",
      {
        cancel: new AbortController().signal,
        onProgress: () => {
          // Not looked at here.
        },
      }
    );

    expect({
      file,
      waits: waits.map((wait) => wait >= retryAfterMs - 1),
    }).toStrictEqual({ file: "file-1", waits: [true, true] });
  });
});
