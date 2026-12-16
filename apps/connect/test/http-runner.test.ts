import { describe, expect, it, vi } from "vite-plus/test";

import { releaseManifest } from "../src/bundled-connectors.ts";
import runner from "../src/http-runner.ts";

describe("the shared GET runner", () => {
  // Keep two provider requests pending across a simulated deadline. This
  // covers both a lost cleanup and a late one without sleeping for 30 s.
  it("reclaims a cancelled read without releasing the next call early", async () => {
    const name = "boards.items.list";
    const connector = releaseManifest("sample-key");
    const action = connector?.actions[name];
    if (!connector || !action) {
      throw new Error("Missing sample board reader");
    }
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    const read = (expiresAt: number) => {
      const started = Promise.withResolvers<"pending">();
      const provider = Promise.withResolvers<Response>();
      const egress = {
        fetch: async () => {
          started.resolve("pending");
          return await provider.promise;
        },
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
        finish: () => {
          provider.resolve(Response.json({ items: [] }));
        },
      };
    };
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
