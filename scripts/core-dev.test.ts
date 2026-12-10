/**
 * What core's local dev steps pass on (core-dev.ts), from the environment
 * `vp run dev` and the e2e stack (playwright.config.ts) start them in: an
 * empty variable counts as unset, as the shell's `${NAME:-…}` and
 * `${NAME:+…}` read it.
 */
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { connectLocalVars, wranglerDevArgs } from "./core-dev.ts";

/** The value after each `flag` in `args`, in order. */
const after = (args: readonly string[], flag: string): string[] =>
  args.flatMap((arg, index) =>
    arg === flag && index + 1 < args.length ? [args[index + 1] ?? ""] : []
  );

const unset = {
  CORE_WRANGLER_CONFIG: "",
  CONNECT_WRANGLER_CONFIG: "",
  BUILDER_WRANGLER_CONFIG: "",
  DEV_PERSIST_TO: "",
  DEV_AI_RELAY: "",
  PLATFORM_AI_USUAL_HOSTS: "",
};

describe("core's wrangler dev arguments", () => {
  it("run core and connect's local config from core's folder, with the local state there, when nothing is set or all is empty", () => {
    for (const env of [{}, unset]) {
      const args = wranglerDevArgs(env);
      expect(args[0]).toBe("dev");
      expect(after(args, "-c")).toStrictEqual([
        "wrangler.jsonc",
        path.join("../connect", "wrangler.local.jsonc"),
        "test/builder.wrangler.jsonc",
      ]);
      expect(after(args, "--persist-to")).toStrictEqual([".wrangler/state"]);
      expect(
        after(args, "--var").filter((each) =>
          each.startsWith("PLATFORM_AI_USUAL_HOSTS:")
        )
      ).toStrictEqual([]);
    }
  });

  it("take the stack's own configs, state and usual hosts when they are set", () => {
    const connect = path.join("e2e-out", "connect", "wrangler.jsonc");
    const args = wranglerDevArgs({
      CORE_WRANGLER_CONFIG: "bundle/wrangler.json",
      CONNECT_WRANGLER_CONFIG: connect,
      BUILDER_WRANGLER_CONFIG: "e2e-out/builder.jsonc",
      DEV_PERSIST_TO: "e2e-out/state",
      PLATFORM_AI_USUAL_HOSTS: "a.example,b.example",
    });
    expect(after(args, "-c")).toStrictEqual([
      "bundle/wrangler.json",
      path.join("e2e-out", "connect", "wrangler.local.jsonc"),
      "e2e-out/builder.jsonc",
    ]);
    expect(after(args, "--persist-to")).toStrictEqual(["e2e-out/state"]);
    expect(after(args, "--var")).toContain(
      "PLATFORM_AI_USUAL_HOSTS:a.example,b.example"
    );
  });
});

describe("connect's local vars", () => {
  it("say no jurisdiction alone without a relay, set or empty", () => {
    expect(connectLocalVars({})).toStrictEqual([
      "DURABLE_OBJECT_JURISDICTION:none",
    ]);
    expect(connectLocalVars(unset)).toStrictEqual([
      "DURABLE_OBJECT_JURISDICTION:none",
    ]);
  });

  it("send the model provider's calls through the relay when one is set", () => {
    expect(
      connectLocalVars({ DEV_AI_RELAY: "http://127.0.0.1:8791" })
    ).toStrictEqual([
      "DURABLE_OBJECT_JURISDICTION:none",
      "AI_PROVIDER_ORIGIN:http://127.0.0.1:8791",
      "AI_PRIVATE_HOSTS:127.0.0.1",
      "RUNTIME_PROFILE:workerd",
    ]);
  });
});
