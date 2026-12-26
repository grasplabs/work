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
import type { Op, Sequence } from "./skill-interleavings-harness.ts";

// Sharing skills, every step of every operation against every other
// (skill-interleavings-harness.ts tells what must hold): the operations on
// a skill shared with the company. Those on a skill shared with a team:
// skill-interleavings-teams.test.ts.

mockIdpWith(idp);

/**
 * The seeds of each operation's sequences of two holds. Each reaches both:
 * a first hold can end its operation early (a retirement under an approval),
 * and such a sequence, reported because its second hold never ran, needs
 * another seed.
 */
const twoHolds: readonly (readonly [Op, readonly number[]])[] = [
  ["approve", [4, 5, 7, 8]],
  ["askAgain", [12, 14, 15, 18]],
  ["askOld", [19, 23, 25, 27]],
  ["retire", [28, 29, 30, 32]],
  ["delete", [38, 40, 43, 44]],
];

describe("sharing skills, every step against every other", () => {
  // Each test's sessions are its own: people are signed in again for it.
  beforeEach(() => {
    forgetPeople();
  });

  it(
    "holds when a decision meets an erasure, a removal, a failed deletion or a second retirement",
    sweepTime,
    async () => {
      const approving = await stepsOf("approve");
      const sequences: Sequence[] = [
        // An approval held while its person asks again, another admin
        // approves the new ask and the skill is retired.
        {
          ops: ["approve", "askAgain", "approve", "retire"],
          placements: [{ op: 0, step: 1, kind: "hold", inner: [1, 2, 3] }],
        },
        // A deletion failing after it took the share away, then approving.
        {
          ops: ["delete", "approve"],
          placements: [{ op: 0, step: 2, kind: "fail" }],
        },
        // An approval racing its person's erasure.
        {
          ops: ["approve", "erase"],
          placements: [{ op: 0, step: 3, kind: "hold", inner: [1] }],
        },
        // A removed person's waiting share, then an approval.
        { ops: ["remove", "approve"], placements: [] },
        // A deletion held before its batch while its person is removed and
        // erased: nothing of theirs is written after.
        {
          ops: ["delete", "erase"],
          placements: [{ op: 0, step: 1, kind: "hold", inner: [1] }],
        },
        // An approval held at each of its steps over an already retired
        // skill while it is retired again.
        ...Array.from({ length: approving }, (_, at): Sequence => ({
          ops: ["retire", "approve", "retire"],
          placements: [{ op: 1, step: at + 1, kind: "hold", inner: [2] }],
        })),
      ];
      const violations: string[] = [];
      for (const s of sequences) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        violations.push(...(await runSequence(s)));
      }
      expect(violations).toStrictEqual([]);
    }
  );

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
    "holds over seeded sequences of two holds in each operation",
    sweepTime,
    async () => {
      const violations: string[] = [];
      for (const [outer, seeds] of twoHolds) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        const steps = await stepsOf(outer);
        for (const seed of seeds) {
          const sequence = seeded(outer, steps, seed);
          // oxlint-disable-next-line no-await-in-loop -- a world at a time
          violations.push(...(await runSequence(sequence)));
        }
      }
      expect(violations).toStrictEqual([]);
    }
  );
});
