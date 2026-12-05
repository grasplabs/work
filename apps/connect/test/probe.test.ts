import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { connectWith } from "./connect.ts";

// Connect's half of the admin's provisioning probe (src/probe.ts), which
// core asks over its service binding before the admin routes a client:
// each of connect's private bindings answers a no-op, or says it didn't,
// without why.

/** `binding`, failing every use with `reason`, as one not deployed would. */
const down = <T extends object>(binding: T, reason: string): T =>
  new Proxy(binding, {
    get: () => {
      throw new Error(reason);
    },
  });

describe("connect's provisioning probe", () => {
  it("says its database, its sandbox, its sync indexes and its runs' objects each answer", async () => {
    await expect(exports.default.probeBindings()).resolves.toStrictEqual({
      DB: true,
      LOADER: true,
      SYNC_INDEX: true,
      CALL_WRITES: true,
    });
  });

  it("says which binding didn't answer, without why", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const answer = await connectWith({
      DB: down(env.DB, "database 7e21c0 is gone"),
      LOADER: down(env.LOADER, "loader 3a9f44 is off"),
      SYNC_INDEX: down(env.SYNC_INDEX, "namespace 9c4e17 is unbound"),
      CALL_WRITES: down(env.CALL_WRITES, "namespace 5d82b1 is unbound"),
    }).probeBindings();
    const logged = JSON.stringify(warnings.mock.calls);
    warnings.mockRestore();

    expect(answer).toStrictEqual({
      DB: false,
      LOADER: false,
      SYNC_INDEX: false,
      CALL_WRITES: false,
    });
    expect(logged).not.toContain("7e21c0");
    expect(logged).not.toContain("3a9f44");
    expect(logged).not.toContain("9c4e17");
    expect(logged).not.toContain("5d82b1");
  });

  it("names the version answering, from its version metadata", async () => {
    const version = await exports.default.version();
    expect({ version, named: typeof version }).toStrictEqual({
      version: env.CF_VERSION_METADATA.id,
      named: "string",
    });
  });
});
