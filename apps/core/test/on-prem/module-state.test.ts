import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { callAppFunction } from "../../src/apps/functions/functions.ts";
import { commitDefined } from "../apps.ts";
import { isolationFiles } from "../isolation-app.ts";
import { makeLive } from "../live-version.ts";
import { appWith, seal } from "../sealed-apps.ts";
import type { Fixture } from "../sealed-apps.ts";

// What an App's code keeps in module state on-prem, where each call runs
// in a sandbox session on its release's kept process
// (apps/functions/release-runner.ts, scripts/workerd-sandbox.ts): the next call
// of the same release may find it, as calls of one kind share one isolate in
// core's Loader on Cloudflare (app-invocation-isolation.test.ts); another
// release's or another App's never does. The guide tells builders to count on
// neither. `SANDBOX_HOST` is bound to the sandbox supervisor this project
// starts.

/** What App `fixture`'s live version last remembered, `secret` kept now. */
const remember = async (fixture: Fixture, secret: string): Promise<unknown> => {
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

describe("an App's module state on-prem", { timeout: 180_000 }, () => {
  it("is kept between calls of one release, as its warm isolate on Cloudflare keeps it, and starts afresh for its next release and for another App", async () => {
    const fixture = await appWith(isolationFiles());
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const kept = [
      await remember(fixture, "first"),
      await remember(fixture, "second"),
    ];
    const other = await appWith(isolationFiles());
    await seal(other);
    await makeLive(env, other.owner, other.app, 1);
    const otherApp = await remember(other, "other");
    const { version } = await commitDefined(
      env,
      fixture.owner,
      fixture.app,
      isolationFiles("two")
    );
    await seal(fixture, version);
    await makeLive(env, fixture.owner, fixture.app, version);
    const nextRelease = await remember(fixture, "third");

    expect({ kept, otherApp, nextRelease }).toStrictEqual({
      kept: ["", "first"],
      otherApp: "",
      nextRelease: "",
    });
  });
});
