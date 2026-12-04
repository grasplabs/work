import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { callAppFunction } from "../../src/app-functions.ts";
import { isolationFiles } from "../isolation-app.ts";
import { makeLive } from "../live-version.ts";
import { appWith, seal } from "../sealed-apps.ts";

// What an App's code keeps in module state on-prem, where each call runs
// in a sandbox session of its own (release-runner.ts): nothing for the
// next call, as in core's Loader on Cloudflare, where calls share one
// isolate and each runs on a fresh copy of the code
// (app-invocation-isolation.test.ts). `SANDBOX_HOST` is bound to the
// sandbox supervisor this project starts.

describe("an App's module state on-prem", { timeout: 180_000 }, () => {
  it("keeps nothing for the next call, as on Cloudflare", async () => {
    const fixture = await appWith(isolationFiles());
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const remember = async (secret: string): Promise<unknown> => {
      const { result } = await callAppFunction(
        env,
        fixture.owner,
        fixture.app,
        JSON.stringify({
          reference: { name: "notes.remember", kind: "query" },
          args: { secret },
        }),
        "workflow"
      );
      return result.ok ? result.value : result.error.code;
    };
    expect([await remember("first"), await remember("second")]).toStrictEqual([
      "",
      "",
    ]);
  });
});
