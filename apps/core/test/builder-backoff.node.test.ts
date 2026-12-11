import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  builderBackoffMs,
  builderRateLimitBackoffMs,
  markRateLimited,
  withBackoff,
} from "../src/packages/builder-backoff.ts";
import type { Backoffs } from "../src/packages/builder-backoff.ts";

// The builder's backoff, held by App as an isolate holds reads of its
// version (packages/build.ts `versionFor`): many Apps asking, few held.

const unavailable = async (): Promise<never> => {
  await Promise.resolve();
  throw dependencyErrors.create("dependency.unchecked");
};

/** The builder's limit per organization reached: a 429 (packages/builder.ts). */
const limited = async (): Promise<never> => {
  await Promise.resolve();
  throw markRateLimited(dependencyErrors.create("dependency.unchecked"));
};

const answered = async (): Promise<string> => {
  await Promise.resolve();
  return "a version";
};

/** What an ask under `key` came to, and whether the builder was asked. */
const outcomeOf = async (
  backoffs: Backoffs,
  key: string,
  ask: () => Promise<string>
): Promise<{ outcome: string; asked: boolean }> => {
  let asked = false;
  try {
    const answer = await withBackoff(backoffs, key, async () => {
      asked = true;
      return await ask();
    });
    return { outcome: answer, asked };
  } catch (error) {
    return { outcome: dependencyErrors.codeOf(error) ?? "error", asked };
  }
};

describe("builder backoff", () => {
  it("keeps an App held for its minute while thousands of other Apps ask and are answered, keeping nothing of theirs", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const backoffs: Backoffs = new Map();
    const down = await outcomeOf(backoffs, "held", unavailable);
    for (let app = 0; app < 3000; app += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one App after another
      await withBackoff(backoffs, `app-${app}`, answered);
    }
    const again = await outcomeOf(backoffs, "held", answered);
    const kept = backoffs.size;
    vi.setSystemTime(Date.now() + builderBackoffMs);
    const back = await outcomeOf(backoffs, "held", answered);

    expect({ down, again, kept, back, after: backoffs.size }).toStrictEqual({
      down: { outcome: "dependency.unchecked", asked: true },
      again: { outcome: "dependency.unchecked", asked: false },
      kept: 1,
      back: { outcome: "a version", asked: true },
      after: 0,
    });
  });

  it("backs off an App past the builder's limit for seconds, and one the builder is down for a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const backoffs: Backoffs = new Map();
    const start = Date.now();
    const first = {
      limited: await outcomeOf(backoffs, "limited", limited),
      down: await outcomeOf(backoffs, "down", unavailable),
    };
    vi.setSystemTime(start + builderRateLimitBackoffMs - 1);
    const justBefore = {
      limited: await outcomeOf(backoffs, "limited", answered),
      down: await outcomeOf(backoffs, "down", answered),
    };
    vi.setSystemTime(start + builderRateLimitBackoffMs);
    const seconds = {
      limited: await outcomeOf(backoffs, "limited", answered),
      down: await outcomeOf(backoffs, "down", answered),
    };
    vi.setSystemTime(start + builderBackoffMs);
    const minute = await outcomeOf(backoffs, "down", answered);

    const held = { outcome: "dependency.unchecked", asked: false };
    const asked = { outcome: "a version", asked: true };
    expect({ first, justBefore, seconds, minute }).toStrictEqual({
      first: {
        limited: { outcome: "dependency.unchecked", asked: true },
        down: { outcome: "dependency.unchecked", asked: true },
      },
      justBefore: { limited: held, down: held },
      seconds: { limited: asked, down: held },
      minute: asked,
    });
  });

  it("backs off an App whose ask fails while another ask of it is answered, never letting go of a hold it didn't set", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const backoffs: Backoffs = new Map();
    const { promise: failing, resolve: fail } = Promise.withResolvers<null>();
    const { promise: answering, resolve: answer } =
      Promise.withResolvers<null>();
    // Both under way, neither holding: the first fails and backs off, then
    // the second is answered, which lets go of no hold of its own.
    const first = outcomeOf(backoffs, "app", async () => {
      await failing;
      return await unavailable();
    });
    const second = outcomeOf(backoffs, "app", async () => {
      await answering;
      return await answered();
    });
    fail(null);
    const failed = await first;
    answer(null);
    const answeredLater = await second;
    const third = await outcomeOf(backoffs, "app", answered);

    expect({ failed, answeredLater, third }).toStrictEqual({
      failed: { outcome: "dependency.unchecked", asked: true },
      answeredLater: { outcome: "a version", asked: true },
      third: { outcome: "dependency.unchecked", asked: false },
    });
  });
});
