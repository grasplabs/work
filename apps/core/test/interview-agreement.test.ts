import type {
  InterviewApproval,
  InterviewFact,
  InterviewProgress,
  InterviewSaved,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  approve,
  codeOf,
  holdAlarm,
  onLink,
  openedFor,
  revisionsOf,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";

// What counts of an interview (the store's agreement): the person agrees
// to what Stephen wrote down, and only what they agreed to reaches the
// drawing of their work. The model provider is the outside system, faked
// behind connect. The ways it can fail, tried here:
//
// - A fact counting before its person agreed to it, or one they added after
//   counting before they agreed to that too.
// - From the threat model of approval (GRA-329): the page's own `agreed`
//   counting for anything (T2); an edit, or a fact taken out, keeping its
//   approval (T2); an approval sent twice, or its answer lost, making two
//   receipts or drawing again (T3, T7); an approval of a revision no longer
//   kept counting (T3, T8); and what was approved counting after they
//   withdraw (T5).

const fact = (
  id: string,
  record: string,
  more: Partial<InterviewFact> = {}
): InterviewFact => ({
  id,
  tag: "step",
  text: record,
  record,
  share: "team",
  ...more,
});

/** Where their interview is: talking, or agreed to (`completed`). */
const progressOf = (
  person: InterviewProgress["person"],
  facts: InterviewFact[]
): InterviewProgress => ({
  person,
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What did you do this morning?" },
    { from: "person", text: "I weighed the parcels.", typed: true },
  ],
  facts,
  phase: person === "completed" ? "readback" : "story",
  wants: person === "completed" ? "end" : "readback",
  startedAt: Date.now(),
  confirmed: facts.filter(({ agreed }) => agreed === true).length,
  adding: false,
  addedAt: 0,
});

const save = async (
  link: Device,
  version: number,
  progress: InterviewProgress
): Promise<number> => {
  const response = await onLink({ action: "save", ...link, version, progress });
  const saved: InterviewSaved = await response.json();
  if (!saved.saved) {
    throw new Error(`Not saved: version ${saved.version}`);
  }
  return saved.version;
};

/** What the drawing would get from `person` now: whether they're due, and which records. */
const drawingOf = async (person: string) => {
  const store = onboardingStore(env);
  const input = await store.drawInput(person);
  const due = await store.drawsDue();
  return {
    due: due.includes(person),
    records: input?.facts.map(({ record }) => record) ?? [],
  };
};

describe("what counts of an interview", { timeout: 60_000 }, () => {
  // As above: the store's alarm stays out of each test's provider.
  beforeEach(holdAlarm);

  it("is what its person agreed to: a line put right, and what they add later once they agree to it too", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const weigh = fact("f1", "Weigh the parcel.");
    const label = fact("f2", "Write the weight on the label.");

    // Written down, and being summed up: nothing counts yet.
    let version = await save(link, 0, progressOf("progress", [weigh, label]));
    const reading = await drawingOf(person);

    // They put a line right in the conversation: written down anew, with its record.
    const changed = fact("f2", "Write the weight on the parcel.");

    // They agree: the interview is completed, and what they approved, as
    // it stands, is drawn.
    version = await save(
      link,
      version,
      progressOf("completed", [
        { ...weigh, agreed: true },
        { ...changed, agreed: true },
      ])
    );
    await approve(link, [weigh, changed]);
    const agreed = await drawingOf(person);
    const first = await store.drawInput(person);
    await store.drawn(person, first?.generation ?? "");
    const drawn = await drawingOf(person);

    // Back to add something: until they agree to it, it doesn't count.
    const belt = fact("f3", "Put the parcel on the belt.");
    const kept = [
      { ...weigh, agreed: true as const },
      { ...changed, agreed: true as const },
    ];
    version = await save(link, version, {
      ...progressOf("completed", [...kept, belt]),
      adding: true,
    });
    const adding = await drawingOf(person);
    await save(
      link,
      version,
      progressOf("completed", [...kept, { ...belt, agreed: true }])
    );
    await approve(link, [weigh, changed, belt]);
    const added = await drawingOf(person);

    expect({ reading, agreed, drawn, adding, added }).toStrictEqual({
      reading: { due: false, records: [] },
      agreed: {
        due: true,
        records: ["Weigh the parcel.", "Write the weight on the parcel."],
      },
      drawn: {
        due: false,
        records: ["Weigh the parcel.", "Write the weight on the parcel."],
      },
      adding: {
        due: false,
        records: ["Weigh the parcel.", "Write the weight on the parcel."],
      },
      added: {
        due: true,
        records: [
          "Weigh the parcel.",
          "Write the weight on the parcel.",
          "Put the parcel on the belt.",
        ],
      },
    });
  });

  it("is nothing once they delete their interview", async () => {
    const { link, person } = await openedFor();
    const weigh = fact("f1", "Weigh the parcel.", { agreed: true });
    await save(link, 0, progressOf("completed", [weigh]));
    await approve(link, [weigh]);
    const before = await drawingOf(person);
    await onLink({ action: "delete", ...link });
    expect({ before, after: await drawingOf(person) }).toStrictEqual({
      before: { due: true, records: ["Weigh the parcel."] },
      after: { due: false, records: [] },
    });
  });

  it("is never what the page says it agreed to: only what they approved, at the revision it stands at", async () => {
    const { link, person } = await openedFor();
    const weigh = fact("f1", "Weigh the parcel.");
    const label = fact("f2", "Write the weight on the label.");

    // The page says both are agreed to, without approving: nothing counts,
    // and reading it back says so.
    let version = await save(
      link,
      0,
      progressOf("completed", [
        { ...weigh, agreed: true },
        { ...label, agreed: true },
      ])
    );
    const flagged = await drawingOf(person);
    const shown = async () => {
      const session = await onLink({ action: "session", ...link });
      const { progress }: InterviewSession = await session.json();
      return progress?.facts.map(({ id, agreed }) => [id, agreed ?? false]);
    };
    const flaggedShown = await shown();

    // They approve both, as they stand.
    await approve(link, [weigh, label]);
    const approved = await drawingOf(person);
    const approvedShown = await shown();

    // A line changed after, still marked agreed by the page: it counts no
    // more, until they approve it as it is now.
    const changed = fact("f2", "Write the weight on the parcel.");
    version = await save(
      link,
      version,
      progressOf("completed", [
        { ...weigh, agreed: true },
        { ...changed, agreed: true },
      ])
    );
    const edited = await drawingOf(person);
    const editedShown = await shown();
    await approve(link, [weigh, changed]);
    const reapproved = await drawingOf(person);

    // A line taken out counts no more either.
    await save(
      link,
      version,
      progressOf("completed", [
        { ...weigh, agreed: true },
        { ...changed, agreed: true, out: true },
      ])
    );
    const takenOut = await drawingOf(person);

    expect({
      flagged,
      flaggedShown,
      approved,
      approvedShown,
      edited,
      editedShown,
      reapproved,
      takenOut,
    }).toStrictEqual({
      flagged: { due: false, records: [] },
      flaggedShown: [
        ["f1", false],
        ["f2", false],
      ],
      approved: {
        due: true,
        records: ["Weigh the parcel.", "Write the weight on the label."],
      },
      approvedShown: [
        ["f1", true],
        ["f2", true],
      ],
      edited: { due: true, records: ["Weigh the parcel."] },
      editedShown: [
        ["f1", true],
        ["f2", false],
      ],
      reapproved: {
        due: true,
        records: ["Weigh the parcel.", "Write the weight on the parcel."],
      },
      takenOut: { due: true, records: ["Weigh the parcel."] },
    });
  });

  it("answers one receipt however often the same approval comes, and draws nothing again for it", async () => {
    const { link, person } = await openedFor();
    const store = onboardingStore(env);
    const weigh = fact("f1", "Weigh the parcel.");
    await save(link, 0, progressOf("completed", [weigh]));

    const first = await approve(link, [weigh]);
    const firstBody: InterviewApproval = await first.json();
    const input = await store.drawInput(person);
    await store.drawn(person, input?.generation ?? "");
    // The answer was lost: the page asks again, the same.
    const again = await approve(link, [weigh]);
    const againBody: InterviewApproval = await again.json();

    expect({
      first: first.status,
      again: again.status,
      same: JSON.stringify(againBody) === JSON.stringify(firstBody),
      receipt: firstBody.approved
        ? /^rb-[0-9a-f]{32}$/u.test(firstBody.receipt)
        : false,
      drawing: await drawingOf(person),
    }).toStrictEqual({
      first: 200,
      again: 200,
      same: true,
      receipt: true,
      drawing: { due: false, records: ["Weigh the parcel."] },
    });
  });

  it("refuses an approval of what isn't kept, or of nothing that was written down, answering the copy kept", async () => {
    const { link, person } = await openedFor();
    const label = fact("f2", "Write the weight on the label.");
    const changed = fact("f2", "Write the weight on the parcel.");
    const version = await save(link, 0, progressOf("completed", [label]));
    // Another tab saved the change meanwhile; this one approves what it read.
    await save(link, version, progressOf("completed", [changed]));

    const stale = await approve(link, [label]);
    const staleBody: InterviewApproval = await stale.json();
    const unknown = await onLink({
      action: "approve",
      ...link,
      facts: await revisionsOf([fact("f9", "Never written down.")]),
    });

    expect({
      stale: stale.status,
      kept: staleBody.approved
        ? null
        : staleBody.progress?.facts.map(({ record, agreed }) => [
            record,
            agreed ?? false,
          ]),
      unknown: unknown.status,
      drawing: await drawingOf(person),
    }).toStrictEqual({
      stale: 409,
      kept: [["Write the weight on the parcel.", false]],
      unknown: 409,
      drawing: { due: false, records: [] },
    });
  });

  it("is nothing once they withdraw, and they approve nothing more", async () => {
    const { link, person } = await openedFor();
    const weigh = fact("f1", "Weigh the parcel.");
    await save(link, 0, progressOf("completed", [weigh]));
    await approve(link, [weigh]);
    const before = await drawingOf(person);

    const withdrawn = await onLink({ action: "withdraw", ...link });
    const again = await onLink({ action: "withdraw", ...link });
    const [first, second] = [await withdrawn.json(), await again.json()];

    expect({
      before,
      withdrawn: withdrawn.status,
      same: JSON.stringify(first) === JSON.stringify(second),
      after: await drawingOf(person),
      approve: await codeOf(await approve(link, [weigh])),
    }).toStrictEqual({
      before: { due: true, records: ["Weigh the parcel."] },
      withdrawn: 200,
      same: true,
      after: { due: false, records: [] },
      approve: [410, "interview.withdrawn"],
    });
  });
});
