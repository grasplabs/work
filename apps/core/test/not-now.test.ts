import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { builderHoldMs, unlessHeld } from "../src/packages/not-now.ts";
import type { NotNowHolds } from "../src/packages/not-now.ts";

// The builder's "not now", held by App as an isolate holds reads of its
// version (packages/build.ts `versionFor`): many Apps asking, few held.

const unavailable = async (): Promise<never> => {
  await Promise.resolve();
  throw dependencyErrors.create("dependency.unchecked");
};

const answered = async (): Promise<string> => {
  await Promise.resolve();
  return "a version";
};

/** What an ask under `key` came to, and whether the builder was asked. */
const outcomeOf = async (
  holds: NotNowHolds,
  key: string,
  ask: () => Promise<string>
): Promise<{ outcome: string; asked: boolean }> => {
  let asked = false;
  try {
    const answer = await unlessHeld(holds, key, async () => {
      asked = true;
      return await ask();
    });
    return { outcome: answer, asked };
  } catch (error) {
    return { outcome: dependencyErrors.codeOf(error) ?? "error", asked };
  }
};

describe("the builder's not now", () => {
  it("keeps an App held for its minute while thousands of other Apps ask and are answered, keeping nothing of theirs", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const holds: NotNowHolds = new Map();
    const down = await outcomeOf(holds, "held", unavailable);
    for (let app = 0; app < 3000; app += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one App after another
      await unlessHeld(holds, `app-${app}`, answered);
    }
    const again = await outcomeOf(holds, "held", answered);
    const kept = holds.size;
    vi.setSystemTime(Date.now() + builderHoldMs);
    const back = await outcomeOf(holds, "held", answered);

    expect({ down, again, kept, back, after: holds.size }).toStrictEqual({
      down: { outcome: "dependency.unchecked", asked: true },
      again: { outcome: "dependency.unchecked", asked: false },
      kept: 1,
      back: { outcome: "a version", asked: true },
      after: 0,
    });
  });

  it("holds an App whose ask fails while another ask of it is answered, never letting go of a hold it didn't set", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const holds: NotNowHolds = new Map();
    const { promise: failing, resolve: fail } = Promise.withResolvers<null>();
    const first = outcomeOf(holds, "app", async () => {
      await failing;
      return await unavailable();
    });
    const second = await outcomeOf(holds, "app", answered);
    fail(null);
    const failed = await first;
    const third = await outcomeOf(holds, "app", answered);

    expect({ second, failed, third }).toStrictEqual({
      second: { outcome: "a version", asked: true },
      failed: { outcome: "dependency.unchecked", asked: true },
      third: { outcome: "dependency.unchecked", asked: false },
    });
  });
});
