import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  BinaryFetchError,
  binaryCacheMaxBytes,
  binaryCacheMaxEntries,
  binaryCacheStats,
  clearBinaryCache,
  evictBinaryPrefix,
  fetchBinaryCached,
} from "./binary-cache.ts";

/** Where core serves version `version` of upload `uploadId`. */
const fileUrl = (uploadId: string, version: number): string =>
  `/api/brain/uploads/${uploadId}/versions/${version}/file`;

/** A fetch that answers every URL with `size` bytes, counting what it was asked. */
const servedBytes = (size = 4) => {
  const asked: string[] = [];
  const served = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async (url) => {
      asked.push(url);
      await Promise.resolve();
      return new Response(new Uint8Array(size));
    }
  );
  vi.stubGlobal("fetch", served);
  return { asked, served };
};

describe("the viewers' binary cache", () => {
  afterEach(() => {
    clearBinaryCache();
    vi.unstubAllGlobals();
  });

  it("fetches a file once with the person's session, and hands it again from memory", async () => {
    const { asked, served } = servedBytes();
    const first = await fetchBinaryCached(fileUrl("u-1", 1));
    const again = await fetchBinaryCached(fileUrl("u-1", 1));

    expect({
      asked,
      credentials: served.mock.calls[0]?.[1],
      same: first === again,
      bytes: first.byteLength,
    }).toStrictEqual({
      asked: [fileUrl("u-1", 1)],
      credentials: { credentials: "same-origin" },
      same: true,
      bytes: 4,
    });
  });

  it("shares one fetch between a preload and an open that ask at once", async () => {
    const { asked } = servedBytes();
    const [preload, open] = await Promise.all([
      fetchBinaryCached(fileUrl("u-1", 2)),
      fetchBinaryCached(fileUrl("u-1", 2)),
    ]);

    expect({ asked, same: preload === open }).toStrictEqual({
      asked: [fileUrl("u-1", 2)],
      same: true,
    });
  });

  it("keeps at most its count of files, the least recently used going first", async () => {
    servedBytes();
    for (let at = 0; at < binaryCacheMaxEntries; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, in order of use
      await fetchBinaryCached(fileUrl(`u-${at}`, 1));
    }
    // The first is used again, so the second is now the least recent.
    await fetchBinaryCached(fileUrl("u-0", 1));
    await fetchBinaryCached(fileUrl("u-new", 1));
    const { urls } = binaryCacheStats();

    expect({
      count: urls.length,
      first: urls.includes(fileUrl("u-0", 1)),
      second: urls.includes(fileUrl("u-1", 1)),
      newest: urls.at(-1),
    }).toStrictEqual({
      count: binaryCacheMaxEntries,
      first: true,
      second: false,
      newest: fileUrl("u-new", 1),
    });
  });

  it("keeps within its byte budget, and hands over but keeps no file larger than all of it", async () => {
    const third = binaryCacheMaxBytes / 3;
    servedBytes(third + 1);
    await fetchBinaryCached(fileUrl("a", 1));
    await fetchBinaryCached(fileUrl("b", 1));
    await fetchBinaryCached(fileUrl("c", 1));
    const kept = binaryCacheStats();
    vi.unstubAllGlobals();
    servedBytes(binaryCacheMaxBytes + 1);
    const huge = await fetchBinaryCached(fileUrl("huge", 1));

    expect({
      kept: kept.urls,
      within: kept.bytes <= binaryCacheMaxBytes,
      huge: huge.byteLength,
      hugeKept: binaryCacheStats().urls.includes(fileUrl("huge", 1)),
    }).toStrictEqual({
      kept: [fileUrl("b", 1), fileUrl("c", 1)],
      within: true,
      huge: binaryCacheMaxBytes + 1,
      hugeKept: false,
    });
  });

  it("keeps no file that couldn't be fetched, so the next open asks again", async () => {
    const statuses = [404, 200];
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asked.push(url);
        await Promise.resolve();
        return new Response(new Uint8Array(2), { status: statuses.shift() });
      })
    );
    const refused = await fetchBinaryCached(fileUrl("u-1", 1)).catch(
      (error: unknown) => error
    );
    const after = await fetchBinaryCached(fileUrl("u-1", 1));

    expect({
      refused:
        refused instanceof BinaryFetchError ? refused.status : "no refusal",
      asked: asked.length,
      after: after.byteLength,
    }).toStrictEqual({ refused: 404, asked: 2, after: 2 });
  });

  it("stops one wait when its signal aborts, while the shared fetch goes on for the other", async () => {
    servedBytes();
    const controller = new AbortController();
    const stopped = fetchBinaryCached(fileUrl("u-1", 1), controller.signal);
    const other = fetchBinaryCached(fileUrl("u-1", 1));
    controller.abort(new Error("Closed"));
    const [stoppedWith, otherWith] = await Promise.allSettled([stopped, other]);

    expect({
      stopped: stoppedWith.status,
      other: otherWith.status === "fulfilled" ? otherWith.value.byteLength : 0,
    }).toStrictEqual({ stopped: "rejected", other: 4 });
  });

  it("forgets every version of a deleted upload and nothing of another, and forgets all when cleared", async () => {
    servedBytes();
    await fetchBinaryCached(fileUrl("u-1", 1));
    await fetchBinaryCached(fileUrl("u-1", 2));
    await fetchBinaryCached(fileUrl("u-10", 1));
    evictBinaryPrefix("u-1");
    const evicted = binaryCacheStats().urls;
    clearBinaryCache();

    expect({ evicted, cleared: binaryCacheStats() }).toStrictEqual({
      evicted: [fileUrl("u-10", 1)],
      cleared: { urls: [], bytes: 0 },
    });
  });
});
