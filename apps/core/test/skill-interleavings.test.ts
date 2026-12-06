import { beforeEach, describe, expect, it } from "vite-plus/test";

import { mockIdpWith } from "./idp.ts";
import {
  forgetPeople,
  idp,
  innerGroups,
  outers,
  runSequence,
  seeded,
  stepsOf,
  sweepTime,
} from "./skill-interleavings-harness.ts";
import type { Sequence } from "./skill-interleavings-harness.ts";

// Sharing skills, every step of every operation against every other
// (skill-interleavings-harness.ts tells what must hold): the operations on
// a skill shared with the company. Those on a skill shared with a team:
// skill-interleavings-teams.test.ts.

mockIdpWith(idp);

describe("sharing skills, every step against every other", () => {
  // Each test's sessions are its own: people are signed in again for it.
  beforeEach(() => {
    forgetPeople();
  });

  it("holds each finding of review rounds 9 and 10", sweepTime, async () => {
    const findings: Sequence[] = [
      // 1: an approval held while its person asks again and another admin
      // approves the new ask, and with a retirement inside too.
      {
        ops: ["approve", "askAgain", "approve"],
        placements: [{ op: 0, step: 1, kind: "hold", inner: [1, 2] }],
      },
      {
        ops: ["approve", "askAgain", "approve", "retire"],
        placements: [{ op: 0, step: 1, kind: "hold", inner: [1, 2, 3] }],
      },
      // 2: a lost reply of an add (approving's step 6) and of a
      // retirement (retiring's step 6), and a failed record of an add
      // (approving's step 7).
      { ops: ["approve"], placements: [{ op: 0, step: 6, kind: "lose" }] },
      { ops: ["approve"], placements: [{ op: 0, step: 7, kind: "fail" }] },
      { ops: ["retire"], placements: [{ op: 0, step: 6, kind: "lose" }] },
      // 3: a deletion failing after it took the share away, then approving.
      {
        ops: ["delete", "approve"],
        placements: [{ op: 0, step: 2, kind: "fail" }],
      },
      // 4: an approval racing its person's erasure.
      {
        ops: ["approve", "erase"],
        placements: [{ op: 0, step: 3, kind: "hold", inner: [1] }],
      },
      // 5: a removed person's waiting share, then an approval.
      { ops: ["remove", "approve"], placements: [] },
      // A deletion held before its batch while its person is removed and
      // erased: nothing of theirs is written after.
      {
        ops: ["delete", "erase"],
        placements: [{ op: 0, step: 1, kind: "hold", inner: [1] }],
      },
      // Round 10: a newer decision of the text that is live, made while an
      // older one is held at each of its steps: the live text asked again
      // or another person's identical ask, approved; a retirement held the
      // same way; and an approval held over an already retired skill while
      // it is retired again.
      ...Array.from({ length: 10 }, (_, at): Sequence[] => [
        {
          ops: ["approve", "askOld", "approve"],
          placements: [{ op: 0, step: at + 1, kind: "hold", inner: [1, 2] }],
        },
        {
          ops: ["approve", "otherAsk", "approve"],
          placements: [{ op: 0, step: at + 1, kind: "hold", inner: [1, 2] }],
        },
        {
          ops: ["retire", "askOld", "approve"],
          placements: [{ op: 0, step: at + 1, kind: "hold", inner: [1, 2] }],
        },
        {
          ops: ["retire", "approve", "retire"],
          placements: [{ op: 1, step: at + 1, kind: "hold", inner: [2] }],
        },
      ]).flat(),
    ];
    const violations: string[] = [];
    for (const s of findings) {
      // oxlint-disable-next-line no-await-in-loop -- a world at a time
      violations.push(...(await runSequence(s)));
    }
    expect(violations).toStrictEqual([]);
  });

  it(
    "holds when each operation is held at each step while another runs",
    sweepTime,
    async () => {
      const violations: string[] = [];
      let runs = 0;
      for (const outer of outers) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        const steps = await stepsOf(outer);
        for (const group of innerGroups) {
          for (let step = 1; step <= steps; step += 1) {
            // oxlint-disable-next-line no-await-in-loop -- a world at a time
            const found = await runSequence({
              ops: [outer, ...group],
              placements: [
                {
                  op: 0,
                  step,
                  kind: "hold",
                  inner: group.map((_, at) => at + 1),
                },
              ],
            });
            violations.push(...found);
            runs += 1;
          }
        }
      }
      expect({ violations, ran: runs > 0 }).toStrictEqual({
        violations: [],
        ran: true,
      });
    }
  );

  it(
    "holds when each operation fails before, or loses the reply after, each step",
    sweepTime,
    async () => {
      const violations: string[] = [];
      for (const outer of outers) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        const steps = await stepsOf(outer);
        for (let step = 1; step <= steps; step += 1) {
          for (const kind of ["fail", "lose"] as const) {
            // oxlint-disable-next-line no-await-in-loop -- a world at a time
            const found = await runSequence({
              ops: [outer],
              placements: [{ op: 0, step, kind }],
            });
            violations.push(...found);
          }
        }
      }
      expect(violations).toStrictEqual([]);
    }
  );

  it(
    "holds over seeded sequences of three operations and two holds",
    sweepTime,
    async () => {
      const violations: string[] = [];
      for (let seed = 1; seed <= 12; seed += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        violations.push(...(await runSequence(seeded(seed))));
      }
      expect(violations).toStrictEqual([]);
    }
  );
});
