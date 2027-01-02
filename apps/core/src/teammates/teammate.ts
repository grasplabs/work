import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { unresolvedPlaceholdersOf } from "@grasp-os/shared/home-skills";
import { allInOrder } from "@grasp-os/shared/in-order";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  cleanTeammateText,
  factsMax,
  replyTextMax,
  teammateErrors,
  teammateInputs,
} from "@grasp-os/shared/teammates";
import type {
  Card,
  Decision,
  Input,
  Key,
  Mailbox,
  Profile,
  Reason,
  Receipt,
  Setup,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { mayReadWorkflowData } from "../apps/provenance.ts";
import { ObjectOutbox } from "../audit/object-outbox.ts";
import {
  emailHashOf,
  emailKeyVersion,
  normalizedEmail,
} from "../auth/erased-people.ts";
import { memberOf } from "../connections/person.ts";
import { migrateOnWake } from "../db/migrate.ts";
import migrations from "../db/teammate/migrations/migrations.js";
import type { Check, Evidence } from "../home/company-evidence.ts";
import { wakeFor } from "../platform/alarms.ts";
import { CoreObject } from "../platform/durable-objects.ts";
import {
  asksOf,
  changeProfile,
  checkAddresses,
  copyOf,
  draftVisibility,
  eraseProfile,
  erasing,
  eventFor,
  giveWork,
  lookupGone,
  personEdges,
  personIn,
  refuse,
  requestDigest,
  requireTeammate,
  reviewsTeammate,
  visibleAsks,
  workflowSeenBy,
  workflowsShown,
} from "./access.ts";
import type { Row } from "./access.ts";
import { cardOf, unedited, withheld } from "./card.ts";
import type { Around } from "./card.ts";
import {
  changedToo,
  correctedOf,
  openLineOf,
  refusedLinesOf,
  requireReplies,
  showsLine,
} from "./corrections.ts";
import {
  copiedMail,
  copyIn,
  deliveryOf,
  editBy,
  editorsIn,
  editorsOf,
  isLocked,
  mailOf,
  messageOf,
  rewrittenBy,
  wentOut,
} from "./delivery.ts";
import type { Mail, Outcome } from "./delivery.ts";
import {
  aboutOf,
  askCheckOf,
  becameOf,
  behindRow,
  saysEach,
  summary,
} from "./draft-list.ts";
import type { Summary, SummaryRow } from "./draft-list.ts";
import {
  draftMoved,
  dropWritten,
  keepAsked,
  nextVersion,
  projectGraceMs,
  removeText,
  unask,
} from "./draft-steps.ts";
import {
  askersOf,
  audience,
  draftOf,
  editorGone,
  fields,
  filesOf,
  isClosed,
  iso,
  jobOf,
  noSources,
  ownerGone,
  proofOf,
  restsOf,
  stored,
  teammateIdOf,
  writtenBy,
  wroteOf,
} from "./draft.ts";
import type { Draft, Gone, Job } from "./draft.ts";
import { forgetPerson } from "./forget-person.ts";
import { historyOf } from "./history.ts";
import { edgesTo, isOutside, pageOf, targetOf, unaddressed } from "./input.ts";
import type { Target } from "./input.ts";
import {
  bookOf,
  bookStands,
  everHeld,
  factsBy,
  holdsWhole,
  proofHolds,
  stillNoted,
} from "./knowledge.ts";
import type { Book } from "./knowledge.ts";
import type { Taught } from "./lessons.ts";
import {
  actor,
  lookUpFor,
  mailboxFor,
  requireFound,
  reviewersOf,
} from "./looked-up.ts";
import { deleteDrafts, oldDrafts, unlistDeleted } from "./old-drafts.ts";
import { projectDraft } from "./projection.ts";
import {
  evidenceOf,
  goneOf,
  mayReadFound,
  namesOf,
  requireReadable,
  requireWorkflowShown,
} from "./readable.ts";
import { draftFor, reach } from "./requests.ts";
import {
  aboutStill,
  firstAsked,
  keepsPrior,
  previousFoundOf,
  redraftJobOf,
  requireRedraft,
  rewritingOf,
  writtenOn,
} from "./rewriting.ts";
import { ofWorkflows, openOf, tallyOf } from "./tally.ts";
import {
  failureCodeOf,
  nextTry,
  patiently,
  quarterMs,
  triesMost,
} from "./tries.ts";
import type { Hold } from "./tries.ts";
import type { Fact, Proof, Reference } from "./writing.ts";

/** How long one draft may take to write: past it its writer hangs, and it is begun again. */
const leaseMs = 300_000;
/** How soon the alarm looks whether a restart left drafts nobody writes. */
const beatMs = 60_000;
/** How many are written at once, however many wait. */
const writingMost = 8;
/**
 * How many bytes of files those may hold together: each has them several
 * times over in the object's 128 MB.
 */
const writingFilesMost = 1024 * 1024;
/** Where the object keeps its `Hold`. */
const holdKey = "hold";
/** How long an approved reply waits before it is sent, for its reviewer to undo it. */
const undoMs = 5000;
/** How long an approved reply that nobody could check, or ask after, is tried again. */
const sendMostMs = 15 * 60_000;
interface Cleanup {
  kind: string;
  lookup: string;
  operation_id: string;
  teammate_id: string;
}
/** What `#look` returns: whose work in a draft is erased, and whether its lookup may still be read. */
interface Look {
  gone: Gone;
  found: Check;
}
/**
 * What a person says in a chat of the mail in `task`: a note to follow, from
 * whoever checks the teammate's drafts. Anyone else may ask, but not say how
 * it answers: their words stay with the mail, as in the form.
 */
const notedOf = (own: string, task: string, checks: boolean) => {
  if (own === "") {
    return { note: null, asked: task };
  }
  return checks
    ? { note: own, asked: task }
    : { note: null, asked: `${own}\n\n${task}` };
};
export class Teammate extends CoreObject {
  readonly #sql = this.ctx.storage.sql;
  readonly #outbox: ObjectOutbox;
  #tail = Promise.resolve(true);
  /** Who writes which draft now; one that is stopped keeps nothing of its answer. */
  readonly #writers = new Map<string, AbortController>();
  /** What each of them writes from, once it is known. A restart forgets it, as it does the writer. */
  readonly #reading = new WeakMap<AbortSignal, readonly Evidence[]>();
  /** The replies it looks at now for what they teach (`#learn`); a restart ends the look and forgets it here. */
  readonly #looks = new Set<{ draftId: string }>();
  /**
   * The revision of a draft whose text someone was last shown, its evidence
   * checked for them. An answer to what they do with it repeats that text to
   * them alone: it asks for no evidence itself. A restart forgets it, and
   * their next read shows the text again.
   */
  readonly #shown = new Map<string, number>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    this.#outbox = new ObjectOutbox(ctx, this.env, () => {
      this.#wake();
    });
    // Nobody writes yet in an object that only just began (`#expire`).
    this.#sql.exec(
      "update drafts set lease_until=0 where state='writing' and lease_until>0"
    );
  }
  async #serial<T>(run: () => Promise<T> | T): Promise<T> {
    const before = this.#tail;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#tail = promise;
    await before;
    try {
      return await run();
    } finally {
      resolve(true);
    }
  }
  #wake() {
    const now = Date.now();
    const beat = now + beatMs;
    const hold = this.#hold();
    // While somebody writes, stay a minute from now so a restart is noticed
    // without spinning on a hold whose moment already passed. Otherwise a
    // waiting draft's moment is fixed, so other work on the Soul can't push it.
    const waiting = this.#writers.size > 0 ? beat : (hold?.until ?? now);
    wakeFor(this.ctx, [
      () => this.#outbox.nextWake(),
      () =>
        this.#sql
          .exec<{ at: number | null }>(
            "select min(at) at from (select min(sync_due) at from drafts union all select min(mail_due) from drafts union all select min(case when lease_until is not null then min(lease_until,?1) when ?2=0 and body is not null and ?4 is not null then min(?3,max(updated_at,?4)+?5) else ?3 end) from drafts where state='writing' union all select prepare_until from meta)",
            beat,
            this.#writers.size,
            waiting,
            hold?.since ?? null,
            quarterMs
          )
          .one().at,
    ]);
  }
  /** What the teammate waits for. One nobody asked after for long is over: a new failure starts afresh. */
  #hold() {
    const hold = this.ctx.storage.kv.get<Hold>(holdKey);
    return hold !== undefined && hold.until + quarterMs > Date.now()
      ? hold
      : undefined;
  }
  #commit<T>(event: AuditEvent, write: () => T): T {
    this.#outbox.refuseWhenFull();
    const result = this.ctx.storage.transactionSync(() => {
      const value = write();
      this.#outbox.add(event);
      return value;
    });
    this.#outbox.deliverSoon();
    this.#wake();
    return result;
  }
  prepare(id: string, body: string, until: number) {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        "insert into meta(singleton,teammate_id,next_version,prepare_until) values(1,?,0,?)",
        id,
        until
      );
      this.#sql.exec(
        "insert into playbook_versions(version,body,created_at) values(1,?,?)",
        body,
        Date.now()
      );
    });
    this.#wake();
  }
  async calendar(by: Identity, input: Input<"calendar">): Promise<Profile> {
    const { changeCalendar } = await import("./calendar.ts");
    return await this.#serial(
      async () => await changeCalendar(this.env, by, input)
    );
  }
  async update(by: Identity, input: Input<"update">): Promise<Profile> {
    return await this.#serial(async () => {
      const { profile, interrupt } = await changeProfile(this.env, by, input);
      // What it waited for may be over: a pause, an owner it didn't have.
      if (interrupt) {
        this.ctx.storage.kv.delete(holdKey);
        this.#interrupt();
      } else {
        this.#writeWaiting();
      }
      return profile;
    });
  }
  async erase(by: Identity, input: Key, address?: string): Promise<Receipt> {
    return await this.#serial(
      async () => await eraseProfile(this.env, by, input, address)
    );
  }
  async playbook(
    user: string,
    key: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    const page = pageOf(key);
    const rows = this.#sql
      .exec<Book>(
        "select * from playbook_versions where version<? order by version desc limit ?",
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.limit + 1
      )
      .toArray();
    const result = page.finish(
      rows.map(({ version, body, created_at }) => ({
        version,
        body: cleanTeammateText(body),
        createdAt: iso(created_at),
      })),
      (item) => [item.version, ""]
    );
    await requireTeammate(this.env, user, key, "playbook");
    return result;
  }
  /**
   * The playbook as it stands, for a chat with it of someone who may read
   * it (chat/teammate.ts): read with nothing awaited after the check of
   * their right to it.
   */
  async instructions(
    user: string,
    key: Pick<Key, "teammateId">
  ): Promise<string> {
    await requireTeammate(this.env, user, key, "playbook");
    return bookOf(this.#sql).body;
  }
  async savePlaybook(by: Identity, key: Input<"savePlaybook">) {
    return await this.#serial(async () => {
      await requireTeammate(this.env, by.userId, key, "owner");
      if (bookOf(this.#sql).version !== key.version) {
        return refuse("conflict");
      }
      const version = this.#saveBook(by, key, key.body, false);
      this.#interrupt();
      return { version };
    });
  }
  /**
   * All that lets `user` look at `draft`: they may read what the workflow
   * behind it did and what was looked up for it, they check the teammate's
   * replies (`active`: of one that works now), and nobody the draft is about
   * was erased. `acting`: whoever takes part in it may still act too.
   * Workflows take several questions, so they go first: who may is the last
   * thing asked, and in one. This is asked right before what it allows.
   * Whoever doesn't check its replies was refused before (`requireTeammate`),
   * and heard nothing of the draft. Answers whose work in it is gone, and whether
   * `user` may still read what was looked up for it.
   */
  async #look(
    user: string,
    key: Key,
    draft: Draft,
    active = false,
    acting = active
  ): Promise<Look> {
    await requireWorkflowShown(this.env, draft, user);
    const found = await mayReadFound(this.env, user, draft);
    const { gone } = await requireTeammate(
      this.env,
      user,
      key,
      "review",
      active ? "working" : "any",
      {
        parties: draft,
        acting,
        wrote: wroteOf(draft),
      }
    );
    return { gone, found };
  }
  /**
   * Saves the playbook as its owner has it now, as its next version.
   * `learned`: what was written from the one before still stands (`bookStands`).
   * `settle` settles what it asks its owner: it was asked of the one before.
   * `who` did it, where that is somebody for them.
   */
  #saveBook(
    by: Identity,
    key: Key,
    body: string,
    learned: boolean,
    settle = () => {
      unask(this.#sql);
    },
    who: AuditActor = actorOf(by)
  ) {
    const version = bookOf(this.#sql).version + 1;
    this.#commit(
      eventFor(who, key, "playbook.saved", {
        version,
        ...(learned && { learned }),
      }),
      () => {
        this.#sql.exec(
          "insert into playbook_versions(version,body,updated_by,created_at,learned) values(?,?,?,?,?)",
          version,
          body,
          by.userId,
          Date.now(),
          Number(learned)
        );
        settle();
      }
    );
    return version;
  }
  /**
   * The work its owner `by` gives one that has none yet, kept by `who` for
   * them as they `said` it in a chat with it (chat/teammate-work.ts). Those
   * words are its playbook, below what they wrote there themselves: nothing is
   * made up around them.
   *
   * The two are in two stores, and no write holds both. Their words go first,
   * so a Soul with work always says what that is. Where only they are kept, it
   * has no set work yet but reads them in its chats as any playbook, and its
   * owner sees them in its settings, until they ask again or change them:
   * asked again they stand there once, with what was written under them since
   * as it is (`holdsWhole`). It is done only where all of it stands
   * there: a role alone may be one its owner gave it, for other work. Refused
   * (`teammate.conflict`) only where it has that.
   */
  async takeWork(
    by: Identity,
    who: AuditActor,
    {
      teammateId,
      role,
      starter,
      said,
    }: Pick<Key, "teammateId"> &
      Pick<Setup, "role" | "starter"> & { said: string }
  ): Promise<void> {
    await this.#serial(async () => {
      const row = await requireTeammate(
        this.env,
        by.userId,
        { teammateId },
        "owner"
      );
      const { body: wrote } = bookOf(this.#sql);
      const holds = holdsWhole(wrote, said);
      if (row.role === role && row.starter === starter && holds) {
        // Asked again, as its answer was lost.
        return;
      }
      if (row.role !== "") {
        refuse("conflict");
      }
      if (!holds) {
        const body = wrote.trim() === "" ? said : `${wrote}\n\n${said}`;
        this.#saveBook(
          by,
          { teammateId, generation: row.generation },
          teammateInputs.savePlaybook.shape.body.safeParse(body).data ??
            refuse("invalid"),
          false,
          undefined,
          who
        );
      }
      await giveWork(this.env, by, who, row, { role, starter });
      this.#interrupt();
    });
  }
  /**
   * What `by` tells it for good (chat/teammate-notes.ts), in the words they
   * were shown: a line of the playbook, or a fact about one person.
   */
  async tell(by: Identity, { about, ...note }: Input<"tell">): Promise<void> {
    await (about === null
      ? this.#tellAll(by, note)
      : this.#tellAbout(by, about, note));
  }
  /**
   * Changes one line of the playbook. As with a learned one (`learn`), what
   * waits to be checked stands, unless a line is taken out, or one comes back
   * that any playbook before held (an undo, or told again).
   */
  async #tellAll(
    by: Identity,
    { teammateId, says, replaces }: Omit<Input<"tell">, "about">
  ) {
    const { toldTo } = await import("./lessons.ts");
    await this.#serial(async () => {
      const { generation } = await requireTeammate(
        this.env,
        by.userId,
        { teammateId },
        "owner"
      );
      const book = bookOf(this.#sql);
      const body = toldTo(book.body, { says, replaces }) ?? refuse("conflict");
      if (body === book.body) {
        return;
      }
      const typed = says === null || everHeld(this.#sql, says);
      this.#saveBook(by, { teammateId, generation }, body, !typed);
      if (typed) {
        this.#interrupt();
      }
    });
  }
  /**
   * Keeps a fact about the one person `about` writes from, or forgets the one
   * that `replaces` holds: forgetting asks for no more than the right to
   * check its replies, also while it is paused.
   */
  async #tellAbout(
    by: Identity,
    about: string,
    { teammateId, says, replaces }: Omit<Input<"tell">, "about">
  ) {
    const key = { teammateId };
    const check = async () =>
      await requireTeammate(
        this.env,
        by.userId,
        key,
        "review",
        says === null ? "any" : "working"
      );
    const row = await check();
    const target =
      says === null ? null : await targetOf(this.env, about, row.outside_mail);
    const edges =
      target === null
        ? []
        : [
            ...(await personEdges(this.env, by.userId)),
            ...(await edgesTo(this.env, target)),
          ];
    const hash = target?.hash ?? (await emailHashOf(this.env, about));
    await this.#serial(async () => {
      const { generation } = await check();
      const kept = factsBy(this.#sql, "contact_hash", hash);
      const old = kept.find(({ text }) => text === replaces);
      const fresh =
        says !== null &&
        target !== null &&
        !kept.some(({ text }) => text === says);
      if (old === undefined && !fresh) {
        return;
      }
      if (fresh) {
        if (kept.length >= factsMax) {
          throw teammateErrors.create("teammate.fact_limit");
        }
        await checkAddresses(this.env, teammateId, edges);
        await reach(
          this.env,
          this.#sql,
          { teammateId, generation },
          target,
          edges
        );
      }
      this.#commit(
        eventFor(actorOf(by), { teammateId, generation }, "fact.changed", {
          kept: fresh,
        }),
        () => {
          if (old !== undefined) {
            this.#sql.exec("delete from facts where id=?", old.id);
          }
          if (fresh) {
            this.#sql.exec(
              "insert into facts(id,contact_hash,about_id,person_id,body,created_at) values(?,?,?,?,?,?)",
              `tmfact_${crypto.randomUUID()}`,
              hash,
              target.person,
              by.userId,
              says,
              Date.now()
            );
          }
        }
      );
    });
  }
  /**
   * What it keeps about one person, the oldest first, for `user`, who checks
   * its replies: their right to it is asked after it was read, and before
   * whether that person was erased, which is no colleague's to learn. An
   * erasure hides at once what `cleanup` still has to delete: all of it with
   * whom it is about, and with who said it what they did.
   */
  async facts(
    user: string,
    { teammateId, about }: Input<"facts">
  ): Promise<Fact[]> {
    const hash = await emailHashOf(this.env, about);
    const kept = factsBy(this.#sql, "contact_hash", hash);
    const { gone } = await requireTeammate(
      this.env,
      user,
      { teammateId },
      "review",
      "any",
      {
        parties: { author: null, participant: null, contact_hash: hash },
        acting: false,
        wrote: kept.map(({ by }) => by),
      }
    );
    return kept.filter(({ by }) => !gone.has(by));
  }
  /** Looks what the reply `id`, which just went out, teaches (`#lessonOf`). A look that a restart cuts off isn't made up for. */
  #learn(id: string, by: string | null) {
    if (by === null) {
      return;
    }
    const look = { draftId: id };
    this.#looks.add(look);
    this.ctx.waitUntil(
      (async () => {
        try {
          await this.#lessonOf(id, by);
        } catch (error) {
          log.warn("teammate.lesson_failed", {
            draftId: id,
            ...errorFields(error),
          });
        } finally {
          this.#looks.delete(look);
        }
      })()
    );
  }
  /**
   * Keeps the line that corrections of `id` and others like it teach, for the
   * owner to be asked about: one at a time, in the place of one they may not
   * be shown any more.
   */
  async #lessonOf(id: string, by: string) {
    const draft = draftOf(this.#sql, id);
    const latest = correctedOf(this.#sql, draft);
    if (latest === undefined || draft.lesson !== null) {
      return;
    }
    const key = { teammateId: teammateIdOf(this.#sql) };
    const { owner_id: owner } = await requireTeammate(
      this.env,
      by,
      key,
      "review",
      "working"
    );
    if (owner === null) {
      return;
    }
    /** Whether it asks them something already: a line they may be shown, or may be for all it can tell now. */
    const asks = async () => {
      const open = openLineOf(this.#sql);
      return (
        open !== undefined &&
        (await showsLine(this.env, this.#sql, key, open.from, owner)) !== false
      );
    };
    if (await asks()) {
      return;
    }
    const others = await changedToo(this.env, this.#sql, key, draft, owner);
    const corrected = [
      latest,
      ...others.flatMap((other) => correctedOf(this.#sql, other) ?? []),
    ] as const;
    const no = refusedLinesOf(this.#sql);
    const shown = await Promise.all(
      no.map(
        async ({ from }) =>
          await showsLine(this.env, this.#sql, key, from, owner, true)
      )
    );
    const refused = no.filter((_, at) => shown[at] === true);
    const check = async (from: string[]) => {
      const replies = from.map((each) => draftOf(this.#sql, each));
      return await requireReplies(
        this.env,
        this.#sql,
        key,
        replies,
        owner,
        true
      );
    };
    const row = await check([id]);
    const book = bookOf(this.#sql);
    const { lessonFrom } = await import("./lessons.ts");
    const lesson = await lessonFrom(this.env, {
      owner,
      corrected,
      role: row.role,
      playbook: book.body,
      refused: no.map(({ rule }) => rule),
      told: refused.map(({ rule }) => rule),
      trigger: actor(row),
      provenance: [key.teammateId, id],
      check: async (from) => {
        // Somebody may be erased since they were read.
        await Promise.all(refused.map(async (each) => await check(each.from)));
        const currentRow = await check(from);
        // Cleanup can erase a refused rule or a single remark while
        // leaving a valid correction by somebody else, and a role or
        // playbook edit can make pending instructions stale. Check these
        // snapshots together after the last permission read, including on
        // retries.
        const current = refusedLinesOf(this.#sql);
        const used = corrected.filter((each) => from.includes(each.id));
        const now = used.map(({ id: source }) =>
          correctedOf(this.#sql, draftOf(this.#sql, source))
        );
        if (
          currentRow.role !== row.role ||
          bookOf(this.#sql).version !== book.version
        ) {
          refuse("conflict");
        }
        if (
          refused.some(
            (each) =>
              !current.some(
                (entry) =>
                  entry.draftId === each.draftId && entry.rule === each.rule
              )
          ) ||
          JSON.stringify(now) !== JSON.stringify(used)
        ) {
          refuse("not_found");
        }
      },
    });
    if (lesson === null) {
      return;
    }
    await this.#serial(async () => {
      if (await asks()) {
        return;
      }
      const currentRow = await check(lesson.from);
      const rests = corrected.filter((each) => lesson.from.includes(each.id));
      const drafts = rests.map((each) => draftOf(this.#sql, each.id));
      const now = drafts.map((each) => correctedOf(this.#sql, each));
      if (
        // One that taught a line meanwhile was answered for already.
        drafts.some((each) => each.lesson !== null) ||
        JSON.stringify(now) !== JSON.stringify(rests) ||
        currentRow.role !== row.role ||
        bookOf(this.#sql).version !== book.version ||
        // They said no to something since, which the model wasn't told.
        refusedLinesOf(this.#sql).some(({ draftId }) =>
          no.every((each) => each.draftId !== draftId)
        )
      ) {
        return;
      }
      unask(this.#sql);
      this.#sql.exec(
        "update drafts set lesson=? where id=? and lesson is null",
        JSON.stringify({ ...lesson, state: "open" } satisfies Taught),
        id
      );
    });
  }
  /**
   * Its owner's answer to the line it asked about, or the taking back of one
   * they kept: only of that very line. With a yes, what waits stays as it is.
   * A question that rests on a line taken back goes with it, no other does.
   */
  async learn(
    by: Identity,
    { draftId, rule, replaces, keep, ...key }: Input<"learn">
  ) {
    const { learned, unlearned } = await import("./lessons.ts");
    await this.#serial(async () => {
      await requireReadable(
        this.env,
        key,
        draftOf(this.#sql, draftId),
        by.userId
      );
      const taught = draftOf(this.#sql, draftId).lesson;
      if (keep && taught !== null) {
        const { from } = stored<Taught>(taught, "object");
        await requireReplies(
          this.env,
          this.#sql,
          key,
          from.map((id) => draftOf(this.#sql, id)),
          by.userId
        );
      } else {
        await requireTeammate(this.env, by.userId, key, "owner");
      }
      const { lesson } = draftOf(this.#sql, draftId);
      const {
        state,
        from: _,
        ...line
      } = lesson === null
        ? refuse("conflict")
        : stored<Taught>(lesson, "object");
      const answer = keep ? "kept" : "refused";
      if (
        line.rule !== rule ||
        line.replaces !== replaces ||
        (state === "refused" && keep)
      ) {
        refuse("conflict");
      }
      const answered = () => {
        this.#sql.exec(
          "update drafts set lesson=json_set(lesson,'$.state',?) where id=?",
          answer,
          draftId
        );
      };
      // The playbook changes with a yes, and with taking one back.
      if (keep === (state === "kept")) {
        answered();
      } else {
        const book = bookOf(this.#sql);
        const body =
          (keep ? learned : unlearned)(book.body, line) ?? refuse("conflict");
        // Taking one back is as if they typed the playbook without it.
        this.#saveBook(by, key, body, keep, () => {
          answered();
          const asked = keep ? undefined : openLineOf(this.#sql);
          if (asked !== undefined && learned(body, asked) === null) {
            // It would take the place of what just went: no yes can count.
            unask(this.#sql);
          }
        });
        if (!keep) {
          this.#interrupt();
        }
      }
    });
  }
  /**
   * `by`'s work for the teammate, or, with `run`, a workflow run's for them
   * (workflows/teammate-calls.ts): the draft its step asked for, once for
   * each key, never one someone asked for beside it. A run looked at no form,
   * so it gives no generation and takes the teammate as it is. Nor did a chat
   * (chat/teammate-tools.ts), whose files are read already, whose mail may
   * say no address (`to`), and where the person may say of it, in words of
   * their `own`, how to answer.
   */
  async assign(
    by: Pick<Identity, "userId" | "staff">,
    input: Omit<Input<"assign">, "generation" | "to"> &
      Partial<Key> & { to: string | null },
    run?: { workflow: string; run: string },
    chat?: { own: string; files: Reference[] }
  ): ReturnType<TeammatesApi["assign"]> {
    const { teammateId, subject, task, suggestTimes } = input;
    const seen = { teammateId, generation: input.generation };
    const check = async () =>
      await requireTeammate(this.env, by.userId, seen, "public", "working");
    const request = await requestDigest(this.env, [
      "assign",
      by.userId,
      teammateId,
      input.key,
    ]);
    const hashOf = async (files: readonly Reference[]) =>
      await requestDigest(this.env, [
        input.to === null ? null : normalizedEmail(input.to),
        subject,
        task,
        files.map((file) => [file.name, file.digest]),
        suggestTimes,
        ...(chat ? [chat.own] : []),
      ]);
    if (run !== undefined) {
      // What its step made already stands, whatever the teammate takes now.
      await requireTeammate(this.env, by.userId, seen);
      const made = await draftFor(
        this.env,
        this.#sql,
        teammateId,
        request,
        await hashOf([]),
        null
      );
      if (made !== null) {
        return made;
      }
    }
    const row = await check();
    if (suggestTimes && row.starter !== "demos") {
      return refuse("invalid");
    }
    const thread = `tmthread_${crypto.randomUUID()}`;
    const target =
      input.to === null
        ? unaddressed(thread, row.outside_mail)
        : await targetOf(this.env, input.to, row.outside_mail);
    const { keptWith, references, validateReferences } =
      await import("./writing.ts");
    const files =
      chat?.files ??
      (await references(this.env, input.files, async () => {
        await check();
      }));
    validateReferences(files);
    const { note, asked } = notedOf(
      chat?.own ?? "",
      task,
      reviewsTeammate(row, by.userId)
    );
    const hash = await hashOf(files);
    const edges = [
      ...(await personEdges(this.env, by.userId)),
      ...(await edgesTo(this.env, target)),
    ];
    const job = await this.#serial(async () => {
      // Pin `row.generation` so `outside_mail`, `notedOf` and `draftId` stay as checked.
      const {
        generation,
        owner_id: owner,
        backup_id: backup,
      } = await requireTeammate(
        this.env,
        by.userId,
        { teammateId, generation: row.generation },
        "public",
        "working"
      );
      await checkAddresses(this.env, teammateId, edges);
      // Before an open one in the same words is taken for it: that is another request's.
      if (
        this.#sql
          .exec(
            "select 1 from erasure_cleanup where kind='request' and lookup=?",
            request
          )
          .toArray().length
      ) {
        return refuse("excluded");
      }
      const made = await draftFor(
        this.env,
        this.#sql,
        teammateId,
        request,
        hash,
        run === undefined ? by.userId : null
      );
      if (made !== null) {
        return { ...made, fresh: false };
      }
      if (run !== undefined) {
        // What the run hands over is read by whoever checks the draft. These
        // are of `generation`, which the write below still finds or refuses.
        const may = await Promise.all(
          [owner, backup].map(
            async (person) =>
              person === null ||
              (await mayReadWorkflowData(this.env, run.workflow, person))
          )
        );
        if (may.includes(false)) {
          throw workflowResourceErrors.create("workflow.teammate_may_not_read");
        }
      }
      await reach(
        this.env,
        this.#sql,
        { teammateId, generation },
        target,
        edges
      );
      const id = `tmmsg_${crypto.randomUUID()}`;
      const draftId = `tmdraft_${crypto.randomUUID()}`;
      const now = Date.now();
      this.#commit(
        eventFor(actorOf(by), { teammateId, generation }, "assigned", {
          draftId,
          ...(run === undefined
            ? { origin: chat === undefined ? "form" : "chat" }
            : { origin: "workflow", ...run }),
        }),
        () => {
          this.#sql.exec(
            "insert into threads(id,contact,contact_hash,person_id,audience,subject) values(?,?,?,?,?,?)",
            thread,
            target.address,
            target.hash,
            target.person,
            target.audience,
            subject
          );
          this.#sql.exec(
            "insert into messages(id,thread_id,request_key,input_hash,person_id,workflow,run,body,files,suggest_times) values(?,?,?,?,?,?,?,?,?,?)",
            id,
            thread,
            request,
            hash,
            by.userId,
            run?.workflow ?? null,
            run?.run ?? null,
            asked,
            JSON.stringify(keptWith(files, note)),
            Number(suggestTimes)
          );
          this.#sql.exec(
            "insert into drafts(id,thread_id,message_id,state,revision,job,reasons,sync_version,sync_due,created_at,updated_at) values(?,?,?,'writing',1,?,?,?,?,?,?)",
            draftId,
            thread,
            id,
            JSON.stringify({
              by: by.userId,
              generation,
              redraft: null,
            } satisfies Job),
            JSON.stringify([target.person === null ? "outside" : "internal"]),
            nextVersion(this.#sql),
            now + projectGraceMs,
            now,
            now
          );
        }
      );
      return { id, draftId, fresh: true, existing: false };
    });
    if (job.fresh) {
      this.#writeWaiting();
      await this.#project(job.draftId);
    }
    if (run === undefined) {
      await requireTeammate(this.env, by.userId, seen);
    }
    return {
      id: job.id,
      existing: job.existing,
      // A run is told which it asked for, whatever became of the teammate
      // since; the ID opens nothing by itself.
      draftId:
        run !== undefined || reviewsTeammate(row, by.userId)
          ? job.draftId
          : null,
    };
  }
  /**
   * Begins what waits: other words for a reply first, which somebody sits in
   * front of, then what people asked for before what a workflow did, the
   * longest waiting first. While the teammate holds nothing begins, and
   * after that one, until one is written: then each has its turn, whoever
   * asked, or one that always fails would keep all others from being tried.
   */
  #writeWaiting() {
    const hold = this.#hold();
    const most = hold === undefined ? writingMost : 1;
    while (this.#writers.size < most && (hold?.until ?? 0) <= Date.now()) {
      const [next] = this.#sql
        .exec<{ id: string; files: number }>(
          `with w as (select d.*,m.workflow,iif(json_extract(d.job,'$.alone'),?1+1,octet_length(m.files)) files from drafts d join messages m on m.id=d.message_id where d.state='writing')
           select id,files+(select coalesce(sum(files),0) from w where lease_until is not null) files from w where lease_until is null
           order by ?2 or json_extract(job,'$.redraft') is null,?2 or workflow is not null,sync_version limit 1`,
          writingFilesMost,
          hold === undefined ? 0 : 1
        )
        .toArray();
      // One with many files waits for room rather than let the next go
      // before it, or it would never have its turn.
      if (
        next === undefined ||
        (next.files > writingFilesMost && this.#writers.size > 0)
      ) {
        break;
      }
      this.#sql.exec(
        "update drafts set lease_until=?,job=json_set(job,'$.tries',coalesce(json_extract(job,'$.tries'),0)+1) where id=?",
        Date.now() + leaseMs,
        next.id
      );
      const writer = new AbortController();
      this.#writers.set(next.id, writer);
      this.ctx.waitUntil(this.#writeWith(next.id, writer));
    }
    this.#wake();
  }
  async #writeWith(id: string, writer: AbortController) {
    try {
      await this.#write(id, writer.signal);
    } catch (error) {
      log.error("teammate.writing_unsettled", {
        draftId: id,
        ...errorFields(error),
      });
    } finally {
      if (this.#writers.get(id) === writer) {
        this.#writers.delete(id);
      }
      this.#writeWaiting();
    }
  }
  /** Has whoever writes the draft `id` stop, and gives their place to the next. */
  #stop(id: string) {
    this.#writers.get(id)?.abort();
    return this.#writers.delete(id);
  }
  /** Whether `draft` is still being written as it was when its turn came. */
  #underWay({ id, revision }: Draft, signal: AbortSignal) {
    return (
      !signal.aborted &&
      this.#sql
        .exec(
          "select 1 from drafts where id=? and revision=? and state='writing'",
          id,
          revision
        )
        .toArray().length > 0
    );
  }
  async #write(id: string, signal: AbortSignal) {
    const draft = draftOf(this.#sql, id);
    const { by, generation, redraft } = jobOf(draft);
    const teammateId = teammateIdOf(this.#sql);
    const key = { teammateId, generation };
    const book = bookOf(this.#sql);
    const known = factsBy(this.#sql, "contact_hash", draft.contact_hash);
    const wrote = [
      ...writtenBy(draft),
      ...askersOf(draft),
      ...known.map((fact) => fact.by),
    ];
    const authority = async (people: (string | null)[]) => {
      // It holds that the owner, whom this is written for, may act too.
      const row = await requireTeammate(
        this.env,
        by ?? refuse("changed"),
        { teammateId },
        redraft ? "review" : "public",
        "working",
        { parties: draft, acting: true, wrote: people }
      );
      if (draft.audience === "outside" && row.outside_mail !== "review") {
        refuse("outside_off");
      }
      return row;
    };
    let trigger: AuditActor = { type: "system" };
    try {
      const row = await authority(wrote);
      const { owner_id: reader } = row;
      if (reader === null) {
        throw teammateErrors.create("teammate.no_owner");
      }
      if (
        by === null ||
        draft.contact_hash === null ||
        draft.audience === "former" ||
        draft.author === null
      ) {
        throw teammateErrors.create("teammate.changed");
      }
      const noted = known.filter((fact) => !row.gone.has(fact.by));
      const history = await historyOf(this.env, this.#sql, draft);
      const factIds = [
        ...noted.map((fact) => fact.id),
        ...history.flatMap((earlier) => earlier.noted),
      ];
      const address = draft.contact;
      const reviewers = reviewersOf(row);
      const { soleOnly, ...carried } = writtenOn(
        draft,
        redraft && {
          ...redraft,
          // Forgotten since it was asked for, it is no text to go on with either.
          keeps: redraft.keeps && stillNoted(this.#sql, proofOf(draft)?.noted),
        },
        row.gone,
        reviewers
      );
      const look = mailboxFor(this.env, draft, row, by);
      // Only a mail that was read keeps a new backup out: without one, nothing
      // in the reply is its owner's alone. The text it goes on from may rest on one.
      let readMail = carried.previous?.mailbox !== undefined;
      const mailbox =
        look &&
        (async () => {
          const looked = await look();
          readMail ||= looked.mails.length > 0;
          return looked;
        });
      // All whose words are used now: one erased while this is written stops it,
      // and the next try starts without theirs.
      const told = [
        ...wrote.filter((person) => !row.gone.has(person)),
        ...history.flatMap(({ author, people }) => [author, ...people]),
      ];
      const check = async () => {
        const current = await authority(told);
        if (
          // Erased or forgotten while this is written: the next try starts without it.
          current.gone.size > 0 ||
          !stillNoted(this.#sql, factIds) ||
          current.owner_id !== reader ||
          ((soleOnly === true || readMail) &&
            current.backup_id !== row.backup_id) ||
          current.role !== row.role ||
          !this.#underWay(draft, signal) ||
          !bookStands(this.#sql, book.version)
        ) {
          refuse("conflict");
        }
      };
      const writer = actor(row);
      trigger = writer;
      const { writeDraft } = await import("./writing.ts");
      const written = await writeDraft(this.env, {
        reader,
        initiator: by,
        note: draft.note ?? undefined,
        instruction: redraft?.instruction ?? undefined,
        ...carried,
        noted,
        trigger: writer,
        provenance: [teammateId, id],
        setup: {
          name: row.name,
          role: row.role,
          hue: row.hue,
          shape: row.shape,
          variant: row.variant,
          starter: row.starter,
          playbook: book.body,
          outsideMail: row.outside_mail,
        },
        to: address,
        subject: draft.subject,
        task: draft.task,
        audience: draft.audience,
        files: filesOf(this.#sql, draft),
        history,
        mailbox,
        suggestTimes: draft.suggest_times === 1,
        // A workflow that asks for a draft hands over what it found itself.
        lookUp:
          draft.workflow === null && address !== null
            ? async (lookup) =>
                await lookUpFor(this.env, row, address, lookup, signal)
            : null,
        sample: false,
        reviewers,
        check,
        onReading: (evidence) => {
          this.#reading.set(signal, evidence);
        },
        signal,
        bookVersion: book.version,
      });
      // The answer is paid for, so it outlives a moment of our own database's.
      // What it rests on was asked before that; whoever opens it asks again.
      await patiently(async () => {
        await this.#serial(async () => {
          // Never install an answer after authority or inputs changed.
          await check();
          this.#settle(draft, trigger, key, {
            ...written,
            goesOn: carried.readers !== undefined,
          });
          const hold = this.#hold();
          // One the provider let through says nothing of the wait it asked of the next.
          if (hold?.code !== "model.rate_limited" || hold.until <= Date.now()) {
            this.ctx.storage.kv.delete(holdKey);
          }
        });
      }, signal);
    } catch (error) {
      await this.#serial(() => {
        // A newer decision, an expiry or an erasure stays as it is.
        if (this.#underWay(draft, signal)) {
          this.#failed(draft, trigger, key, error);
        }
      });
    }
    await this.#project(id);
  }
  /** Has `draft` wait for another try after `error`, or ends it where none would help. */
  #failed(
    draft: Draft,
    trigger: AuditActor,
    key: Pick<Key, "teammateId" | "generation">,
    error: unknown
  ) {
    const next = nextTry(
      error,
      {
        tries: jobOf(draft).tries ?? 1,
        askedAt: draft.updated_at,
        kept: draft.body !== null,
      },
      this.#hold(),
      Date.now()
    );
    log.warn("teammate.writing_failed", {
      draftId: draft.id,
      outcome: next === undefined ? "ends" : "waits",
      ...errorFields(error),
    });
    if (next === undefined) {
      this.#settle(draft, trigger, key, null, failureCodeOf(error));
      return;
    }
    if (next.hold !== undefined) {
      this.ctx.storage.kv.put(holdKey, next.hold);
    }
    // At the back, so that one that keeps failing never stops the others.
    this.#sql.exec(
      "update drafts set lease_until=null,sync_version=?,job=json_set(job,'$.tries',?) where id=?",
      nextVersion(this.#sql),
      next.tries,
      draft.id
    );
  }
  /**
   * Keeps what was written for `draft`, or why nothing was. `goesOn`: what was
   * said of the versions before it still counts (`writtenOn`).
   */
  #settle(
    { id, revision }: Draft,
    trigger: AuditActor,
    key: Pick<Key, "teammateId" | "generation">,
    written: { proof: Proof; reasons: Reason[]; goesOn: boolean } | null,
    failureCode: string | null = null
  ) {
    this.#commit(
      eventFor(trigger, key, "draft.written", {
        draftId: id,
        revision: revision + 1,
        outcome: written ? "written" : "writing",
      }),
      () => {
        let failure: Card["failure"] = "writing";
        if (written) {
          const current = draftOf(this.#sql, id);
          if (current.revision !== revision || current.state !== "writing") {
            refuse("conflict");
          }
          const { by, redraft } = jobOf(current);
          const { proof, reasons, goesOn } = written;
          // Read now: who asked for a change may have been erased while it
          // was made. It is there already, unless nothing was that it could
          // stand beside, or that goes with an owner erased meanwhile.
          const was = proofOf(current);
          const before = goesOn ? was : null;
          const asked = before?.asked ?? firstAsked(by, redraft);
          const textGone =
            redraft?.keeps === false ||
            !stillNoted(this.#sql, was?.noted) ||
            before !== was ||
            lookupGone(previousFoundOf(was, redraft), proof.found);
          failure =
            proof.unmatched.length > 0 || proof.unreadableFiles.length > 0
              ? "prices"
              : null;
          this.#sql.exec(
            "update drafts set body=?,proof=?,reasons=? where id=?",
            proof.body || null,
            JSON.stringify({
              ...proof,
              asked: textGone
                ? asked.map((each) => ({ ...each, textGone }))
                : asked,
              stood: before?.stood,
              about: textGone ? undefined : aboutStill(current, proof),
            }),
            JSON.stringify(reasons),
            id
          );
        }
        const { rowsWritten } = this.#sql.exec(
          "update drafts set state='review',job=null,lease_until=null,failure=?,failure_code=? where id=? and revision=? and state='writing'",
          failure,
          failureCode,
          id,
          revision
        );
        if (rowsWritten === 0) {
          refuse("conflict");
        }
        draftMoved(this.#sql, id);
      }
    );
  }
  /** What the teammate currently waits for, while that wait hasn't elapsed. */
  #waitsFor() {
    const hold = this.#hold();
    return hold !== undefined && hold.until > Date.now() ? hold.code : null;
  }
  /** Whether a queued draft is waiting on a hold that names why. */
  #waiting({ state, queued }: Pick<SummaryRow, "state" | "queued">) {
    return state === "writing" && queued === 1 && this.#waitsFor() !== null;
  }
  /** Those of `ids` that are still there. Whoever asks says who may see them (`draftVisibility`). */
  summaries(ids: string[]): Summary[] {
    return this.#sql
      .exec<SummaryRow>(
        `${summary} where d.id in (select value from json_each(?))`,
        JSON.stringify(ids)
      )
      .toArray()
      .map(
        ({
          queued,
          reader: _reader,
          readers: _readers,
          asking: raw,
          ...row
        }) => ({
          ...row,
          ask: askCheckOf(raw),
          waiting: this.#waiting({ state: row.state, queued }),
        })
      );
  }
  async #threads(
    user: string,
    key: Input<"threads">,
    days?: number,
    about = ""
  ) {
    await requireTeammate(this.env, user, key, "review");
    const page = pageOf(key);
    const settled = Number(key.state === "closed");
    // First which of them `user` may see, so that a page is full of those.
    const { shown, unchecked } = await workflowsShown(
      this.env,
      user,
      this.#sql
        .exec<Pick<Draft, "workflow">>(
          // The `+` finds each message's own draft, not every settled one.
          "select distinct m.workflow from messages m where m.workflow is not null and exists(select 1 from drafts d where d.message_id=m.id and +(d.settled_at is not null)=?)",
          settled
        )
        .toArray()
        .map(({ workflow }) => workflow)
    );
    const rows = this.#sql
      .exec<SummaryRow>(
        `${summary} where (d.settled_at is not null)=? and ${ofWorkflows} and ${saysEach} and (d.updated_at,d.id)<(?,?) order by d.updated_at desc,d.id desc limit ?`,
        settled,
        JSON.stringify(shown),
        // Signs alone are looked for as they are, never taken for everything.
        JSON.stringify(about.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [about]),
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.id,
        page.limit + 1
      )
      .toArray();
    const { items, next } = page.finish(rows, (row) => [
      row.updated_at,
      row.id,
    ]);
    // Only count once no erasure still has to clean this store: anything
    // erased before this check has either cleaned it already or is seen here,
    // and anything erased after was still there when asked.
    const tally =
      key.state === "closed" &&
      days !== undefined &&
      (await drizzle(this.env.DB).get<{ ok: number }>(
        sql`select 1 ok where ${erasing(key.teammateId)}`
      )) === undefined
        ? tallyOf(this.#sql, shown, days)
        : undefined;
    const [{ hidden, people }, gone] = await allInOrder([
      draftVisibility(
        this.env,
        user,
        items.map((row) => ({ ...row, teammateId: key.teammateId })),
        items.flatMap((row) => [row.author, row.copied_by, row.decided_by])
      ),
      key.state === "closed"
        ? goneOf(
            this.env,
            ...items.flatMap((row) => [...behindRow(row), row.copied_by])
          )
        : new Set<string | null>(),
      requireTeammate(this.env, user, key, "review"),
    ]);
    const visible = items.filter((row) => !hidden.has(row.id));
    const asks = await visibleAsks(
      this.env,
      user,
      visible.map((row) => ({
        id: row.id,
        state: row.state,
        ask: askCheckOf(row.asking),
      }))
    );
    return {
      next,
      ...(unchecked && { unread: true as const }),
      ...(tally !== undefined && { tally }),
      items: visible.map((row) => ({
        about: aboutOf(row),
        became: becameOf(row, gone),
        byWorkflow: row.workflow !== null,
        item: {
          state: row.state,
          ...(this.#waiting(row) ? { waiting: true as const } : {}),
          ...asksOf(asks.get(row.id)),
          failure: row.failure,
          requester: personIn(people, row.author),
          copied: copyOf(row, people),
          ...deliveryOf(row, people),
          threadId: row.thread_id,
          subject: row.subject,
          contact: row.contact,
          draftId: row.id,
          updatedAt: iso(row.updated_at),
        },
      })),
    };
  }
  async threads(
    user: string,
    key: Input<"threads">
  ): ReturnType<TeammatesApi["threads"]> {
    const { items, ...list } = await this.#threads(user, key);
    return {
      ...list,
      items: items.map(({ item }) => item),
      ...(key.state !== "closed" &&
        key.cursor === undefined &&
        (await this.#asked(user, key))),
    };
  }
  /** What stands beside the work: the line the teammate asks its owner about, or that it is looking for one. */
  async #asked(user: string, key: Pick<Key, "teammateId">) {
    // Before the line: a look that ends meanwhile has kept what it found.
    const looks = [...this.#looks];
    const asked = openLineOf(this.#sql);
    if (
      asked !== undefined &&
      // It can hold a line of the playbook, which is its owner's alone.
      (await showsLine(this.env, this.#sql, key, asked.from, user)) === true &&
      openLineOf(this.#sql)?.draftId === asked.draftId
    ) {
      const { from: _, ...lesson } = asked;
      return { lesson };
    }
    // Told to whom the line would be shown, and to nobody else.
    const shown = await Promise.all(
      looks.map(
        async ({ draftId }) =>
          await showsLine(this.env, this.#sql, key, [draftId], user)
      )
    );
    return shown.includes(true) ? { learning: true as const } : {};
  }
  /**
   * `threads` for a chat of `user`'s, each with whom it is about, what became
   * of it and whether a workflow asked for it: those that say each word of
   * `about` where it is given, and otherwise beside the closed ones what
   * became of all closed in the last `days`. For core alone.
   */
  async threadsForChat(
    user: string,
    key: Input<"threads">,
    days = 7,
    about?: string
  ) {
    return await this.#threads(
      user,
      key,
      about === undefined ? days : undefined,
      about
    );
  }
  /**
   * What became of its drafts in the last `days`, in all since `longer`
   * days ago, and how its open ones stand: numbers alone, so of every
   * workflow's too. For core alone.
   */
  fares(days: number, longer: number) {
    return {
      lately: tallyOf(this.#sql, null, days),
      all: tallyOf(this.#sql, null, longer),
      open: openOf(this.#sql, days),
    };
  }
  async #covered(proof: Proof | null, key: Key, row: Row) {
    const { stillCovered } = await import("./calendar.ts");
    if (proof === null || proof.grantIds.length === 0) {
      return proof;
    }
    if (
      proof.slots.every((slot) => Date.parse(slot.start) > Date.now()) &&
      (await stillCovered(this.env, key, row.owner_id, proof.grantIds))
    ) {
      return proof;
    }
    // A reply asking for availability can stand without its calendar window.
    return proof.slots.length ? null : { ...proof, timesUntil: null };
  }
  async draft(user: string, key: Input<"draft">): Promise<Card> {
    await requireTeammate(this.env, user, key, "review");
    // Before the card, whose read says last whether they may see it at all.
    const reading = await this.#readingOf(user, key.draftId);
    const { card } = await this.#read(user, key, true);
    return card.state === "writing" ? { ...card, reading } : card;
  }
  /** What the draft `id` is being written from now, by name: only what `user` may open themselves. */
  async #readingOf(user: string, id: string): Promise<string[]> {
    const writer = this.#writers.get(id);
    const given = writer && this.#reading.get(writer.signal);
    if (given === undefined) {
      return [];
    }
    const { headingOf, verifyCompanyEvidenceOfEach } =
      await import("../home/company-evidence.ts");
    const states = await verifyCompanyEvidenceOfEach(
      this.env,
      user,
      given.map(({ pin }) => [pin])
    );
    const names = given
      .filter((_, at) => states[at] === "current")
      .map(headingOf);
    return [...new Set(names)].filter((name) => name !== null);
  }
  /**
   * `draft` for a chat of `user`'s, its evidence checked but not read, with
   * what went out of it, whom it is about and what the text it shows rests
   * on. For core alone.
   */
  async draftForChat(user: string, key: Input<"draft">) {
    const { card, shown } = await this.#read(user, key);
    const proof = proofOf(shown);
    return {
      card,
      out: wentOut(shown, card.block),
      about: aboutOf(
        // Nothing is looked up for what a workflow asked for, so one at most.
        {
          ...shown,
          workflow: shown.workflow ?? proof?.found?.workflow ?? null,
        },
        ...writtenBy(shown),
        ...(card.remarks === undefined ? [] : askersOf(shown)),
        ...(card.edit === undefined ? [] : editorsOf(shown))
      ),
      pins: restsOf(proof),
    };
  }
  /** Removes what was written from evidence that is erased for good. */
  async #erased(user: string, key: Key, draft: Draft) {
    await this.#serial(async () => {
      await requireTeammate(this.env, user, key, "review");
      if (draftOf(this.#sql, draft.id).revision !== draft.revision) {
        return;
      }
      this.#commit(
        eventFor({ type: "system" }, key, "draft.erased", {
          draftId: draft.id,
          revision: draft.revision + 1,
        }),
        () => {
          removeText(this.#sql, draft, "erased");
        }
      );
      this.#stop(draft.id);
      this.#writeWaiting();
    });
  }
  /**
   * Removes what was written for `owner`, who left: their access found what
   * it rests on. What a later owner had written on from it stays, as their
   * own access found it too. Answers whether more is left.
   */
  async #ownerLeft(owner: string): Promise<boolean> {
    const drafts = this.#sql
      .exec<
        Pick<Draft, "id" | "audience" | "state"> & { job_by: string | null }
      >(
        `select d.id,d.state,json_extract(d.job,'$.by') job_by,${audience} from drafts d join threads t on t.id=d.thread_id where json_extract(d.proof,'$.reader')=? limit 50`,
        owner
      )
      .toArray();
    if (drafts.length === 0) {
      return false;
    }
    const teammateId = teammateIdOf(this.#sql);
    const generation = await this.env.DB.prepare(
      "select generation from teammates where id=?"
    )
      .bind(teammateId)
      .first<number>("generation");
    this.#commit(
      eventFor(
        { type: "system" },
        { teammateId, generation: generation ?? 1 },
        "drafts.erased",
        { count: drafts.length }
      ),
      () => {
        for (const draft of drafts) {
          removeText(
            this.#sql,
            draft,
            "erased",
            draft.state === "writing" &&
              draft.job_by !== null &&
              draft.job_by !== owner
          );
        }
      }
    );
    for (const draft of drafts) {
      this.#stop(draft.id);
    }
    this.#writeWaiting();
    return drafts.length === 50;
  }
  /**
   * A draft as its reviewer sees it. What was written stays to be read
   * while its evidence may be, changed or not; `fresh` is whether what it
   * was written from still holds, which only using it asks for. Only
   * evidence that is erased takes the text with it. With `sources` its card
   * holds what it was written from; without, only whether that still stands
   * is asked, and no file is read.
   */
  async #read(
    user: string,
    key: Input<"draft">,
    sources = false
  ): Promise<{ card: Card; fresh: boolean; shown: Draft }> {
    const [draft] = this.#sql
      .exec<Draft>(`${fields} where d.id=?`, key.draftId)
      .toArray();
    if (draft === undefined) {
      await requireTeammate(this.env, user, key, "review");
      return refuse("not_found");
    }
    const row = await requireTeammate(this.env, user, key, "review", "any", {
      parties: draft,
      acting: false,
    });
    await requireWorkflowShown(this.env, draft, user);
    const [{ state: stands, from }, around] = await allInOrder([
      evidenceOf(this.env, this.#sql, user, draft, sources),
      this.#around(key, row, draft, user),
    ]);
    const { stateOf } = await import("../home/company-evidence.ts");
    const { gone, found } = await this.#look(user, key, draft);
    const left = ownerGone(draft, gone);
    const checked = stands === null ? null : stateOf([stands, found]);
    const state = left ? "erased" : checked;
    if (state === "unavailable") {
      return refuse("unavailable");
    }
    // Written again after its owner was erased, it is only hidden meanwhile:
    // taking the old text, which it goes on without, would stop that.
    if (state === "erased" && !(left && draft.state === "writing")) {
      await this.#erased(user, key, draft);
      return await this.#read(user, key, sources);
    }
    if (draftOf(this.#sql, draft.id).revision !== draft.revision) {
      // It changed meanwhile: what it is now is read, as whoever acts on it compares its revision.
      return await this.#read(user, key, sources);
    }
    const fresh = state === "current" && around.fresh;
    const hidden = state === "withdrawn" || state === "erased";
    if (hidden) {
      this.#shown.delete(`${user} ${draft.id}`);
    } else {
      this.#shown.set(`${user} ${draft.id}`, draft.revision);
    }
    const shown = hidden ? withheld(draft, state) : unedited(draft, gone);
    return {
      fresh,
      shown,
      card: cardOf(
        row,
        shown,
        { ...around, fresh, gone },
        sources ? filesOf(this.#sql, draft) : [],
        hidden ? noSources : from
      ),
    };
  }
  async #around(
    key: Key,
    row: Row,
    draft: Draft,
    user: string,
    closed = isClosed(draft)
  ): Promise<Around> {
    const writing = await import("./writing.ts");
    const proof = proofOf(draft);
    const covered = closed ? proof : await this.#covered(proof, key, row);
    const sameWays =
      bookStands(this.#sql, proof?.bookVersion) && proof?.role === row.role;
    return {
      previews: writing.previews,
      proof: covered ?? proof,
      fresh:
        covered !== null && sameWays && stillNoted(this.#sql, covered.noted),
      sameWays,
      waitsFor: this.#waitsFor(),
      people: await namesOf(this.env, [
        draft.author,
        draft.copied_by,
        draft.decided_by,
        ...askersOf(draft),
        user,
      ]),
      ...(draft.workflow === null
        ? {}
        : { workflow: await workflowSeenBy(this.env, user, draft.workflow) }),
      outside: isOutside(this.env, draft),
      user,
    };
  }
  /**
   * The answer to what `user` did with a draft that was at `revision`: with
   * its text only where they had been shown it, nothing of whoever is `gone`,
   * and nothing where what was looked up for it may no longer be read.
   */
  #answered(
    user: string,
    row: Row,
    { id, revision }: Pick<Draft, "id" | "revision">,
    around: Around,
    { gone, found }: Look
  ): Card {
    const draft = draftOf(this.#sql, id);
    const key = `${user} ${id}`;
    const erased = ownerGone(draft, gone);
    const hidden = erased || found !== "current";
    const seen = !hidden && this.#shown.get(key) === revision;
    if (hidden) {
      this.#shown.delete(key);
    } else if (seen) {
      this.#shown.set(key, draft.revision);
    }
    let why: Reason[] = [];
    if (erased) {
      why = ["erased"];
    } else if (found === "withdrawn") {
      why = ["withdrawn"];
    }
    const shown = seen ? unedited(draft, gone) : withheld(draft, ...why);
    // Whom it goes to may have been said just now.
    const outside = isOutside(this.env, draft);
    return cardOf(
      row,
      shown,
      { ...around, gone, outside },
      filesOf(this.#sql, draft)
    );
  }
  /** The draft as the reviewer has it before them, written and still to be decided on. */
  #inReview(key: Decision) {
    const current = draftOf(this.#sql, key.draftId);
    if (
      current.revision !== key.revision ||
      current.state !== "review" ||
      current.body === null ||
      isLocked(current)
    ) {
      refuse("conflict");
    }
    return current;
  }
  async copy(
    by: Identity,
    key: Input<"copyDraft">
  ): ReturnType<TeammatesApi["copyDraft"]> {
    const { card } = await this.#read(by.userId, key);
    if (card.revision !== key.revision || !card.actions.includes("copyDraft")) {
      return refuse("conflict");
    }
    const check = async () =>
      await requireTeammate(this.env, by.userId, key, "review", "working");
    await requireFound(
      this.env,
      await check(),
      draftOf(this.#sql, key.draftId)
    );
    if (card.slots.length > 0) {
      const row = await check();
      const { requireFree } = await import("./calendar.ts");
      await requireFree(this.env, actor(row), card.slots, async () => {
        await check();
      });
    }
    return await this.#serial(async () => {
      const draft = draftOf(this.#sql, key.draftId);
      const people = await namesOf(this.env, [draft.copied_by]);
      const { gone, found } = await this.#look(
        by.userId,
        key,
        draft,
        true,
        false
      );
      if (ownerGone(draft, gone)) {
        return refuse("changed");
      }
      if (found !== "current") {
        return refuse(found === "unavailable" ? "unavailable" : "changed");
      }
      const seenCopy = this.#commit(
        eventFor(actorOf(by), key, "draft.copied", {
          draftId: key.draftId,
          revision: key.revision,
          edited: key.body !== card.body,
        }),
        () => {
          const current = this.#inReview(key);
          if (!proofHolds(this.#sql, proofOf(current))) {
            refuse("conflict");
          }
          const seen = copyOf(current, people);
          const at = seen?.at ?? null;
          // A fresh copy may follow your own.
          if (seen && seen.by.userId !== by.userId && key.seenCopy !== at) {
            refuse("copied_by_other");
          }
          return at;
        }
      );
      return {
        text: [key.body, card.block].filter(Boolean).join("\n\n"),
        seenCopy,
      };
    });
  }
  /**
   * Notes that a copy reached the clipboard, and what it says where that
   * isn't what was written: whoever it is for reads those words. It did,
   * whatever has changed since it was allowed.
   */
  async confirmCopy(by: Identity, key: Input<"confirmCopy">): Promise<Card> {
    return await this.#serial(async () => {
      const row = await requireTeammate(this.env, by.userId, key, "review");
      const draft = draftOf(this.#sql, key.draftId);
      // Somebody never shown this revision has their evidence checked as
      // `copyDraft` does; one that can't be checked now is still noted, as
      // it reached the clipboard.
      const shownKey = `${by.userId} ${draft.id}`;
      const isShown = this.#shown.get(shownKey) === key.revision;
      const { state } = isShown
        ? { state: null }
        : await evidenceOf(this.env, this.#sql, by.userId, draft, false);
      const around = await this.#around(key, row, draft, by.userId);
      const look = await this.#look(by.userId, key, draft);
      const { gone, found } = look;
      const current = this.#inReview(key);
      if (
        state === "withdrawn" ||
        state === "erased" ||
        (!isShown && (ownerGone(current, gone) || found === "withdrawn"))
      ) {
        return refuse("conflict");
      }
      const verified =
        !isShown && state !== "unavailable" && found === "current";
      const { text } = key;
      const block = proofOf(current)?.block ?? "";
      const under = block === "" ? "" : `\n\n${block}`;
      if (
        Array.from(text, (point) => point).length >
        replyTextMax + Array.from(under, (point) => point).length
      ) {
        return refuse("invalid");
      }
      const edited = text !== messageOf({ ...current, block }).text;
      this.#commit(
        eventFor(actorOf(by), key, "draft.copy_confirmed", {
          draftId: key.draftId,
          revision: key.revision,
          edited,
        }),
        () => {
          // The clipboard's completion must still match the receipt at
          // authorization, even across your tabs.
          const liveDraft = this.#inReview(key);
          const seen = copyOf(liveDraft, around.people);
          if (key.seenCopy !== (seen?.at ?? null)) {
            refuse("copied_by_other");
          }
          // Only its text is copied, so a subject somebody approved isn't in it.
          const { subject } = liveDraft;
          const before = mailOf(liveDraft);
          const mail = copiedMail(
            before,
            edited ? editBy(before, by.userId, { subject, text }) : undefined
          );
          // The timestamp also identifies this receipt, even for two
          // confirmations in the same millisecond.
          this.#sql.exec(
            "update drafts set copied_by=?,copied_at=max(?,coalesce(copied_at+1,0)),copied_edited=?,mail=? where id=?",
            by.userId,
            Date.now(),
            Number(edited),
            mail && JSON.stringify(mail),
            key.draftId
          );
        }
      );
      // New words at the same revision: nobody else still counts as shown this draft.
      for (const entry of edited ? this.#shown.keys() : []) {
        if (entry !== shownKey && entry.endsWith(` ${draft.id}`)) {
          this.#shown.delete(entry);
        }
      }
      if (verified) {
        this.#shown.set(shownKey, key.revision);
      }
      this.#learn(key.draftId, by.userId);
      return this.#answered(by.userId, row, current, around, look);
    });
  }
  async decide(
    by: Pick<Identity, "userId" | "staff">,
    ...[key, action]:
      | [Input<"redraft">, "redraft" | "dismiss" | "undo"]
      | [Input<"finishDraft">, "finish"]
  ): Promise<Card> {
    const redraft = action === "redraft";
    // Only what is written on needs its evidence: a reply is finished,
    // dismissed or brought back also while the Brain can't answer.
    const previous = redraft ? await this.#read(by.userId, key) : undefined;
    const check = async () => {
      await requireTeammate(this.env, by.userId, key, "review", "working");
    };
    const { keptWith, linesOf, references, validateReferences } =
      await import("./writing.ts");
    const { withTakenOut } = await import("./lessons.ts");
    const added = await references(
      this.env,
      redraft ? (key.files ?? []) : [],
      check
    );
    const { card, stopped } = await this.#serial(async () => {
      const profile = await requireTeammate(
        this.env,
        by.userId,
        key,
        "review",
        redraft ? "working" : "any"
      );
      const draft = draftOf(this.#sql, key.draftId);
      // Read before it is done: after that, nothing may fail and say it wasn't.
      // One brought back is in review again, its times checked as there.
      const around = await this.#around(
        key,
        profile,
        draft,
        by.userId,
        isClosed(draft) && action !== "undo"
      );
      const look = await this.#look(by.userId, key, draft, redraft);
      if (
        draft.revision !== key.revision ||
        (draft.state === "writing" && !redraft && action !== "dismiss") ||
        isLocked(draft) ||
        isClosed(draft) !== (action === "undo")
      ) {
        return refuse("conflict");
      }
      const removed = redraft ? (key.removeFiles ?? []) : [];
      const goesOn =
        redraft && requireRedraft(profile, draft, previous, look.found);
      // Where nothing was written, nothing of it is gone but a file.
      const keeps = keepsPrior(draft, goesOn, removed);
      const now = Date.now();
      const state = {
        redraft: "writing",
        finish: "done",
        dismiss: "dismissed",
        undo: "review",
      }[action];
      const event = {
        redraft: "redrafted",
        finish: "finished",
        dismiss: "dismissed",
        undo: "undone",
      }[action];
      const settled = action === "dismiss" || action === "finish";
      const rewritten = keeps ? rewritingOf(draft, by.userId, key) : undefined;
      const nextJob = redraftJobOf(draft, by.userId, key, redraft, keeps);
      const decider = settled ? by.userId : null;
      const settledAt = settled ? now : null;
      this.#commit(
        eventFor(actorOf(by), key, `draft.${event}`, {
          draftId: draft.id,
          revision: draft.revision + 1,
        }),
        () => {
          if (action === "finish") {
            const copied = copyOf(draftOf(this.#sql, draft.id), around.people);
            if (!copied) {
              throw teammateErrors.create("teammate.not_copied");
            }
            // A second tab can replace the receipt without changing the revision.
            if (key.seenCopy !== copied.at) {
              refuse("copied_by_other");
            }
          }
          // What it asks may rest on what went out of this one.
          if (
            (redraft || action === "dismiss") &&
            openLineOf(this.#sql)?.from.includes(draft.id) === true
          ) {
            unask(this.#sql);
          }
          if (redraft) {
            this.#sql.exec(
              "update drafts set copied_by=null,copied_at=null,copied_edited=null,failure=null,failure_code=null where id=?",
              draft.id
            );
            // Before a file goes, and what was written with it.
            keepAsked(
              this.#sql,
              draft.id,
              {
                by: by.userId,
                text: key.instruction ?? "",
                now: key.body,
              },
              rewritten,
              { linesOf, withTakenOut }
            );
          } else if (draft.state === "writing") {
            // Brought back, it is one that wasn't written.
            this.#sql.exec(
              "update drafts set failure='writing' where id=?",
              draft.id
            );
          }
          if (added.length || removed.length) {
            const current = filesOf(this.#sql, draft);
            if (removed.some((index) => index >= current.length)) {
              refuse("invalid");
            }
            const files = [
              ...current.filter((_, index) => !removed.includes(index)),
              ...added.map((file) => ({ ...file, added: true as const })),
            ];
            validateReferences(files);
            if (removed.length) {
              dropWritten(this.#sql, draft);
            }
            this.#sql.exec(
              "update messages set files=? where id=?",
              JSON.stringify(keptWith(files, draft.note)),
              draft.message_id
            );
          }
          // What was copied is what its reader got, until it is written again.
          const before = mailOf(draftOf(this.#sql, draft.id));
          const mail =
            rewritten === undefined
              ? (redraft ? editorsIn : copyIn)(before)
              : rewrittenBy(before, by.userId);
          const { rowsWritten } = this.#sql.exec(
            "update drafts set mail=?,lease_until=null,state=?,job=?,decided_by=?,settled_at=? where id=? and revision=?",
            mail && JSON.stringify(mail),
            state,
            nextJob,
            decider,
            settledAt,
            draft.id,
            key.revision
          );
          if (rowsWritten === 0) {
            refuse("conflict");
          }
          draftMoved(this.#sql, draft.id, now);
        }
      );
      return {
        stopped: this.#stop(draft.id),
        card: this.#answered(by.userId, profile, draft, around, look),
      };
    });
    if (redraft || stopped) {
      this.#writeWaiting();
    }
    await this.#project(key.draftId);
    return card;
  }
  /**
   * Moves the mail of a draft on, which takes a revision: whoever acts on
   * the one before finds it changed. A claimed send stays due, so that the
   * first alarm after a restart that cut it off finds it.
   */
  #recordMail(
    draft: Draft,
    next: Mail,
    event: AuditEvent,
    decidedBy: string | null,
    to?: Target
  ) {
    const now = Date.now();
    const before = mailOf(draft);
    const { edited, edit, editors, addressed } = before ?? {};
    const signature =
      before?.state === "queued"
        ? before.mailbox?.signature
        : before?.signature;
    const mayBeOut = ["sending", "unknown", "sent"].includes(next.state);
    // What didn't go out goes to nobody yet again, so that a wrong address can be put right.
    const back =
      addressed === true &&
      (next.state === "draft" || next.state === "refused");
    // An approval says itself what was edited; what follows only keeps it.
    const mail: Mail =
      next.state === "queued"
        ? {
            ...(editors ? { editors } : {}),
            ...next,
            ...(to === undefined ? {} : { addressed: true }),
          }
        : {
            ...next,
            ...(editors ? { editors } : {}),
            ...(edited ? { edited } : {}),
            ...(edit ? { edit } : {}),
            ...(addressed && !back ? { addressed } : {}),
            ...(mayBeOut && signature !== undefined ? { signature } : {}),
          };
    const due: Partial<Record<Mail["state"], number>> = {
      queued: now + undoMs,
      sending: now,
    };
    const sent = mail.state === "sent";
    this.#commit(event, () => {
      const { rowsWritten } = this.#sql.exec(
        "update drafts set mail=?,mail_due=?,decided_by=?,state=?,settled_at=? where id=? and revision=? and state='review'",
        JSON.stringify(mail),
        due[mail.state] ?? null,
        decidedBy,
        sent ? "done" : "review",
        sent ? now : null,
        draft.id,
        draft.revision
      );
      if (rowsWritten === 0) {
        refuse("conflict");
      }
      if (back) {
        // One erased meanwhile stays so.
        this.#sql.exec(
          "update threads set contact=null,contact_hash=id,person_id=null,audience='former' where id=? and contact is not null",
          draft.thread_id
        );
      } else if (to !== undefined) {
        const filled = this.#sql.exec(
          "update threads set contact=?,contact_hash=?,person_id=?,audience=? where id=? and contact is null and contact_hash is not null",
          to.address,
          to.hash,
          to.person,
          to.audience,
          draft.thread_id
        );
        if (filled.rowsWritten === 0) {
          refuse("conflict");
        }
      }
      draftMoved(this.#sql, draft.id, now);
    });
  }
  /** The mailbox `by` chose and whom the reply goes to (`to` where its request didn't say), where it may still go there and the times `text` names are free. */
  async #mailable(
    by: Identity,
    key: Key,
    draft: Draft,
    chosen: Omit<Mailbox, "provider">,
    text: string,
    to?: string
  ): Promise<{ mailbox: Mailbox; target: Target }> {
    const check = async () =>
      await requireTeammate(this.env, by.userId, key, "review", "working");
    const row = await check();
    const { mailboxOf, slotsKept } = await import("./mail.ts");
    const mailbox = await mailboxOf(this.env, by, chosen);
    const target = await targetOf(
      this.env,
      draft.contact ?? to ?? refuse("changed"),
      row.outside_mail
    );
    if (draft.contact !== null && target.person !== draft.participant) {
      return refuse("changed");
    }
    const slots = slotsKept(proofOf(draft)?.slots ?? [], text);
    if (slots.length > 0) {
      const { requireFree } = await import("./calendar.ts");
      await requireFree(this.env, actor(row), slots, async () => {
        await check();
      });
    }
    return { mailbox, target };
  }
  /**
   * Has a reply go out from `by`'s mailbox, once the time to undo it is over.
   * Whom it goes to is what its request said; where that said nobody, whom
   * its reviewer says here, for this approval alone.
   */
  async approveSend(by: Identity, key: Input<"approveSend">): Promise<Card> {
    const { userId } = by;
    const { subject, text } = key;
    const { card } = await this.#read(userId, key);
    if (
      card.revision !== key.revision ||
      !card.actions.includes("approveSend")
    ) {
      return refuse("conflict");
    }
    if (card.to !== null && card.to !== key.to) {
      return refuse("changed");
    }
    const written = messageOf(card);
    const edited = subject !== written.subject || text !== written.text;
    // A gap its reviewer left. Brackets it was written with are a price list's own words.
    if (
      unresolvedPlaceholdersOf(text).some((gap) => !written.text.includes(gap))
    ) {
      return refuse("invalid");
    }
    const approved = draftOf(this.#sql, key.draftId);
    const [{ mailbox, target }] = await allInOrder([
      this.#mailable(by, key, approved, key, text, key.to),
      requireTeammate(this.env, userId, key, "review", "working").then(
        async (row) => {
          await requireFound(this.env, row, approved);
        }
      ),
    ]);
    // A signature counts as no edit, so nothing else may stand in its place.
    const { signatureStands } = await import("./mail.ts");
    if (!(await signatureStands(this.env, userId, mailbox))) {
      return refuse("conflict");
    }
    // Core knew the address when it wrote the draft: only another is new to it.
    const to = approved.contact === null ? target : undefined;
    const edges = to === undefined ? [] : await edgesTo(this.env, to);
    const queued = await this.#serial(async () => {
      if (to !== undefined) {
        await checkAddresses(this.env, key.teammateId, edges);
        await reach(this.env, this.#sql, key, to, edges);
      }
      const row = await requireTeammate(
        this.env,
        userId,
        key,
        "review",
        "working"
      );
      const draft = draftOf(this.#sql, key.draftId);
      const around = await this.#around(key, row, draft, userId);
      const look = await this.#look(userId, key, draft, true);
      this.#inReview(key);
      if (!around.fresh || ownerGone(draft, look.gone)) {
        return refuse("changed");
      }
      if (look.found !== "current") {
        return refuse(look.found === "unavailable" ? "unavailable" : "changed");
      }
      // Your own copy counts too: it may have been sent from another tab.
      if ((copyOf(draft, around.people)?.at ?? null) !== key.seenCopy) {
        return refuse("copied_by_other");
      }
      this.#recordMail(
        draft,
        {
          state: "queued",
          generation: key.generation,
          revision: draft.revision + 1,
          mailbox,
          ...(edited
            ? { edited, ...editBy(mailOf(draft), userId, { subject, text }) }
            : {}),
        },
        eventFor(actorOf(by), key, "mail.approved", {
          draftId: draft.id,
          revision: draft.revision,
          connectionId: mailbox.connectionId,
          edited,
        }),
        userId,
        to
      );
      return this.#answered(userId, row, draft, around, look);
    });
    await this.#project(key.draftId);
    return queued;
  }
  /**
   * Takes back a reply that waits to be sent, or settles one nobody knows was.
   * While nobody can say whether `by` may read it, only whoever approved it,
   * who had read it, takes it back, and is given it without what is in it.
   */
  async reviewSend(
    by: Identity,
    key: Decision | Input<"resolveSend">
  ): Promise<Card> {
    const outcome = "outcome" in key ? key.outcome : "undone";
    const undo = outcome === "undone";
    const need = undo ? "review" : "owner";
    const card = await this.#serial(async () => {
      const row = await requireTeammate(this.env, by.userId, key, need);
      const draft = draftOf(this.#sql, key.draftId);
      let readable = true;
      try {
        await requireReadable(this.env, key, draft, by.userId);
      } catch (error) {
        // While connect can't say, a send is still taken back in time.
        if (
          !undo ||
          draft.decided_by !== by.userId ||
          teammateErrors.codeOf(error) !== "teammate.unavailable"
        ) {
          throw error;
        }
        readable = false;
      }
      const mail = mailOf(draft);
      if (
        draft.revision !== key.revision ||
        mail?.state !== (undo ? "queued" : "unknown")
      ) {
        return refuse("conflict");
      }
      if (outcome === "not_sent") {
        const { outcomeOf } = await import("./mail.ts");
        const receipt = mail.state === "unknown" ? mail.receipt : null;
        const known = await outcomeOf(this.env, draft.decided_by, receipt);
        if (known?.state !== "refused") {
          return refuse("send_unknown");
        }
      }
      // Taking a reply back never waits on connect, and nothing is offered on
      // one that isn't shown or was sent, so its times aren't checked.
      const around = await this.#around(
        key,
        row,
        draft,
        by.userId,
        !readable || undo || outcome === "sent"
      );
      const found = readable
        ? await mayReadFound(this.env, by.userId, draft)
        : "unavailable";
      const { gone } = await requireTeammate(
        this.env,
        by.userId,
        key,
        need,
        "any",
        {
          parties: draft,
          acting: false,
          wrote: wroteOf(draft),
        }
      );
      const next = {
        undone: { state: "draft" },
        sent: { state: "sent" },
        not_sent: { state: "refused", code: "teammate.send_refused" },
      } as const;
      this.#recordMail(
        draft,
        next[outcome],
        eventFor(actorOf(by), key, undo ? "mail.undone" : "mail.resolved", {
          draftId: draft.id,
          revision: draft.revision,
          outcome,
        }),
        draft.decided_by
      );
      if (outcome === "sent") {
        this.#learn(draft.id, by.userId);
      }
      if (!readable) {
        const { id } = draft;
        this.#shown.delete(`${by.userId} ${id}`);
        const unread = {
          contact: null,
          contact_hash: null,
          subject: "",
          task: "",
          note: null,
        };
        return cardOf(
          row,
          { ...withheld(draftOf(this.#sql, id), "withdrawn"), ...unread },
          { ...around, outside: false, gone },
          []
        );
      }
      return this.#answered(by.userId, row, draft, around, { gone, found });
    });
    await this.#project(key.draftId);
    return card;
  }
  /**
   * Sends a reply whose time to undo it is over, with all that let it be
   * approved checked again. Throws while it surely wasn't sent; once claimed
   * it is never sent again, and only connect's own refusal says it wasn't.
   * Undefined where connect was cut off or still runs it, so it is asked after.
   */
  async #dispatch(
    draft: Draft,
    {
      generation,
      revision,
      mailbox: chosen,
      edit,
    }: Extract<Mail, { state: "queued" }>
  ): Promise<Outcome | undefined> {
    const user = draft.decided_by;
    if (user === null || chosen === null) {
      return refuse("forbidden");
    }
    const member = await memberOf(this.env, user);
    if (!member || member.identity.staff || member.identity.guest) {
      return refuse("forbidden");
    }
    const { receiptOf, sendMail } = await import("./mail.ts");
    const { sendFailure } = await import("../home/send.ts");
    const key = {
      teammateId: teammateIdOf(this.#sql),
      generation,
      draftId: draft.id,
    };
    const block = proofOf(draft)?.block ?? "";
    const { subject, text } = edit ?? messageOf({ ...draft, block });
    const { mailbox } = await this.#mailable(
      member.identity,
      key,
      draft,
      chosen,
      text
    );
    // However long ago it was approved, it goes out on what an app says now.
    const row = await requireTeammate(this.env, user, key, "review", "working");
    await requireFound(this.env, row, draft);
    // Last of all that takes time, so that nothing it rests on is older.
    const { card, fresh } = await this.#read(user, key);
    if (!fresh || card.revision !== revision || card.to === null) {
      return refuse("changed");
    }
    const receipt = receiptOf(mailbox, draft.id, revision);
    let claimed = false;
    try {
      await sendMail(this.env, user, mailbox, {
        to: card.to,
        subject,
        text,
        press: receipt.press,
        beforeSend: async () => {
          await this.#serial(async () => {
            const { gone, found } = await this.#look(user, key, draft, true);
            const current = draftOf(this.#sql, draft.id);
            if (
              current.revision !== revision ||
              current.decided_by !== user ||
              !proofHolds(this.#sql, proofOf(current)) ||
              ownerGone(current, gone) ||
              // As it was read to be sent: the clean-up may have been since.
              editorGone(draft, gone)
            ) {
              refuse("changed");
            }
            if (found !== "current") {
              refuse(found === "unavailable" ? "unavailable" : "changed");
            }
            this.#recordMail(
              current,
              { state: "sending", generation, receipt },
              eventFor({ type: "system" }, key, "mail.claimed", {
                draftId: draft.id,
                revision,
              }),
              user
            );
            claimed = true;
          });
        },
      });
      return { state: "sent" };
    } catch (error) {
      if (!claimed) {
        throw error;
      }
      log.warn("teammate.send_failed", {
        draftId: draft.id,
        ...errorFields(error),
      });
      const code = connectErrors.codeOf(error);
      if (!isExpectedError(error) || code === "connect.call_in_progress") {
        return undefined;
      }
      const failure = sendFailure(error);
      return failure === "unknown"
        ? { state: "unknown" }
        : {
            state: "refused",
            code:
              failure === "off"
                ? "teammate.mailbox_unavailable"
                : "teammate.send_refused",
          };
    }
  }
  /**
   * How a reply that is due went; undefined where that can't be told yet.
   * One that couldn't be checked surely wasn't sent, so it is tried again.
   * One that is claimed already was cut off by a restart: it is never sent
   * again, and connect says whether it went.
   */
  async #sent(draft: Draft): Promise<Outcome | undefined> {
    const mail = mailOf(draft);
    if (mail?.state !== "queued") {
      const { outcomeOf } = await import("./mail.ts");
      const receipt = mail?.state === "sending" ? mail.receipt : null;
      return await outcomeOf(this.env, draft.decided_by, receipt);
    }
    try {
      return await this.#dispatch(draft, mail);
    } catch (error) {
      log.warn("teammate.send_refused", {
        draftId: draft.id,
        ...errorFields(error),
      });
      const code =
        teammateErrors.codeOf(error) ??
        (connectErrors.codeOf(error) === undefined
          ? "teammate.unavailable"
          : "teammate.mailbox_unavailable");
      return code === "teammate.unavailable"
        ? undefined
        : { state: "refused", code };
    }
  }
  /** Sends the first reply that is due and keeps how that went, or has it wait. */
  async #deliver(now: number) {
    const [due] = this.#sql
      .exec<{ id: string }>(
        "select id from drafts where mail_due<=? order by mail_due,id limit 1",
        now
      )
      .toArray();
    if (!due) {
      return;
    }
    const draft = draftOf(this.#sql, due.id);
    const mail = mailOf(draft);
    const known = await this.#sent(draft);
    await this.#serial(() => {
      const [current] = this.#sql
        .exec<Draft>(`${fields} where d.id=?`, draft.id)
        .toArray();
      const pending = current === undefined ? null : mailOf(current);
      // Undone, approved again or erased meanwhile: this says nothing of it.
      if (
        current === undefined ||
        (pending?.state !== "sending" &&
          !(
            pending?.state === "queued" &&
            mail?.state === "queued" &&
            pending.revision === mail.revision
          ))
      ) {
        return;
      }
      if (known === undefined && this.#sendLater(current.id, pending.since)) {
        return;
      }
      const receipt = pending.state === "sending" ? pending.receipt : null;
      const outcome: Outcome =
        known ??
        (pending.state === "sending"
          ? { state: "unknown" }
          : { state: "refused", code: "teammate.unavailable" });
      this.#recordMail(
        current,
        outcome.state === "unknown" ? { ...outcome, receipt } : outcome,
        eventFor(
          { type: "system" },
          {
            teammateId: teammateIdOf(this.#sql),
            generation: pending.generation,
          },
          "mail.finished",
          {
            draftId: draft.id,
            revision: current.revision,
            outcome: outcome.state === "refused" ? outcome.code : outcome.state,
          }
        ),
        current.decided_by
      );
      if (outcome.state === "sent") {
        this.#learn(draft.id, current.decided_by);
      }
    });
    await this.#project(draft.id);
  }
  /**
   * Has a reply wait until it is asked about again, each time as long as it
   * waited already; false once that took too long. It keeps its revision,
   * so that it can still be undone.
   */
  #sendLater(id: string, since = Date.now()): boolean {
    const now = Date.now();
    const waited = now - since;
    if (waited >= sendMostMs) {
      return false;
    }
    this.#sql.exec(
      "update drafts set mail=json_set(mail,'$.since',?),mail_due=?,updated_at=? where id=?",
      since,
      Math.min(now + Math.max(undoMs, waited), since + sendMostMs),
      now,
      id
    );
    return true;
  }
  async #project(id: string) {
    if (await projectDraft(this.env, this.#sql, id)) {
      this.#wake();
    }
  }
  /**
   * Has every draft whose time to be written is up wait again, or ends it
   * where that happened too often. Whoever asked for other words sits in
   * front of them, so where the teammate holds they soon have the old ones
   * back. It asks nobody anything, so nothing holds it up.
   */
  #expire(now: number) {
    const teammateId = teammateIdOf(this.#sql);
    const hold = this.#hold();
    const over = this.#sql
      .exec<Pick<Draft, "id" | "job" | "revision" | "lease_until">>(
        "select id,revision,job,lease_until from drafts where state='writing' and (lease_until<=?1 or lease_until is null and body is not null and max(updated_at,?2)<=?1-?3)",
        now,
        hold?.since ?? now,
        quarterMs
      )
      .toArray();
    this.ctx.storage.transactionSync(() => {
      for (const draft of over) {
        const { generation, tries = 0 } = jobOf(draft);
        if (draft.lease_until !== null && tries < triesMost) {
          this.#sql.exec(
            "update drafts set lease_until=null,job=iif(?,json_set(job,'$.alone',json('true')),job) where id=?",
            tries > 1 ? 1 : 0,
            draft.id
          );
          continue;
        }
        this.#sql.exec(
          "update drafts set state='review',job=null,lease_until=null,failure='writing',failure_code=? where id=?",
          (draft.lease_until === null ? hold?.code : null) ??
            "teammate.unavailable",
          draft.id
        );
        draftMoved(this.#sql, draft.id, now, now);
        this.#outbox.add(
          eventFor(
            { type: "system" },
            { teammateId, generation },
            "draft.written",
            {
              draftId: draft.id,
              revision: draft.revision + 1,
              outcome: "expired",
            }
          )
        );
      }
    });
    for (const draft of over) {
      this.#stop(draft.id);
    }
  }
  /**
   * Begins what is being written again, by what holds now. It is no fault of
   * the draft, so it doesn't count as a try.
   */
  #interrupt() {
    this.#sql.exec(
      "update drafts set lease_until=null,job=json_set(job,'$.tries',coalesce(json_extract(job,'$.tries'),1)-1) where state='writing' and lease_until is not null"
    );
    for (const id of this.#writers.keys()) {
      this.#stop(id);
    }
    this.#writeWaiting();
  }
  /** Keeps a teammate whose creation went through, and empties the object of one whose didn't. */
  async #prepared(now: number) {
    const [meta] = this.#sql
      .exec<{ teammate_id: string; prepare_until: number }>(
        "select * from meta where prepare_until<=?",
        now
      )
      .toArray();
    if (!meta) {
      return;
    }
    try {
      const check = await this.env.DB.prepare(
        "select exists(select 1 from teammates where id=?) found,unixepoch()*1000 as now"
      )
        .bind(meta.teammate_id)
        .first<{ found: number; now: number }>();
      if (check?.found === 1) {
        this.#sql.exec("update meta set prepare_until=null");
      } else if (check && check.now >= meta.prepare_until) {
        this.#purge();
      }
    } catch (error) {
      log.warn("teammate.prepared_unread", errorFields(error));
      this.#sql.exec("update meta set prepare_until=?", now + 60_000);
    }
  }
  override async alarm() {
    const now = Date.now();
    try {
      if (this.#sql.exec("select 1 from meta").toArray().length > 0) {
        this.#expire(now);
        this.#writeWaiting();
        await this.#prepared(now);
      }
      const rows = this.#sql
        .exec<{ id: string }>(
          "select id from drafts where sync_due<=? order by sync_due,id limit 20",
          now
        )
        .toArray();
      await Promise.all([
        this.#outbox.drain(),
        this.#deliver(now),
        ...rows.map(async ({ id }) => {
          await this.#project(id);
        }),
      ]);
    } finally {
      this.#wake();
    }
  }
  #purge() {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("delete from threads");
      this.#sql.exec("delete from playbook_versions");
      this.#sql.exec("delete from facts");
      this.#sql.exec("delete from erasure_cleanup");
      this.#sql.exec("delete from addressed_threads");
      this.#sql.exec("update meta set terminal=1,prepare_until=null");
    });
    for (const id of this.#writers.keys()) {
      this.#stop(id);
    }
    this.#wake();
  }

  /**
   * Deletes a batch of what is past its time at `now` (`oldDrafts`), here and
   * then, with nobody waiting for it, in the lists. Answers how many went
   * from those.
   */
  async clearOld(now: number): Promise<number> {
    const [meta] = this.#sql.exec("select 1 from meta").toArray();
    if (meta === undefined) {
      return 0;
    }
    await this.#serial(() => {
      // Nothing is left to find in one that was erased.
      const busy = [...this.#looks].map(({ draftId }) => draftId);
      const ids = oldDrafts(this.#sql, now, busy);
      this.ctx.storage.transactionSync(() => {
        deleteDrafts(this.#sql, ids);
      });
      if (ids.length > 0) {
        log.info("teammate.old_drafts_cleared", { count: ids.length });
      }
    });
    return await unlistDeleted(this.env.DB, this.#sql, teammateIdOf(this.#sql));
  }

  /**
   * A chat that read a reply before its reviewer said whom it goes to knows
   * it by its thread (`unaddressed`): that is erased with them.
   */
  async #forgottenUnnamed({
    lookup,
    operation_id: operation,
    teammate_id: id,
  }: Cleanup) {
    const said = this.#sql
      .exec<{ id: string }>(
        `select t.id from threads t join drafts d on d.thread_id=t.id where (t.contact_hash=?1 or t.person_id=?1) and json_extract(d.mail,'$.addressed')
        union
        select thread_id id from addressed_threads where contact_hash=?1 or person_id=?1`,
        lookup
      )
      .toArray();
    await this.env.DB.prepare(
      "insert or ignore into teammate_erasures(teammate_id,kind,lookup,key_version,phase,operation_id,completed_at) select ?,'address',value,?,'done',?,? from json_each(?)"
    )
      .bind(
        id,
        emailKeyVersion,
        operation,
        Date.now(),
        JSON.stringify(said.map((thread) => thread.id))
      )
      .run();
  }

  async cleanup(job: Cleanup): Promise<boolean> {
    return await this.#serial(async () => {
      const { kind, lookup, operation_id: operation, teammate_id: id } = job;
      if (kind === "teammate") {
        this.#purge();
        return true;
      }
      const meta = this.#sql
        .exec<{ terminal: number }>("select terminal from meta")
        .one();
      if (meta.terminal) {
        return true;
      }
      if (kind === "left") {
        return !(await this.#ownerLeft(lookup));
      }
      const now = Date.now();
      const person = kind === "person";
      const employee =
        person ||
        !!(await this.env.DB.prepare(
          "select 1 from person_erasures where email_hash=?"
        )
          .bind(lookup)
          .first());
      const [existing] = this.#sql
        .exec<{ floor: number }>(
          "select floor from erasure_cleanup where kind=? and lookup=? and operation_id=?",
          kind,
          lookup,
          operation
        )
        .toArray();
      const floor =
        existing?.floor ??
        this.ctx.storage.transactionSync(() => {
          const version = nextVersion(this.#sql);
          this.#sql.exec(
            "insert or replace into erasure_cleanup(kind,lookup,operation_id,floor) values(?,?,?,?)",
            kind,
            lookup,
            operation,
            version
          );
          return version;
        });
      const pending = this.#sql
        .exec(
          "select 1 from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        )
        .toArray().length;
      let more = false;
      await this.#forgottenUnnamed(job);
      if (!pending) {
        const forgotten = this.ctx.storage.transactionSync(() =>
          forgetPerson(this.#sql, {
            lookup,
            operation,
            floor,
            person,
            employee,
            now,
          })
        );
        ({ more } = forgotten);
        for (const draftId of forgotten.stopped) {
          this.#stop(draftId);
        }
      }
      const ids = this.#sql
        .exec<{ lookup: string }>(
          "select lookup from erasure_cleanup where kind='projection' and operation_id=? limit 50",
          operation
        )
        .toArray();
      const db = this.env.DB;
      await db.batch([
        db
          .prepare(
            "update teammates set erasure_floor=max(erasure_floor,?) where id=?"
          )
          .bind(floor, id),
        ...(person
          ? [
              db
                .prepare(
                  "update teammate_drafts set requester_key=null where teammate_id=? and requester_key=?"
                )
                .bind(id, await requestDigest(this.env, ["requests", lookup])),
            ]
          : []),
        db
          .prepare(
            "delete from teammate_drafts where teammate_id=? and sync_version<=? and draft_id in (select value from json_each(?))"
          )
          .bind(id, floor, JSON.stringify(ids.map((item) => item.lookup))),
      ]);
      this.ctx.storage.transactionSync(() => {
        this.#sql.exec(
          "delete from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        );
        const dirty = this.#sql
          .exec<{ id: string }>(
            "select id from drafts where sync_version<=? and sync_due is not null limit 50",
            floor
          )
          .toArray();
        for (const draft of dirty) {
          this.#sql.exec(
            "update drafts set sync_version=?,sync_due=? where id=?",
            nextVersion(this.#sql),
            now,
            draft.id
          );
        }
        more ||= dirty.length === 50;
      });
      this.#writeWaiting();
      return !more && !pending;
    });
  }
}
