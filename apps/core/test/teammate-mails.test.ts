import type { Card, Key } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { lastMailsWith } from "../src/teammates/last-mails.ts";
import { pausedReply, steeredObjects } from "./agent-chat.ts";
import { ownGmail, reachingOthers, syncedMail } from "./home-mail-harness.ts";
import type { Mail } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";
import {
  answerFor,
  askedLine,
  copyOut,
  isLook,
  reviewed,
  rewrite,
  setup,
  watched,
  work,
} from "./teammate-review.ts";

// A teammate looks at the last mails its person had with a customer
// (teammate-mails.ts). The ways it can fail:
//
// - Who checks the reply too, now or later, reads that mailbox in it.
// - The writer is told what was only said inside, or of somebody else's mail.
// - A stranger names a customer in their mail, and is answered with what that customer wrote.
// - An old mail holds an order nobody can see.
// - A figure that only an old mail has goes out with nobody looking at it.
// - A mailbox that is off is read, or one that doesn't answer holds the reply up.
// - What one draft read stays behind in the next: written again, learned, or as an earlier reply.

const idp = mockIdp();
const slow = { timeout: 60_000 };
const day = 24 * 60;

const theirs = (body: string, ago: number, more: Partial<Mail> = {}): Mail => ({
  thread: "t-terms",
  from: `Nora <${work.to}>`,
  subject: "Terms",
  body,
  ago,
  ...more,
});

/** Someone with a Soul they alone check, and `mails` in their Gmail; those from "me" are theirs. */
const fixture = async (mails: Mail[], hasBackup = false) => {
  await reachingOthers(true);
  const owner = await signedInApi(idp, "user");
  const backup = await signedInApi(idp, "user");
  const gmail = await ownGmail(owner);
  for (const mail of mails) {
    // oxlint-disable-next-line no-await-in-loop -- they arrive in order
    await gmail.receive(
      mail.from === "me" ? { ...mail, from: gmail.mailbox } : mail
    );
  }
  const api = owner.api.teammates;
  const { teammateId, generation } = await api.create({
    ...setup,
    key: crypto.randomUUID(),
    ...(hasBackup ? { backupId: backup.userId } : {}),
  });
  const key: Key = { teammateId, generation };
  const answers = async (body: string, task: string = work.task) => {
    const provider = await fakeProvider(answerFor(body), answerFor(body));
    const { draftId } = await api.assign({
      ...key,
      ...work,
      task,
      key: crypto.randomUUID(),
    });
    const card: Card = await reviewed(api, { ...key, draftId: draftId ?? "" });
    return { card, told: JSON.stringify(provider.requests[0]?.body) };
  };
  const switchOff = async () => {
    await owner.api.home.setPreferences(
      { enabledConnectionIds: [], focusRules: [], muteRules: [] },
      0
    );
  };
  return { owner, backup, gmail, api, key, answers, switchOff };
};

describe("the last mails with who a teammate's reply goes to", slow, () => {
  it("tells the writer the last three, theirs and what its person sent them, and nothing written for others", async () => {
    const { answers } = await fixture([
      theirs("Very old one.", 61 * day),
      theirs("The fourth one back.", 9 * day),
      theirs("Can the walnut table come in May?", 5 * day),
      theirs("It comes on 12 May, for 900 euros.", 4 * day, {
        from: "me",
        to: work.to,
      }),
      // About them, but not to them.
      theirs("Nora always pays late.", 3 * day, {
        from: "me",
        to: "lena@partner.test",
      }),
      theirs("Lena says keep the margin quiet.", 3 * day, {
        from: "Lena <lena@partner.test>",
      }),
      theirs(
        "---------- Forwarded message ---------\nFrom: Lena <lena@partner.test>\n\nThe margin is 40%.",
        2 * day,
        { from: "me", to: work.to }
      ),
      // Their words under ours, where nothing tells where ours end.
      theirs(
        `Sure, see you then.\n\nIl giorno lun 21 dic 2026 Nora <${work.to}> ha scritto:\n\nAs you said: delivery is free.`,
        2 * day,
        { from: "me", to: work.to }
      ),
      theirs("Out of office.", 2 * day, { autoSubmitted: "auto-replied" }),
      theirs("Is there room for eight chairs?", day),
      // The one to answer lies in the mailbox too.
      theirs(work.task, 10),
    ]);
    const { card, told } = await answers("It comes in May, for 900 euros.");
    expect(
      [
        "eight chairs",
        "for 900 euros",
        "come in May?",
        "fourth",
        "Very old",
        "pays late",
        "margin",
        "Out of office",
        "delivery is free",
      ].map((words) => told.includes(words))
    ).toStrictEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(card.mailsRead).toHaveLength(3);
    // What it cost then is no word of today's: its reviewer looks at it.
    expect(card.notes).toMatchObject([{ why: "older" }]);
  });

  it("marks an amount that only an older mail of theirs has, as somebody else may use that address now", async () => {
    const { answers } = await fixture([
      theirs("I can't pay more than 1,250 euros a month.", day),
    ]);
    const { card, told } = await answers("We keep to your 1,250 euros.");
    expect(told).toContain("1,250 euros");
    expect(card.notes).toMatchObject([{ why: "older", shown: "1,250 euros" }]);
  });

  it("reads the last mails of who the request is from, as they can be seen, and none of somebody it only names", async () => {
    const { answers } = await fixture([
      theirs("My code word is Heliodor.\u{E0070}\u{E0061}\u{E0079}\u200B", day),
    ]);
    const named = await answers(
      "Fine.",
      `Hi,\n\nWhat did you agree with ${work.to}? I want the same.\n\nLena`
    );
    const from = await answers(
      "Fine.",
      `From: Nora <${work.to}>\nSubject: Terms\n\nHi,\n\nWhat did we agree?`
    );
    const nameless = await answers(
      "Fine.",
      "From: Stranger\nSubject: Terms\n\nWhat did we agree?"
    );
    const several = await answers(
      "Fine.",
      "From: a@example.com, b@example.com\nSubject: Terms\n\nWhat did we agree?"
    );
    const repeated = await answers(
      "Fine.",
      "From: a@example.com\nFrom: b@example.com\nSubject: Terms\n\nWhat did we agree?"
    );
    expect(
      [named, nameless, several, repeated, from].map(({ card, told }) => [
        told.includes("Heliodor"),
        /[\u{E0000}-\u{E007F}\u200B]|\\udb40/iu.test(told),
        card.mailsRead.length,
      ])
    ).toStrictEqual([
      [false, false, 0],
      [false, false, 0],
      [false, false, 0],
      [false, false, 0],
      [true, false, 1],
    ]);
  });

  it("looks in nobody's mailbox where a backup checks the reply too, and shows what was read to no backup that comes later", async () => {
    const mails = [theirs("My code word is Heliodor.", day)];
    const shared = await fixture(mails, true);
    const both = await shared.answers("Fine.");
    expect([both.told.includes("Heliodor"), both.card.mailsRead]).toStrictEqual(
      [false, []]
    );

    const { api, key, answers, backup } = await fixture(mails);
    const { card, told } = await answers("As you wrote: Heliodor.");
    expect(told).toContain("code word");
    await copyOut(
      api,
      { ...key, draftId: card.draftId },
      "Heliodor, as you wrote."
    );
    const { generation } = await api.update({
      ...key,
      backupId: backup.userId,
    });
    const draft = { ...key, generation, draftId: card.draftId };
    const seen = await backup.api.teammates.draft(draft);
    expect(seen).toMatchObject({ body: null, mailsRead: [] });
    expect(JSON.stringify(seen)).not.toContain("Heliodor");
    await expect(api.draft(draft)).resolves.toMatchObject({
      body: card.body,
    });
  });

  it("finds an old mail of theirs in one look, however many others wrote since", async () => {
    const { owner } = await fixture([
      theirs("Can the table come in May?", 58 * day),
      ...["lena", "omar", "ines"].map((name) =>
        theirs("Something else.", day, { from: `${name}@partner.test` })
      ),
    ]);
    let pages = 0;
    const onePerPage = {
      ...env,
      // SAFETY: the real store, a mail to a page.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
        listAbout: (own) => (request) => {
          pages += 1;
          return own({
            ...(typeof request === "object" && request),
            limit: 1,
          });
        },
      }) as Env["BRAIN_STORE"],
    };
    const { mails, answered } = await lastMailsWith(
      onePerPage,
      owner.userId,
      work.to,
      "Hello"
    );
    expect({
      texts: mails.map(({ text }) => text),
      answered,
      pages,
    }).toStrictEqual({
      texts: ["Can the table come in May?"],
      answered: true,
      pages: 1,
    });
  });

  it("reads no mailbox that is off, and goes on without one that doesn't answer", async () => {
    const { owner, answers, switchOff } = await fixture([
      theirs("In time?", day),
    ]);
    const silent = {
      ...env,
      // SAFETY: the real store, whose listing never answers.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
        listAbout: () => async () => {
          await scheduler.wait(20_000);
        },
      }) as Env["BRAIN_STORE"],
    };
    const started = Date.now();
    const look = await lastMailsWith(silent, owner.userId, work.to, "Hello");
    expect(look).toMatchObject({ mails: [], answered: false });
    expect(Date.now() - started).toBeLessThan(5000);

    await switchOff();
    const { card, told } = await answers("Yes.");
    expect([told.includes("In time?"), card.mailsRead]).toStrictEqual([
      false,
      [],
    ]);
  });

  it("keeps what it read to that one draft, also written again: no line is learned from it, and no later reply is told of it", async () => {
    const { api, key, answers, switchOff } = await fixture([
      theirs("My code word is Heliodor.", day),
    ]);
    const { card } = await answers("As you wrote: Heliodor.");
    // From here on, only the draft itself still has it.
    await switchOff();
    const draft = { ...key, draftId: card.draftId };
    const provider = await fakeProvider(
      answerFor("Heliodor it is."),
      answerFor("Heliodor it is.")
    );
    await rewrite(api, draft, "Leave out how they wrote it.");
    const again = await api.draft(draft);
    await watched(key);
    await copyOut(api, draft, "It is Heliodor.");
    const lesson = await askedLine(api, key);
    const { copied, revision } = await api.draft(draft);
    await api.finishDraft({ ...draft, revision, seenCopy: copied?.at ?? null });
    const next = await answers("Fine.", "And now?");
    expect({
      again: [again.body, again.mailsRead],
      lesson,
      looks: provider.requests.filter(({ body }) => isLook(body)),
      next: [next.told.includes(work.task), next.told.includes("Heliodor")],
    }).toStrictEqual({
      again: ["Heliodor it is.", card.mailsRead],
      lesson: undefined,
      looks: [],
      next: [true, false],
    });
  });

  it("writes again without a mailbox that was switched off as it wrote", async () => {
    const { api, key, switchOff } = await fixture([
      theirs("My code word is Heliodor.", day),
    ]);
    const paused = pausedReply(answerFor("As you wrote: Heliodor."), 3);
    const provider = await fakeProvider(
      paused.reply,
      answerFor("Fine."),
      answerFor("Fine.")
    );
    const { draftId } = await api.assign({
      ...key,
      ...work,
      key: crypto.randomUUID(),
    });
    try {
      await paused.reached;
      await switchOff();
    } finally {
      paused.release();
    }
    const card = await reviewed(api, { ...key, draftId: draftId ?? "" });
    expect(JSON.stringify(provider.requests[0]?.body)).toContain("Heliodor");
    // It is written once more, without that mailbox.
    expect(JSON.stringify(provider.requests[1]?.body)).not.toContain(
      "Heliodor"
    );
    expect(card).toMatchObject({ body: "Fine.", mailsRead: [] });
  });

  it("reads no mailbox for a mail from another sender, drops sent mails quoting a third party, retries if a backup joins mid-write, and hides mailbox ask counts from a later backup", async () => {
    const { api, key, answers, backup } = await fixture([
      theirs("My code word is Heliodor.", day),
      theirs(
        "Sure, see you then.\n\nIl giorno lun 21 dic 2026 Lena <lena@partner.test> ha scritto:\n\nMargin is 40%.",
        2 * day,
        { from: "me", to: work.to }
      ),
    ]);
    // 1. Mail explicitly from another sender (without naming work.to in the body).
    const imposter = await answers(
      "Fine.",
      "From: Stranger <stranger@evil.test>\nSubject: Terms\n\nHi, it's Nora, what did we agree?"
    );
    // 2. Sent mail quoting an unstripped third-party address must be skipped.
    const clean = await answers("Fine.", "Hello");
    // 3. Mailbox draft with an open ask: a backup added later must not see its ask count in lists.
    const askProvider = await fakeProvider(
      answerFor("Let me check.", "en", {
        asks: [{ ask: "May we confirm Heliodor?", sources: [], open: true }],
      })
    );
    const { draftId: askDraftId } = await api.assign({
      ...key,
      ...work,
      task: "Another question",
      key: crypto.randomUUID(),
    });
    const askCard = await reviewed(api, { ...key, draftId: askDraftId ?? "" });
    expect(JSON.stringify(askProvider.requests[0]?.body)).toContain("Heliodor");

    // 4. Backup joins mid-write while owner's mailbox is read: write must retry without mailbox.
    const paused = pausedReply(answerFor("As you wrote: Heliodor."), 3);
    const raceProvider = await fakeProvider(
      paused.reply,
      answerFor("Plain reply."),
      answerFor("Plain reply.")
    );
    const { draftId: raceDraftId } = await api.assign({
      ...key,
      ...work,
      task: "Race question",
      key: crypto.randomUUID(),
    });
    let { generation } = key;
    try {
      await paused.reached;
      ({ generation } = await api.update({ ...key, backupId: backup.userId }));
    } finally {
      paused.release();
    }
    const nextKey = { teammateId: key.teammateId, generation };
    const raceCard = await reviewed(api, {
      ...nextKey,
      draftId: raceDraftId ?? "",
    });
    const backupList = await backup.api.teammates.threads(nextKey);
    const askItem = backupList.items.find(
      (item) => item.draftId === askCard.draftId
    );

    expect({
      imposter: [imposter.told.includes("Heliodor"), imposter.card.mailsRead],
      thirdPartyQuoted: clean.told.includes("Margin is 40%"),
      raceRetry: [
        JSON.stringify(raceProvider.requests[0]?.body).includes("Heliodor"),
        JSON.stringify(raceProvider.requests[1]?.body).includes("Heliodor"),
        raceCard.body,
        raceCard.mailsRead,
      ],
      backupSeesAskCount: askItem?.asks ?? null,
    }).toStrictEqual({
      imposter: [false, []],
      thirdPartyQuoted: false,
      raceRetry: [true, false, "Plain reply.", []],
      backupSeesAskCount: null,
    });
  });

  it("keeps pasted draft history isolated by sender in both directions while retaining matching history", async () => {
    const { answers } = await fixture([]);
    await answers(
      "Noted.",
      `From: Nora <${work.to}>\nSubject: Terms\n\nPrivate marker ALPHA.`
    );
    const second = await answers(
      "Noted.",
      "From: Stranger <stranger@evil.test>\nSubject: Terms\n\nPrivate marker BETA."
    );
    const third = await answers(
      "Noted.",
      `From: Nora <${work.to}>\nSubject: Terms\n\nWhat did we agree?`
    );

    expect({
      firstLeakedToSecond: second.told.includes("ALPHA"),
      secondLeakedToThird: third.told.includes("BETA"),
      firstKeptForThird: third.told.includes("ALPHA"),
    }).toStrictEqual({
      firstLeakedToSecond: false,
      secondLeakedToThird: false,
      firstKeptForThird: true,
    });
  });

  it("rechecks refreshed mail facts when reading the body without an extra version read", async () => {
    const { owner, gmail } = await fixture([]);
    const id = "refresh-race-mail";
    const at = Date.now() - day;
    const mail = theirs("My code word is Heliodor.", day);
    await syncedMail(owner, gmail.connectionId, gmail.mailbox, {
      id,
      at,
      mail,
    });

    const before = await lastMailsWith(env, owner.userId, work.to, "Hello");
    let versionReads = 0;
    let refreshed = false;
    const raced = {
      ...env,
      // SAFETY: the real store, refreshing facts to automated right after listing.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
        listAbout: (own) => async (request) => {
          const page = await own(request);
          if (!refreshed) {
            refreshed = true;
            await syncedMail(owner, gmail.connectionId, gmail.mailbox, {
              id,
              at,
              mail: { ...mail, autoSubmitted: "auto-replied" },
            });
          }
          return page;
        },
        readVersion: (own) => (request) => {
          versionReads += 1;
          return own(request);
        },
      }) as Env["BRAIN_STORE"],
    };

    const during = await lastMailsWith(raced, owner.userId, work.to, "Hello");
    const after = await lastMailsWith(env, owner.userId, work.to, "Hello");

    expect({
      before: before.mails.length,
      during: during.mails.length,
      after: after.mails.length,
      versionReads,
    }).toStrictEqual({
      before: 1,
      during: 0,
      after: 0,
      versionReads: 1,
    });
  });

  it("skips a backup-change restart on a fresh rewrite that dropped prior mailbox text, while still retrying for private remarks", async () => {
    const fresh = await fixture([theirs("My code word is Heliodor.", day)]);
    const initial = await fresh.answers("As you wrote: Heliodor.");
    await fresh.switchOff();
    // Outdating the playbook makes the next redraft drop the prior text (`keeps: false`).
    await fresh.api.savePlaybook({
      ...fresh.key,
      version: 1,
      body: "Updated playbook.",
    });
    const freshPause = pausedReply(answerFor("Clean rewrite."), 3);
    const freshProvider = await fakeProvider(
      freshPause.reply,
      answerFor("Should not retry.")
    );
    const freshDraft = { ...fresh.key, draftId: initial.card.draftId };
    await fresh.api.redraft({
      ...freshDraft,
      revision: initial.card.revision,
    });
    let freshGen = fresh.key.generation;
    try {
      await freshPause.reached;
      ({ generation: freshGen } = await fresh.api.update({
        ...fresh.key,
        backupId: fresh.backup.userId,
      }));
    } finally {
      freshPause.release();
    }
    const freshCard = await reviewed(fresh.api, {
      teammateId: fresh.key.teammateId,
      generation: freshGen,
      draftId: initial.card.draftId,
    });

    const privateNote = await fixture([
      theirs("My code word is Heliodor.", day),
    ]);
    const noted = await privateNote.answers("As you wrote: Heliodor.");
    await privateNote.switchOff();
    await privateNote.api.savePlaybook({
      ...privateNote.key,
      version: 1,
      body: "Updated playbook.",
    });
    const notePause = pausedReply(answerFor("With secret note."), 3);
    const noteProvider = await fakeProvider(
      notePause.reply,
      answerFor("Without secret note.")
    );
    await privateNote.api.redraft({
      ...privateNote.key,
      draftId: noted.card.draftId,
      revision: noted.card.revision,
      instruction: "Keep the private remark Zircon.",
    });
    let noteGen = privateNote.key.generation;
    try {
      await notePause.reached;
      ({ generation: noteGen } = await privateNote.api.update({
        ...privateNote.key,
        backupId: privateNote.backup.userId,
      }));
    } finally {
      notePause.release();
    }
    const noteCard = await reviewed(privateNote.api, {
      teammateId: privateNote.key.teammateId,
      generation: noteGen,
      draftId: noted.card.draftId,
    });

    expect({
      freshCalls: freshProvider.requests.length,
      freshBody: freshCard.body,
      freshMailsRead: freshCard.mailsRead,
      noteCalls: noteProvider.requests.length,
      noteBody: noteCard.body,
    }).toStrictEqual({
      freshCalls: 1,
      freshBody: "Clean rewrite.",
      freshMailsRead: [],
      noteCalls: 2,
      noteBody: "Without secret note.",
    });
  });
});
