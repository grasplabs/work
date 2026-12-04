import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { callAppFunction } from "../../src/app-functions.ts";
import { isolationFiles } from "../isolation-app.ts";
import { makeLive } from "../live-version.ts";
import { appWith, seal } from "../sealed-apps.ts";

// What an App's code keeps in module state on-prem, where each call runs
// in a sandbox session, a process of its own, which imports the code for
// that call alone (release-runner.ts): the next call doesn't find it. In
// core's Loader on Cloudflare calls of one kind share one isolate, and
// with it module state (app-invocation-isolation.test.ts); the guide
// tells builders to count on neither. `SANDBOX_HOST` is bound to the
// sandbox supervisor this project starts.

describe("an App's module state on-prem", { timeout: 180_000 }, () => {
  it("starts afresh for each call, each in a process of its own", async () => {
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
