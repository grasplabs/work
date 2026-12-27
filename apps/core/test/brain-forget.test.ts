import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { erasedForGoodAs } from "../src/brain/index.ts";
import { racingDb } from "./apps.ts";
import { losingDb } from "./d1-faults.ts";
import { mockIdp } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedInApi,
  unique,
} from "./sign-in.ts";

// Taking a source, or some things that were said, out of the brain on an
// admin's word (`brain.forgetPreview`, `brain.forget`, core's
// brain/forget.ts). What can go wrong, tried here: someone who isn't an
// admin taking things out, or seeing what would go; a preview that says
// less (or more) than forget takes; words left behind in the stored
// record or in what the brain serves; a removed statement or source
// coming back when it is sent again, or something new resting on it; the
// audit trail keeping what was said; a second call taking or recording
// anything; an import racing removal in either order; a removal cut short
// between batches; a source or statement the brain doesn't hold.

const idp = mockIdp();

/** What one source said, under ids no other test uses. */
const said = (tag: string) => {
  const ids = {
    source: `src-${tag}`,
    other: `src-${tag}-other`,
    tool: `tool-${tag}`,
    blocker: `st-${tag}-1`,
    followUp: `st-${tag}-2`,
    elsewhere: `st-${tag}-3`,
    gap: `gap-${tag}`,
  };
  const words = {
    title: `Finance interview ${tag}`,
    blocker: `Invoices are typed over by hand ${tag}.`,
    followUp: `Typing invoices over still takes a day ${tag}.`,
    elsewhere: `Month end closes late ${tag}.`,
  };
  const records: BrainRecordInput[] = [
    {
      type: "source",
      id: ids.source,
      kind: "interview",
      title: words.title,
      date: "2026-10-20",
      who: "Head of finance",
      how: "Live, 45 minutes",
    },
    {
      type: "source",
      id: ids.other,
      kind: "document",
      title: "Close checklist",
      date: "2026-10-21",
    },
    {
      type: "tool",
      id: ids.tool,
      name: "Exact Online",
      sourceId: ids.source,
    },
    {
      type: "statement",
      id: ids.blocker,
      kind: "blocker",
      text: words.blocker,
      sourceId: ids.source,
      toolIds: [ids.tool],
      pain: "high",
    },
    {
      type: "statement",
      id: ids.elsewhere,
      kind: "blocker",
      text: words.elsewhere,
      sourceId: ids.other,
    },
    {
      type: "statement",
      id: ids.followUp,
      kind: "blocker",
      text: words.followUp,
      sourceId: ids.other,
      followsUp: ids.blocker,
    },
    {
      type: "gap",
      id: ids.gap,
      question: "Who checks the typed invoices?",
      owner: "Controller",
      sourceId: ids.other,
      about: [ids.blocker, ids.elsewhere],
    },
  ];
  return { ids, words, records };
};

/** The ISO day `by` days from `from`. */
const days = (from: Date, by: number): string =>
  new Date(from.getTime() + by * 86_400_000).toISOString().slice(0, 10);

/** Every stored body of the brain's records, as one text. */
const storedText = async (): Promise<string> => {
  const { results } = await env.DB.prepare(
    "SELECT body FROM brain_records"
  ).all<{ body: string }>();
  return results.map(({ body }) => body).join("\n");
};

const wish = (sourceId: string, id: string) =>
  ({
    type: "statement",
    id,
    kind: "wish",
    text: "Automate invoice entry.",
    sourceId,
  }) satisfies BrainRecordInput;

const brainWithDb = async (session: string, DB: D1Database) => {
  const { core } = await openRpc(session, { coreEnv: { ...env, DB } });
  return await core.authenticate().brain;
};

/** A source with enough statements to need a second batch. */
const sourceWithTwoBatches = async () => {
  const admin = await signedInApi(idp, "admin");
  const { ids, records } = said(unique());
  const wishes = Array.from({ length: 41 }, (_, i) =>
    wish(ids.source, `${ids.blocker}-${i}`)
  );
  await admin.api.brain.addRecords([...records, ...wishes]);
  return {
    admin,
    ids,
    target: { source: ids.source },
    statementIds: [ids.blocker, ...wishes.map(({ id }) => id)],
  };
};

/** The next batch lands, but even its retries lose their replies. */
const interruptForget = async (session: string, source: string) => {
  const { db, lost } = losingDb(
    ...Array.from({ length: 3 }, () => /^update "brain_records"/iu)
  );
  const brain = await brainWithDb(session, db);
  await expect(outcome(brain.forget({ source }))).resolves.not.toBe("ok");
  expect(lost()).toBe(3);
};

describe("taking things out of the brain", { timeout: 120_000 }, () => {
  it("takes a source with what was said in it, as its preview said, leaving no words", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { ids, words, records } = said(unique());
    await admin.api.brain.addRecords(records);
    const before = await member.api.brain.read();

    const preview = await admin.api.brain.forgetPreview({ source: ids.source });
    let forgotten: unknown;
    // Taken out on a Wednesday, so its day and its week's Monday differ.
    const wednesday = new Date();
    wednesday.setUTCDate(
      wednesday.getUTCDate() - ((wednesday.getUTCDay() + 4) % 7)
    );
    wednesday.setUTCHours(12, 0, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"], now: wednesday });
    let events: Awaited<ReturnType<typeof auditedDuring>>;
    try {
      events = await auditedDuring(async () => {
        forgotten = await admin.api.brain.forget({ source: ids.source });
      });
    } finally {
      vi.useRealTimers();
    }
    const after = await member.api.brain.read();
    const afterToAdmin = await admin.api.brain.read();
    const stored = await storedText();
    // A member answering the gap reads it as `brain.read` does.
    const answered = await member.api.brain.answerGap(
      ids.gap,
      "The controller."
    );
    const gone = (id: string) =>
      before.statements.some((each) => each.id === id) &&
      !after.statements.some((each) => each.id === id);

    expect({
      preview,
      forgotten,
      // What the preview named is what went, and nothing else.
      wentAsPreviewed: before.statements
        .filter(({ id }) => gone(id))
        .map(({ id }) => id)
        .toSorted(),
      // A member reads every removed interview as one
      // (brain/conversations.ts); an admin each as it was.
      source: after.sources.find(
        ({ id }) => id === "src.conversations-removed.interview"
      ),
      sourceToAdmin: afterToAdmin.sources.find(({ id }) => id === ids.source),
      // What said it after stands on its own; the gap is no longer about it.
      followUp: after.statements.find(({ id }) => id === ids.followUp)
        ?.followsUp,
      gapAbout: after.gaps.find(({ id }) => id === ids.gap)?.about,
      answered: { sourceId: answered.sourceId, about: answered.about },
      wordsLeft: [words.title, words.blocker, "Head of finance"].filter(
        (text) => JSON.stringify(after).includes(text) || stored.includes(text)
      ),
      events: events.map(({ action, actor, target }) => ({
        action,
        actor: actor.type,
        target,
      })),
      eventsHoldWords: JSON.stringify(events).includes(words.blocker),
    }).toStrictEqual({
      preview: {
        source: ids.source,
        statements: [ids.blocker],
      },
      forgotten: preview,
      wentAsPreviewed: [ids.blocker],
      source: {
        id: "src.conversations-removed.interview",
        kind: "interview",
        title: "",
        date: "2026-10-19",
        // Taken out in its week, never on its day.
        removedAt: days(wednesday, -2),
      },
      sourceToAdmin: {
        id: ids.source,
        kind: "interview",
        title: "",
        date: "2026-10-20",
        removedAt: days(wednesday, 0),
      },
      followUp: undefined,
      gapAbout: [ids.elsewhere],
      answered: { sourceId: ids.other, about: [ids.elsewhere] },
      // The gap's question stays: it is the other source's.
      wordsLeft: [],
      events: [
        {
          action: "brain.records.forgotten",
          actor: "person",
          target: { type: "brain_record", id: `source:${ids.source}` },
        },
        {
          action: "brain.records.forgotten",
          actor: "person",
          target: { type: "brain_record", id: `statement:${ids.blocker}` },
        },
      ],
      eventsHoldWords: false,
    });
  });

  it("takes statements alone, keeping their source", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);

    const preview = await admin.api.brain.forgetPreview({
      statements: [ids.elsewhere, ids.followUp],
    });
    await admin.api.brain.forget({ statements: [ids.elsewhere, ids.followUp] });
    const after = await admin.api.brain.read();

    expect({
      preview,
      left: after.statements
        .filter(({ sourceId }) => [ids.source, ids.other].includes(sourceId))
        .map(({ id }) => id),
      other: after.sources.find(({ id }) => id === ids.other)?.title,
    }).toStrictEqual({
      preview: {
        source: null,
        statements: [ids.followUp, ids.elsewhere].toSorted(),
      },
      left: [ids.blocker],
      other: "Close checklist",
    });
  });

  it("takes nothing the second time, records nothing, and never lets it come back", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);
    await admin.api.brain.forget({ source: ids.source });

    let again: unknown;
    const events = await auditedDuring(async () => {
      again = await admin.api.brain.forget({ source: ids.source });
    });
    // Sent again exactly as it was (a retry): left as removed.
    const resent = await admin.api.brain.addRecords(records);
    // Something new resting on what is gone is refused.
    const onGone = await outcome(
      admin.api.brain.addRecords([
        {
          type: "statement",
          id: `${ids.blocker}-new`,
          kind: "wish",
          text: "Something new.",
          sourceId: ids.source,
        },
      ])
    );
    const following = await outcome(
      admin.api.brain.addRecords([
        {
          type: "statement",
          id: `${ids.blocker}-next`,
          kind: "wish",
          text: "Something new.",
          sourceId: ids.other,
          followsUp: ids.blocker,
        },
      ])
    );
    const after = await admin.api.brain.read();

    expect({
      again,
      events: events.length,
      resent,
      onGone,
      following,
      blocker: after.statements.some(({ id }) => id === ids.blocker),
      title: after.sources.find(({ id }) => id === ids.source)?.title,
    }).toStrictEqual({
      again: { source: null, statements: [] },
      events: 0,
      resent: { added: 0, unchanged: records.length },
      onGone: "brain.record_missing",
      following: "brain.record_missing",
      blocker: false,
      title: "",
    });
  });

  it("leaves a replayed source removed even for later records in the same import", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    const source = records.filter(({ id }) => id === ids.source);
    await admin.api.brain.addRecords(source);
    await admin.api.brain.forget({ source: ids.source });

    await expect(admin.api.brain.addRecords(source)).resolves.toStrictEqual({
      added: 0,
      unchanged: 1,
    });
    await expect(
      outcome(
        admin.api.brain.addRecords([...source, wish(ids.source, ids.blocker)])
      )
    ).resolves.toBe("brain.record_missing");
  });

  it("refuses new follow-ups and gaps even when the import replays the forgotten statement first", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    const replay = records.filter(({ id }) => id === ids.blocker);
    await admin.api.brain.addRecords(
      records.filter(({ id }) => id !== ids.followUp && id !== ids.gap)
    );
    await admin.api.brain.forget({ statements: [ids.blocker] });

    const importing = async (newId: string) =>
      await outcome(
        admin.api.brain.addRecords([
          ...replay,
          ...records.filter(({ id }) => id === newId),
        ])
      );
    await expect(importing(ids.followUp)).resolves.toBe("brain.record_missing");
    await expect(importing(ids.gap)).resolves.toBe("brain.record_missing");
  });

  it("refuses the whole import when the source goes after validation", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);
    const brain = await brainWithDb(
      admin.session,
      racingDb(
        async () => await admin.api.brain.forget({ source: ids.source }),
        /^insert into "brain_records"/iu
      )
    );
    const wishes = [
      ...Array.from({ length: 30 }, (_, i) =>
        wish(ids.other, `${ids.elsewhere}-new-${i}`)
      ),
      wish(ids.source, `${ids.blocker}-new`),
    ];
    const events = await auditedDuring(async () => {
      await expect(outcome(brain.addRecords(wishes))).resolves.toBe(
        "brain.record_missing"
      );
    });
    expect(events.map(({ action }) => action)).toStrictEqual([
      "brain.records.forgotten",
      "brain.records.forgotten",
    ]);
    const stored = await storedText();
    for (const { id } of wishes) {
      expect(stored).not.toContain(id);
    }
  });

  it("takes a statement committed just before the source closes", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);
    const late = wish(ids.source, `${ids.blocker}-late`);
    const brain = await brainWithDb(
      admin.session,
      racingDb(
        async () => await admin.api.brain.addRecords([late]),
        /^update "brain_records"/iu
      )
    );
    await expect(brain.forget({ source: ids.source })).resolves.toStrictEqual({
      source: ids.source,
      statements: [ids.blocker, late.id],
    });
    await expect(
      admin.api.brain.forgetPreview({ source: ids.source })
    ).resolves.toStrictEqual({
      source: null,
      statements: [],
    });
  });

  it("retries lost D1 replies without recording a removal twice", async () => {
    const admin = await signedInApi(idp, "admin");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);
    const { db, lost } = losingDb(/^update "brain_records"/iu);
    const brain = await brainWithDb(admin.session, db);
    const events = await auditedDuring(async () => {
      await expect(brain.forget({ source: ids.source })).resolves.toStrictEqual(
        {
          source: ids.source,
          statements: [ids.blocker],
        }
      );
    });
    expect(lost()).toBe(1);
    expect(events.map(({ target }) => target?.id)).toStrictEqual([
      `source:${ids.source}`,
      `statement:${ids.blocker}`,
    ]);
  });

  it("lets a retry finish a partial removal while the clock is taking the same statements", async () => {
    const { admin, ids, target } = await sourceWithTwoBatches();
    // Stop after closing the source, then after the first statement batch.
    await interruptForget(admin.session, ids.source);
    await interruptForget(admin.session, ids.source);
    const left = await admin.api.brain.forgetPreview(target);
    expect(left.statements).toHaveLength(2);
    const events = await auditedDuring(async () => {
      await runClockTask("brain.record_forgets", {
        DB: racingDb(async () => {
          await expect(admin.api.brain.forget(target)).resolves.toStrictEqual(
            left
          );
        }, /^update "brain_records"/iu),
      });
    });
    expect(
      events
        .map(({ actor, target: record }) => `${actor.type}:${record?.id}`)
        .toSorted()
    ).toStrictEqual(left.statements.map((id) => `person:statement:${id}`));
  });

  it("withdraws every searchable passage before interrupted statement cleanup", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = unique();
    const statement = unique();
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "document",
        title: "Hematite shipments",
        date: "2026-10-10",
      },
      {
        type: "statement",
        kind: "rule",
        id: statement,
        sourceId: source,
        text: "Record every cabochon.",
      },
      { type: "tool", id: unique(), sourceId: source, name: "Smithsonite" },
    ]);
    const question = "hematite cabochon smithsonite";
    const before = await admin.api.brainSources.search(question);
    expect(before.items).toHaveLength(3);
    await interruptForget(admin.session, source);
    const pending = await admin.api.brain.forgetPreview({ source });
    const during = await admin.api.brainSources.search(question);
    // The statement and tool still have live bodies. Their parent's
    // withdrawal alone must already close every pin.
    const sources = before.items.map((item) => item.source);
    await expect(
      erasedForGoodAs(env, admin.userId, { sources, memories: [] })
    ).resolves.toStrictEqual({ sources, memories: [] });
    expect({
      statements: pending.statements,
      visible: during.items,
    }).toStrictEqual({ statements: [statement], visible: [] });
    await runClockTask("brain.record_forgets");
    const after = await admin.api.brainSources.search(question);
    expect(after.items).toHaveLength(0);
  });

  it("hides pending statements and lets the clock finish an interrupted source removal", async () => {
    const { admin, ids, target, statementIds } = await sourceWithTwoBatches();

    // Even when the source sorts after the statements it closes.
    await env.DB.prepare(
      "UPDATE brain_records SET position = (SELECT max(position) + 1 FROM brain_records) WHERE id = ?"
    )
      .bind(ids.source)
      .run();
    const events = await auditedDuring(async () => {
      await interruptForget(admin.session, ids.source);
      const pending = await admin.api.brain.forgetPreview(target);
      const during = await admin.api.brain.read();
      const onSource = await outcome(
        admin.api.brain.addRecords([wish(ids.source, `${ids.blocker}-new`)])
      );
      const onStatement = await outcome(
        admin.api.brain.addRecords([
          {
            ...wish(ids.other, `${ids.blocker}-next`),
            followsUp: ids.blocker,
          },
        ])
      );
      expect({
        source: pending.source,
        remaining: pending.statements,
        visible: during.statements.filter(
          ({ sourceId }) => sourceId === ids.source
        ),
        followUp: during.statements.find(({ id }) => id === ids.followUp)
          ?.followsUp,
        gapAbout: during.gaps.find(({ id }) => id === ids.gap)?.about,
        onSource,
        onStatement,
      }).toStrictEqual({
        source: null,
        remaining: statementIds.toSorted(),
        visible: [],
        followUp: undefined,
        gapAbout: [ids.elsewhere],
        onSource: "brain.record_missing",
        onStatement: "brain.record_missing",
      });
      // Another sweep takes the same batch just before this one commits.
      await runClockTask("brain.record_forgets", {
        DB: racingDb(async () => {
          await runClockTask("brain.record_forgets");
        }, /^update "brain_records"/iu),
      });
      const left = await admin.api.brain.forgetPreview(target);
      expect(left.statements).toHaveLength(2);
      await runClockTask("brain.record_forgets");
    });
    expect(
      events
        .map(
          ({ action, actor, target: record }) =>
            `${action}:${actor.type}:${record?.id}`
        )
        .toSorted()
    ).toStrictEqual(
      [
        `brain.records.forgotten:person:source:${ids.source}`,
        ...statementIds.map(
          (id) => `brain.records.forgotten:system:statement:${id}`
        ),
      ].toSorted()
    );
    const { results } = await env.DB.prepare(
      "SELECT id, body FROM brain_records WHERE id IN (SELECT value FROM json_each(?)) AND forgotten_at IS NOT NULL"
    )
      .bind(JSON.stringify(statementIds))
      .all<{ id: string; body: string }>();
    expect(results).toHaveLength(statementIds.length);
    for (const { id, body } of results) {
      expect(JSON.parse(body)).toStrictEqual({ type: "statement", id });
    }
    await expect(admin.api.brain.forgetPreview(target)).resolves.toStrictEqual({
      source: null,
      statements: [],
    });
  });

  it("is refused to anyone but an admin, and for what the brain doesn't hold", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const builder = await signedInApi(idp, "builder");
    const { ids, records } = said(unique());
    await admin.api.brain.addRecords(records);
    // A source and statements at once: neither of the two shapes.
    const malformed = { source: ids.source, statements: [] };

    const outcomes = {
      memberPreview: await outcome(
        member.api.brain.forgetPreview({ source: ids.source })
      ),
      member: await outcome(member.api.brain.forget({ source: ids.source })),
      builder: await outcome(
        builder.api.brain.forget({ statements: [ids.blocker] })
      ),
      unknownSource: await outcome(
        admin.api.brain.forget({ source: `${ids.source}-none` })
      ),
      // The onboarding's sources leave the brain their own way.
      onboardingSource: await outcome(
        admin.api.brain.forget({ source: "src-roster" })
      ),
      // A tool isn't a statement.
      notAStatement: await outcome(
        admin.api.brain.forget({ statements: [ids.tool] })
      ),
      malformed: await outcome(admin.api.brain.forget(malformed)),
    };
    const after = await admin.api.brain.read();

    expect({
      outcomes,
      kept: after.statements.filter(({ sourceId }) => sourceId === ids.source)
        .length,
    }).toStrictEqual({
      outcomes: {
        memberPreview: "role.forbidden",
        member: "role.forbidden",
        builder: "role.forbidden",
        unknownSource: "brain.forget_missing",
        onboardingSource: "brain.forget_missing",
        notAStatement: "brain.forget_missing",
        malformed: "brain.invalid",
      },
      kept: 1,
    });
  });
});
