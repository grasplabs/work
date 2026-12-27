import { describe, expect, it, vi } from "vite-plus/test";

import runner from "../src/calls/http-runner.ts";
import { releaseManifest } from "../src/connectors/bundled-connectors.ts";

const read = (expiresAt: number) => {
  const name = "boards.items.list";
  const connector = releaseManifest("sample-key");
  const action = connector?.actions[name];
  if (!connector || !action) {
    throw new Error("Missing sample board reader");
  }
  const started = Promise.withResolvers<"pending">();
  const provider = Promise.withResolvers<Response>();
  const egress = {
    fetch: vi.fn<() => Promise<Response>>(async () => {
      started.resolve("pending");
      return await provider.promise;
    }),
  };
  const request = new Request("https://connector.internal/mcp", {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: { board: "east" } },
    }),
  });
  const answer = runner.fetch(request, undefined, {
    props: { call: { connector, name, action }, expiresAt, egress },
  });
  return {
    started: Promise.race([started.promise, answer]),
    answer,
    send: egress.fetch,
    finish: () => {
      provider.resolve(Response.json({ items: [] }));
    },
  };
};

describe("the shared GET runner", () => {
  it("rejects a read at its deadline before contacting the provider", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const expired = read(100);
      expired.finish();
      await expect(expired.answer).resolves.toMatchObject({ status: 504 });
      expect(expired.send).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  // Keep two provider requests pending across a simulated deadline. This
  // covers both a lost cleanup and a late one without sleeping for 30 s.
  it("reclaims a cancelled read without releasing the next call early", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const first = read(200);
      await expect(first.started).resolves.toBe("pending");
      clock.mockReturnValue(201);
      const second = read(300);
      await expect(second.started).resolves.toBe("pending");
      first.finish();
      await first.answer;
      const overlapping = read(400);
      overlapping.finish();
      await expect(overlapping.answer).resolves.toMatchObject({ status: 503 });
      second.finish();
      await expect(second.answer).resolves.toMatchObject({ status: 200 });
    } finally {
      clock.mockRestore();
    }
  });
});
