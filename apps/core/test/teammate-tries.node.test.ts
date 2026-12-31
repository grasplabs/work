import { modelErrors } from "@grasp-os/shared/models";
import { teammateErrors } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import { failureCodeOf, nextTry, triesMost } from "../src/teammates/tries.ts";
import type { Hold } from "../src/teammates/tries.ts";

// What becomes of a draft that couldn't be written. The ways it can fail:
//
// - Work is lost that would have been written a little later: a provider
//   that is down, a key someone has yet to replace, a paused teammate.
// - Work that never can be written is tried for ever, or keeps the rest from
//   being written.
// - A provider that is down is asked for every draft, again and again.

const minute = 60_000;
const day = 24 * 60 * minute;
const start = Date.UTC(2026, 0, 5);
const fresh = { tries: 1, askedAt: start, kept: false };

const down = modelErrors.create("model.provider_unavailable");
const noCredit = modelErrors.create("model.provider_out_of_credit");
const busy = (retryAfterSeconds: number) =>
  modelErrors.create("model.rate_limited", { retryAfterSeconds });
const paused = teammateErrors.create("teammate.paused");
const broken = new Error("D1_ERROR: Network connection lost.");

/** One draft tried until it ends or `days` are over, each try failing with `error` (or the next in turn): how it went. */
const triedUntil = (
  error: Error | readonly Error[],
  { kept = false, days = 30 }: { kept?: boolean; days?: number } = {}
) => {
  const errors = Array.isArray(error) ? error : [error];
  let now = start;
  let tries = 0;
  let step = 0;
  let hold: Hold | undefined;
  const waits: number[] = [];
  while (now - start < days * day) {
    const next = nextTry(
      errors[step % errors.length],
      { tries: tries + 1, askedAt: start, kept },
      hold,
      now
    );
    step += 1;
    if (next === undefined) {
      return { ended: (now - start) / minute, waits };
    }
    ({ tries, hold } = next);
    const until = Math.max(now, hold?.until ?? now);
    waits.push((until - now) / minute);
    now = until;
  }
  return { ended: undefined, waits };
};

describe(nextTry, () => {
  it.each([
    ["a provider that is down", down, 1455],
    ["an account somebody has to see to", noCredit, 7 * 1440 + 15],
    ["something of our own that broke", broken, 15],
  ])(
    "asks %s less and less often, and ends after a time",
    (_what, error, most) => {
      const { ended, waits } = triedUntil(error);

      expect(waits.slice(0, 4)).toStrictEqual([1, 2, 4, 8]);
      expect(Math.max(...waits)).toBeLessThanOrEqual(15);
      expect(ended).toBeLessThanOrEqual(most);
      expect(ended).toBeGreaterThanOrEqual(Math.min(most, most - 15));
    }
  );

  it("never gives up work of a teammate that is paused, and counts none of that time after", () => {
    const { ended } = triedUntil(paused);
    const after = nextTry(
      down,
      { ...fresh, askedAt: start - 30 * day },
      undefined,
      start
    );

    expect(ended).toBeUndefined();
    expect(after?.hold?.until).toBe(start + minute);
  });

  it("gives a redraft its old text back at once where the teammate is paused", () => {
    expect(triedUntil(paused, { kept: true }).ended).toBe(0);
  });

  it.each([
    ["model.timeout", modelErrors.create("model.timeout")],
    ["teammate.changed", teammateErrors.create("teammate.changed")],
  ])("tries once more after %s, and holds up nothing", (_code, error) => {
    expect(triedUntil(error)).toStrictEqual({ ended: 0, waits: [0] });
    expect(nextTry(error, fresh, undefined, start)?.hold).toBeUndefined();
  });

  it.each([
    ["model.timeout", modelErrors.create("model.timeout")],
    ["teammate.changed", teammateErrors.create("teammate.changed")],
  ])(
    "waits for a provider that is down right after %s, and then still ends",
    (_code, error) => {
      expect(triedUntil([error, down])).toStrictEqual({
        ended: 1,
        waits: [0, 1],
      });
    }
  );

  it.each([
    ["model.request_refused", modelErrors.create("model.request_refused")],
    ["model.invalid_output", modelErrors.create("model.invalid_output")],
    ["teammate.outside_off", teammateErrors.create("teammate.outside_off")],
    ["teammate.not_found", teammateErrors.create("teammate.not_found")],
  ])("never tries again after %s", (_code, error) => {
    expect(nextTry(error, fresh, undefined, start)).toBeUndefined();
  });

  it("waits as long as the provider asks, and counts drafts that fail together once", () => {
    const first = nextTry(busy(1800), fresh, undefined, start);
    const second = nextTry(busy(1800), fresh, first?.hold, start + 1000);

    expect(first).toStrictEqual({
      tries: 1,
      hold: {
        kind: "provider",
        since: start,
        until: start + 30 * minute,
        times: 1,
        code: "model.rate_limited",
      },
    });
    expect(second).toStrictEqual({ tries: 0, hold: first?.hold });
  });

  it.each([
    ["a provider that is down", down],
    ["a limit it alone is too big for", busy(60)],
    ["an account somebody has to see to", noCredit],
  ])(
    "ends a draft that keeps failing for %s while others are written",
    (_what, error) => {
      // Each time another was written, which ended the hold.
      const tries = Array.from({ length: triesMost }, (_, at) =>
        nextTry(error, { ...fresh, tries: at + 1 }, undefined, start)
      );

      expect(tries.map((next) => next?.tries)).toStrictEqual([
        1,
        2,
        3,
        4,
        undefined,
      ]);
    }
  );

  it("starts a new hold clock and wait when what it waits for changes", () => {
    const afterTwoDays = start + 2 * day;
    const accountHold: Hold = {
      kind: "account",
      since: start,
      until: afterTwoDays,
      times: 200,
      code: "model.provider_out_of_credit",
    };

    expect(nextTry(down, fresh, accountHold, afterTwoDays)).toStrictEqual({
      tries: 1,
      hold: {
        kind: "provider",
        since: afterTwoDays,
        until: afterTwoDays + minute,
        times: 1,
        code: "model.provider_unavailable",
      },
    });
  });

  it("ends and backs off when failures take turns", () => {
    const provider = triedUntil([down, busy(60)]);
    const switching = triedUntil([down, noCredit]);

    expect({
      providerWaits: provider.waits.slice(0, 4),
      providerEnded:
        provider.ended !== undefined &&
        provider.ended <= 1455 &&
        provider.ended >= 1440,
      switching,
    }).toStrictEqual({
      providerWaits: [1, 2, 4, 8],
      providerEnded: true,
      switching: { ended: 4, waits: [1, 1, 1, 1] },
    });
  });

  it("keeps what an account hold says when our own side stumbles once", () => {
    const afterTwoDays = start + 2 * day;
    const accountHold: Hold = {
      kind: "account",
      since: start,
      until: afterTwoDays,
      times: 5,
      code: "model.provider_out_of_credit",
    };

    expect(nextTry(broken, fresh, accountHold, afterTwoDays)).toStrictEqual({
      tries: 1,
      hold: {
        kind: "account",
        since: start,
        until: afterTwoDays + 15 * minute,
        times: 6,
        code: "model.provider_out_of_credit",
      },
    });
  });
});

describe(failureCodeOf, () => {
  it("always has a reason, and one that fits a draft", () => {
    expect(
      [
        noCredit,
        teammateErrors.create("teammate.outside_off"),
        teammateErrors.create("teammate.not_found"),
        broken,
      ].map(failureCodeOf)
    ).toStrictEqual([
      "model.provider_out_of_credit",
      "teammate.outside_off",
      "teammate.changed",
      "teammate.unavailable",
    ]);
  });
});
