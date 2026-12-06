import { beforeEach, describe, expect, it } from "vite-plus/test";

import { mockIdpWith } from "./idp.ts";
import {
  forgetPeople,
  idp,
  runSequence,
  stepsOf,
  sweepTime,
  teamSweep,
} from "./skill-interleavings-harness.ts";
import type { Op, Sequence } from "./skill-interleavings-harness.ts";

// Sharing skills, every step of every operation against every other
// (skill-interleavings-harness.ts tells what must hold): the team
// operations, with the asker leaving the team at every step. Those on a
// skill shared with the company: skill-interleavings.test.ts.

mockIdpWith(idp);

describe("sharing skills, every step against every other", () => {
  // Each test's sessions are its own: people are signed in again for it.
  beforeEach(() => {
    forgetPeople();
  });

  it(
    "holds each team operation held at each step while the asker leaves the team, or a decision of the same name is made for the company or another team",
    sweepTime,
    async () => {
      const violations: string[] = [];
      let runs = 0;
      const steps = new Map<Op, number>();
      for (const { outer, inner } of teamSweep) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        const of = steps.get(outer) ?? (await stepsOf(outer));
        steps.set(outer, of);
        for (let step = 1; step <= of; step += 1) {
          // oxlint-disable-next-line no-await-in-loop -- a world at a time
          const found = await runSequence({
            ops: [outer, ...inner],
            placements: [
              {
                op: 0,
                step,
                kind: "hold",
                inner: inner.map((_, at) => at + 1),
              },
            ],
          });
          violations.push(...found);
          runs += 1;
        }
      }
      expect({ violations, ran: runs > 0 }).toStrictEqual({
        violations: [],
        ran: true,
      });
    }
  );

  it(
    "holds when each team operation fails before, or loses the reply after, each step",
    sweepTime,
    async () => {
      const violations: string[] = [];
      for (const outer of ["approveTeam", "askTeam", "retireTeam"] as const) {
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
    "holds asking again after leaving the team, refused, then rejoining: the first ask waits again, and is decided",
    sweepTime,
    async () => {
      const violations: string[] = [];
      // As it happens one after another, then with the leave inside each
      // step of the ask.
      const sequences: Sequence[] = [
        { ops: ["leave", "askTeam", "rejoin", "approveTeam"], placements: [] },
      ];
      const steps = await stepsOf("askTeam");
      for (let step = 1; step <= steps; step += 1) {
        sequences.push({
          ops: ["askTeam", "leave", "rejoin", "approveTeam"],
          placements: [{ op: 0, step, kind: "hold", inner: [1] }],
        });
      }
      for (const s of sequences) {
        // oxlint-disable-next-line no-await-in-loop -- a world at a time
        violations.push(...(await runSequence(s)));
      }
      expect({ violations, ran: sequences.length > 1 }).toStrictEqual({
        violations: [],
        ran: true,
      });
    }
  );
});
