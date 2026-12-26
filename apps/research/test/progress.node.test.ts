import {
  erasedFact,
  factRevision,
  interviewLimits,
  readBackOrder,
  removedLine,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { describe, expect, it } from "vite-plus/test";

import { assessmentOf, discoveryEvidence } from "../src/assessment.ts";
import {
  approveProgress,
  emptyProgress,
  progressStats,
  reviewInput,
  saveProgress,
  sessionOf,
} from "../src/progress.ts";

const fact: InterviewFact = {
  id: "f1",
  tag: "step",
  text: "Check orders",
  record: "Check orders",
  agreed: true,
};
const other = { ...fact, id: "f2", text: "Send orders", record: "Send orders" };
const progress: InterviewProgress = {
  person: "progress",
  told: false,
  mode: "type",
  lines: [
    { from: "stephen", text: "What do you do?" },
    { from: "person", text: fact.text },
  ],
  facts: [fact, other],
  phase: "steps",
  wants: "answer",
  startedAt: 100,
  seenAt: 800,
  awayMs: 200,
  confirmed: 1,
  adding: false,
  addedAt: 0,
};
const participating = () => ({ ...emptyProgress(), consentAt: 50 });

describe("Interview lab progress", () => {
  it("continues a lost reply only from the last writing page", async () => {
    const state = participating();
    const page = { id: "8a644c51-1823-418f-a414-7f46492be2d9", save: 1 };
    const save = { version: 0, progress, page };
    await saveProgress(state, save, 900);
    await expect(saveProgress(state, save, 950)).resolves.toMatchObject({
      saved: false,
      version: 1,
    });
    await expect(
      saveProgress(state, { ...save, page: { ...page, save: 2 } }, 1000)
    ).resolves.toStrictEqual({ saved: true, version: 2 });
    await saveProgress(state, { version: 2, progress }, 1100);
    await expect(
      saveProgress(state, { ...save, page: { ...page, save: 3 } }, 1200)
    ).resolves.toMatchObject({
      saved: false,
      version: 3,
      progress: { told: true, confirmed: 0, readBack: readBackOrder },
    });
  });

  it("approves only a complete match and retries the same revisions in any order", async () => {
    const state = participating();
    await saveProgress(state, { version: 0, progress }, 900);
    const first = { id: fact.id, revision: await factRevision(fact) };
    const second = { id: other.id, revision: await factRevision(other) };
    await expect(
      approveProgress(
        state,
        [first, { ...second, revision: first.revision }],
        950
      )
    ).resolves.toMatchObject({ approved: false, version: 1 });
    expect(state.progress?.facts.map((item) => item.agreed)).toStrictEqual([
      undefined,
      undefined,
    ]);
    const answer = await approveProgress(state, [first, second], 1000);
    expect(answer).toMatchObject({
      approved: true,
      at: new Date(1000).toISOString(),
    });
    await expect(
      approveProgress(state, [second, first], 1100)
    ).resolves.toStrictEqual(answer);
    await saveProgress(
      state,
      {
        version: 1,
        progress: { ...progress, facts: [{ ...fact, share: "team" }, other] },
      },
      1200
    );
    expect(state.progress?.facts.map((item) => item.agreed)).toStrictEqual([
      undefined,
      true,
    ]);
  });

  it("approves what a kept save says they agreed to, and nothing of one it refuses", async () => {
    const state = participating();
    await saveProgress(state, { version: 0, progress, agreed: [fact.id] }, 900);
    await saveProgress(
      state,
      { version: 0, progress, agreed: [fact.id, other.id] },
      950
    );
    expect({
      version: state.version,
      agreed: state.progress?.facts.map((item) => item.agreed),
      receipts: Object.values(state.receipts),
    }).toStrictEqual({
      version: 1,
      agreed: [true, undefined],
      receipts: [new Date(900).toISOString()],
    });
  });

  it("invalidates a pending grade when a pin changes eligibility without changing the receipt", async () => {
    const state = participating();
    await saveProgress(state, { version: 0, progress }, 900);
    const input = [{ id: fact.id, revision: await factRevision(fact) }];
    const unapproved = reviewInput(state);
    const receipt = await approveProgress(state, input, 1000);
    const grading = reviewInput(state);
    expect(grading).not.toBe(unapproved);
    await saveProgress(
      state,
      {
        version: 1,
        progress: { ...progress, facts: [{ ...fact, pin: 0 }, other] },
      },
      1100
    );
    expect(reviewInput(state)).not.toBe(grading);
    await saveProgress(state, { version: 2, progress }, 1200);
    await expect(approveProgress(state, input, 1300)).resolves.toStrictEqual(
      receipt
    );
    expect(reviewInput(state)).not.toBe(grading);
    expect(progressStats(state).corrections).toBe(1);
  });

  it("keeps read-back additions and corrections in the work report through reapproval", async () => {
    const state = participating();
    const added = { ...fact, id: "f3", text: "Pack orders", pin: 0 };
    const corrected = { ...fact, record: "Check paid orders" };
    const spoken = { ...fact, id: "f4", text: "Track orders" };
    const save = async (
      facts: InterviewFact[],
      phase: InterviewProgress["phase"]
    ) =>
      await saveProgress(
        state,
        { version: state.version, progress: { ...progress, facts, phase } },
        900
      );
    const approve = async (facts: InterviewFact[]) =>
      await approveProgress(
        state,
        await Promise.all(
          facts.map(async (item) => ({
            id: item.id,
            revision: await factRevision(item),
          }))
        ),
        1000
      );

    await save([fact, other, added], "steps");
    const receipt = await approve([fact, other, added]);
    const unpinned = { ...fact, id: added.id, text: added.text };
    await save([corrected, other, unpinned, spoken], "readback");
    expect(state.progress?.facts.map((item) => item.agreed)).toStrictEqual([
      undefined,
      true,
      true,
      undefined,
    ]);
    await approve([corrected, spoken]);
    await save([fact, other, unpinned, spoken], "readback");
    await expect(approve([fact, other, unpinned])).resolves.toStrictEqual(
      receipt
    );
    if (!state.progress) {
      throw new Error("Missing saved progress");
    }
    expect(discoveryEvidence(state.progress, state.corrected)).toStrictEqual([
      other.text,
    ]);
    expect(
      assessmentOf(state.progress, undefined, undefined, false).discovered
    ).toStrictEqual([fact.text, other.text, added.text, spoken.text]);
  });

  it("tracks additions on the first saved read-back", async () => {
    const state = participating();
    await saveProgress(
      state,
      {
        version: 0,
        progress: {
          ...progress,
          phase: "readback",
          facts: [fact, { ...other, pin: 0 }],
        },
      },
      900
    );
    expect(progressStats(state).corrections).toBe(2);
  });

  it("keeps corrections and approvals tied to current facts through repeated replacements", async () => {
    const state = participating();
    const update = async (item: InterviewFact) =>
      await saveProgress(
        state,
        {
          version: state.version,
          progress: { ...progress, facts: [item, other] },
        },
        900
      );
    await update(fact);
    const original = { id: fact.id, revision: await factRevision(fact) };
    await approveProgress(
      state,
      [original, { id: other.id, revision: await factRevision(other) }],
      1000
    );
    const replace = async (n: number) => {
      const changed = { ...fact, id: `x${n}`, pin: 0 };
      await update(changed);
      await approveProgress(
        state,
        [{ id: changed.id, revision: await factRevision(changed) }],
        1100 + n
      );
    };
    for (let n = 0; n <= interviewLimits.facts; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- every replacement builds on the last approved save
      await replace(n);
    }
    await update(fact);
    expect(state.progress?.facts.map((item) => item.agreed)).toStrictEqual([
      undefined,
      true,
    ]);
    expect(progressStats(state).corrections).toBe(0);
    const answer = await approveProgress(state, [original], 2000);
    await expect(
      approveProgress(state, [original], 2100)
    ).resolves.toStrictEqual(answer);
    expect(Object.keys(state.receipts).length).toBeLessThanOrEqual(
      interviewLimits.facts
    );
  });

  it("refuses a taken-out fact even at its original revision", async () => {
    const state = participating();
    const revision = await factRevision(fact);
    await saveProgress(
      state,
      {
        version: 0,
        progress: { ...progress, facts: [{ ...fact, out: true }] },
      },
      900
    );
    await expect(
      approveProgress(state, [{ id: fact.id, revision }], 1000)
    ).resolves.toMatchObject({ approved: false, version: 1 });
  });

  const completed: InterviewProgress = {
    ...progress,
    person: "completed",
    wants: "end",
    facts: [fact, { ...other, out: true }],
    lines: [
      removedLine({ from: "stephen", text: "What do you do?" }),
      ...progress.lines.slice(1),
      { from: "stephen", text: "Thanks" },
    ],
  };

  it("refuses to restore erased lines or facts", async () => {
    const state = participating();
    await saveProgress(state, { version: 0, progress }, 900);
    await saveProgress(state, { version: 1, progress: completed }, 1000);
    expect(state.progress?.facts[1]?.text).toBe("");
    await expect(
      saveProgress(
        state,
        { version: 2, progress: { ...completed, lines: progress.lines } },
        1100
      )
    ).resolves.toMatchObject({ saved: false });
    await expect(
      saveProgress(
        state,
        { version: 2, progress: { ...completed, facts: progress.facts } },
        1100
      )
    ).resolves.toMatchObject({ saved: false });
  });

  it("keeps the first completion, feedback and line times through ratings", async () => {
    const state = participating();
    await saveProgress(state, { version: 0, progress }, 900);
    await saveProgress(state, { version: 1, progress: completed }, 1000);
    state.feedback = "Helpful";
    await saveProgress(
      state,
      {
        version: 2,
        progress: { ...completed, facts: [fact, erasedFact(other)], rating: 4 },
      },
      1200
    );
    expect(state.completedAt).toBe(1000);
    expect(state.lineTimes).toStrictEqual([null, 900, 1000]);
    expect(progressStats(state)).toStrictEqual({
      turns: 1,
      facts: 1,
      corrections: 1,
      rating: 4,
      durationMs: 500,
    });
    expect(
      sessionOf(
        state,
        {
          name: "Sam Lee",
          company: "",
          title: "",
          team: "Sales",
          kind: "own",
          locale: "en",
          version: "v1",
          retentionDays: 1,
        },
        86_400_000
      )
    ).toMatchObject({
      name: "Sam",
      feedback: "Helpful",
      version: 3,
      closes: "1970-01-02",
    });
  });

  it("rejects malformed saves and approvals before changing state", async () => {
    const state = participating();
    await expect(
      saveProgress(
        state,
        { version: 0, progress: { ...progress, rating: 6 } },
        900
      )
    ).rejects.toMatchObject({ code: "interview.invalid" });
    await expect(approveProgress(state, [], 1000)).rejects.toMatchObject({
      code: "interview.invalid",
    });
    expect(state).toStrictEqual(participating());
  });
});
