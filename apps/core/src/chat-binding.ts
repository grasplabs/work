import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatBinding, ChatMode } from "@grasp-os/shared/chat";
import type {
  ChatSubject,
  ChatSubjectKind,
  Subject,
} from "@grasp-os/shared/subject";
import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { appPlan, binding, made } from "./db/chat/schema.ts";
import type { PlanQuestion } from "./db/chat/schema.ts";

// What a chat is about, how its questions are answered (its mode), the
// plan its person approves, and what was made in it: the chat's own
// record, in its own object (db/chat/schema.ts), which every turn and every
// write of the chat goes by. Whatever a page says, and however late its
// person's list hears of it (`Workspace.chatChanged`), only this decides.
//
// Every method here is synchronous: what reads and what writes by it go
// with nothing awaited between, so no other call comes in between.

/** The rows' fixed key: each table holds one at most. */
const slot = 1;

/** Kept from a refusal of what the chat read from the Brain (`brainRefused`) until its next turn. */
const brainRefusedKey = "brainRefused";

/** Kept for a chat started to read the Brain as the company alone (`keepToCompanyBrain`). */
const companyBrainKey = "companyBrain";

type PlanRow = typeof appPlan.$inferSelect;

/** What Build it makes of a plan's part, by the ID it is made with. */
export interface MadePart {
  kind: ChatSubjectKind;
  id: string;
  /** What it is called, once it is made; null before. */
  name: string | null;
  /** Whether an earlier Build it set out to make it, so it may be there. */
  begun: boolean;
}

/** An approval of the chat's plan, as it was checked outside the chat's object. */
export interface Approving {
  callId: string;
  /** The revision its person approves it at. */
  revision: number;
  /** The draft's revision now, and what changed in it since the plan's. */
  now: number;
  changed: readonly string[];
  question: PlanQuestion;
}

/** Whether `a` and `b` name the same thing. */
export const sameSubject = (
  a: Pick<Subject, "kind" | "id">,
  b: Pick<Subject, "kind" | "id">
): boolean => a.kind === b.kind && a.id === b.id;

/** `names` with those of `more`, each once, sorted. */
const withNames = (
  names: readonly string[],
  more: readonly string[]
): string[] => [...new Set([...names, ...more])].toSorted();

/** The binding, the plan and what was made of the chat whose object holds `db`. */
export class ChatBindingRecord {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #storage: Pick<DurableObjectStorage, "transactionSync" | "kv">;

  constructor(
    db: DrizzleSqliteDODatabase,
    storage: Pick<DurableObjectStorage, "transactionSync" | "kv">
  ) {
    this.#db = db;
    this.#storage = storage;
  }

  /**
   * What the chat is about: null for nothing in particular, for good;
   * `undefined` while nothing decided it (`binding`).
   */
  about(): ChatSubject | null | undefined {
    const row = this.#db.select().from(binding).get();
    if (row === undefined) {
      return undefined;
    }
    return row.subjectKind === null || row.subjectId === null
      ? null
      : { kind: row.subjectKind, id: row.subjectId };
  }

  /** How the chat's next turn is answered. */
  mode(): ChatMode {
    return (
      this.#db.select({ mode: binding.mode }).from(binding).get()?.mode ??
      "default"
    );
  }

  /** The chat as its page is shown it. */
  shown(): ChatBinding {
    const plan = this.#plan();
    return {
      about: this.about() ?? null,
      mode: this.mode(),
      plan:
        plan === undefined
          ? null
          : {
              callId: plan.callId,
              // Its build's end is the chat's turn's, which its page follows.
              state: plan.state === "built" ? "approved" : plan.state,
              revision: plan.baseRevision,
              changed: plan.changed,
            },
      ...(this.#storage.kv.get(brainRefusedKey) === true
        ? { brainRefused: true as const }
        : {}),
    };
  }

  /**
   * What the chat read from the Brain was refused where its content was
   * going (`ChatBinding.brainRefused`). Whether it is the turn's first.
   */
  brainRefused(): boolean {
    if (this.#storage.kv.get(brainRefusedKey) === true) {
      return false;
    }
    this.#storage.kv.put(brainRefusedKey, true);
    return true;
  }

  /** Clear just the previous turn's offer. Its source restrictions still apply. */
  forgetBrainRefused(): void {
    if (this.#storage.kv.get(brainRefusedKey) === true) {
      this.#storage.kv.delete(brainRefusedKey);
    }
  }

  /** Whether the chat was started to read the Brain as the company alone. */
  companyBrain(): boolean {
    return this.#storage.kv.get(companyBrainKey) === true;
  }

  /** The chat reads the Brain as the company alone, for good (`ChatStart.companyBrain`). */
  keepToCompanyBrain(): void {
    this.#storage.kv.put(companyBrainKey, true);
  }

  /**
   * Makes the chat about `about` (null for nothing in particular), for
   * good: only once, so one that came first stands.
   */
  settle(about: ChatSubject | null): void {
    this.#db
      .insert(binding)
      .values({
        slot,
        subjectKind: about?.kind ?? null,
        subjectId: about?.id ?? null,
      })
      .onConflictDoNothing()
      .run();
  }

  /**
   * Puts the chat in `mode`, only one about an App (else refused,
   * `agent.invalid_request`). Leaving Plan mode cancels a plan that waits
   * for approval: no later approval of it counts. Refused while the build
   * of an approved plan is yet to start (`agent.busy`), which leaves the
   * mode to it. Whether it changed.
   */
  setMode(mode: ChatMode): boolean {
    if (this.about()?.kind !== "app") {
      throw agentErrors.create("agent.invalid_request");
    }
    if (this.mode() === mode) {
      return false;
    }
    if (this.owedBuild() !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    this.#storage.transactionSync(() => {
      this.#db.update(binding).set({ mode }).run();
      if (mode === "default") {
        this.#db
          .update(appPlan)
          .set({ state: "cancelled" })
          .where(eq(appPlan.state, "pending"))
          .run();
      }
    });
    return true;
  }

  #plan(): PlanRow | undefined {
    return this.#db.select().from(appPlan).get();
  }

  /**
   * The chat's agent wrote a plan, in call `callId`, of a change to its
   * App's draft as it stands at `revision`: the latest from now, so none
   * before it can be approved. It waits for approval, unless its person
   * left Plan mode as it was being written. Once a call, however often it
   * is told.
   */
  planWritten(callId: string, appId: string, revision: number): void {
    if (this.#plan()?.callId === callId) {
      return;
    }
    const row: PlanRow = {
      slot,
      callId,
      appId,
      baseRevision: revision,
      changed: [],
      state: this.mode() === "plan" ? "pending" : "cancelled",
      approvedRevision: null,
      buildTurnId: null,
      question: null,
      continuedTurns: [],
      nextRevision: null,
    };
    this.#db
      .insert(appPlan)
      .values(row)
      .onConflictDoUpdate({ target: appPlan.slot, set: row })
      .run();
  }

  /**
   * The App a plan in call `callId` would change and the revision it
   * counts for, while it is the chat's latest and wasn't cancelled:
   * refused otherwise (`agent.plan_outdated`).
   */
  approvable(callId: string): { appId: string; revision: number } {
    const plan = this.#plan();
    if (plan?.callId !== callId || plan.state === "cancelled") {
      throw agentErrors.create("agent.plan_outdated");
    }
    return { appId: plan.appId, revision: plan.baseRevision };
  }

  /** Whether the plan in call `callId` was approved at `revision` already: a repeat. */
  approvedBefore(callId: string, revision: number): boolean {
    const plan = this.#plan();
    return (
      plan?.callId === callId &&
      (plan.state === "approved" || plan.state === "built") &&
      plan.approvedRevision === revision
    );
  }

  /**
   * Approves the chat's plan and leaves Plan mode, in one step with
   * `besides` (its audit event, and the alarm that starts its build): only the latest plan, waiting, in Plan mode, about the chat's
   * own App (`agent.plan_outdated` otherwise), and only at the revision the
   * draft is at now. One whose draft moved is refused
   * (`agent.plan_draft_moved`), and waits from then on to be approved at
   * the draft's revision now, with what changed for its person to see.
   */
  approve(approving: Approving, besides: () => void): void {
    const { callId, revision, now, changed, question } = approving;
    const plan = this.#plan();
    const about = this.about();
    if (
      plan === undefined ||
      plan.callId !== callId ||
      plan.state !== "pending" ||
      this.mode() !== "plan" ||
      about?.kind !== "app" ||
      about.id !== plan.appId
    ) {
      throw agentErrors.create("agent.plan_outdated");
    }
    if (now !== plan.baseRevision) {
      this.#moved(plan, now, changed);
      throw agentErrors.create("agent.plan_draft_moved");
    }
    if (revision !== now) {
      // Approved from a page that hasn't heard what changed.
      throw agentErrors.create("agent.plan_draft_moved");
    }
    this.#storage.transactionSync(() => {
      this.#db
        .update(appPlan)
        .set({
          state: "approved",
          changed: [],
          approvedRevision: revision,
          buildTurnId: crypto.randomUUID(),
          question,
          continuedTurns: [],
          nextRevision: revision,
        })
        .run();
      this.#db.update(binding).set({ mode: "default" }).run();
      besides();
    });
  }

  /** The plan waits to be approved at revision `now`, `changed` changed under it. */
  #moved(plan: PlanRow, now: number, changed: readonly string[]): void {
    this.#db
      .update(appPlan)
      .set({
        state: "pending",
        baseRevision: now,
        changed: withNames(plan.changed, changed),
      })
      .run();
  }

  /** The approved build pi doesn't have yet, if any: its turn, and what it asks. */
  owedBuild(): { turnId: string; question: PlanQuestion } | undefined {
    const plan = this.#plan();
    return plan?.state === "approved" &&
      plan.buildTurnId !== null &&
      plan.question !== null
      ? { turnId: plan.buildTurnId, question: plan.question }
      : undefined;
  }

  /** pi has the approved build's turn `turnId`: nothing is owed for it. */
  buildTaken(turnId: string): void {
    this.#db
      .update(appPlan)
      .set({ question: null })
      .where(eq(appPlan.buildTurnId, turnId))
      .run();
  }

  /**
   * The approved build's turn `turnId` couldn't start, so nothing of it
   * ran: the plan waits for approval again, in Plan mode, as before.
   */
  buildRefused(turnId: string): void {
    if (this.owedBuild()?.turnId !== turnId) {
      return;
    }
    this.#storage.transactionSync(() => {
      this.#db
        .update(appPlan)
        .set({
          state: "pending",
          approvedRevision: null,
          buildTurnId: null,
          question: null,
          continuedTurns: [],
          nextRevision: null,
        })
        .run();
      this.#db.update(binding).set({ mode: "plan" }).run();
    });
  }

  /**
   * The approval that stands, by its ID (the turn its build started with),
   * or that of `turnId` alone; none once its build was paused (`pause`) or
   * another turn ended it (`turnTaken`).
   */
  approval(turnId?: string): string | undefined {
    const plan = this.#plan();
    return plan?.state === "approved" &&
      plan.buildTurnId !== null &&
      (turnId === undefined || turnId === plan.buildTurnId)
      ? plan.buildTurnId
      : undefined;
  }

  /** The approved plan, while `approval` is the one that stands for it. */
  #approvedBy(approval: string): PlanRow | undefined {
    return this.approval(approval) === undefined ? undefined : this.#plan();
  }

  /** Turn `turnId` is about to go on with the build of `approval`, if any: what it writes is that build's. */
  continued(approval: string | undefined, turnId: string): void {
    const plan =
      approval === undefined ? undefined : this.#approvedBy(approval);
    if (
      plan !== undefined &&
      turnId !== approval &&
      !plan.continuedTurns.includes(turnId)
    ) {
      this.#db
        .update(appPlan)
        .set({ continuedTurns: [...plan.continuedTurns, turnId] })
        .run();
    }
  }

  /**
   * pi has turn `turnId`, which builds by `approval` (none for any other):
   * an approved build it isn't of is over, its approval covers nothing more.
   */
  turnTaken(turnId: string, approval: string | undefined): void {
    this.buildTaken(turnId);
    if (approval !== undefined && this.approval(approval) !== undefined) {
      return;
    }
    this.#db
      .update(appPlan)
      .set({ state: "built" })
      .where(and(eq(appPlan.state, "approved"), isNull(appPlan.question)))
      .run();
  }

  /**
   * The revision the next write of App `appId`'s draft by the build of
   * `approval` must be over, and the turns whose writes are that build's;
   * none once it may write no more (`pause`, or its end).
   */
  nextWrite(
    approval: string,
    appId: string
  ): { over: number; turns: string[] } | undefined {
    const plan = this.#approvedBy(approval);
    return plan === undefined ||
      plan.appId !== appId ||
      plan.nextRevision === null
      ? undefined
      : { over: plan.nextRevision, turns: [approval, ...plan.continuedTurns] };
  }

  /**
   * A write of the build of `approval` took App `appId`'s draft from
   * revision `over` to `revision`: its next goes over that. Nothing for a
   * write that wasn't over the one its next had to be.
   */
  buildWrote(
    approval: string,
    appId: string,
    { over, revision }: { over: number; revision: number }
  ): void {
    if (this.nextWrite(approval, appId)?.over === over) {
      this.#db.update(appPlan).set({ nextRevision: revision }).run();
    }
  }

  /**
   * Someone else changed App `appId`'s draft, now at `now`, under the
   * build of `approval`: it writes no more. The chat is back in Plan mode,
   * its plan waiting to be approved again at the draft as it is now, with
   * what `changed`.
   */
  pause(
    approval: string,
    appId: string,
    now: number,
    changed: readonly string[]
  ): void {
    const plan = this.#approvedBy(approval);
    if (plan === undefined || plan.appId !== appId) {
      return;
    }
    this.#storage.transactionSync(() => {
      this.#moved(plan, now, changed);
      this.#db.update(binding).set({ mode: "plan" }).run();
    });
  }

  /**
   * The parts Build it makes of the plan in call `callId`, each kept with
   * the ID it is made with before it is made: the same ones however often
   * it is asked, so a build broken off goes on with them.
   */
  parts(callId: string, kinds: readonly ChatSubjectKind[]): MadePart[] {
    return this.#storage.transactionSync(() =>
      kinds.map((kind) => {
        const [fresh] = this.#db
          .insert(made)
          .values({
            subjectKind: kind,
            subjectId: crypto.randomUUID(),
            planCallId: callId,
            name: null,
            made: false,
          })
          .onConflictDoNothing()
          .returning({ id: made.subjectId })
          .all();
        const row = this.#db
          .select()
          .from(made)
          .where(and(eq(made.planCallId, callId), eq(made.subjectKind, kind)))
          .get();
        if (row === undefined) {
          throw new Error("A part of a plan was kept and isn't there.");
        }
        return {
          kind,
          id: row.subjectId,
          name: row.made ? row.name : null,
          begun: fresh === undefined,
        };
      })
    );
  }

  /** Build it made `subject`, called `name`, of a plan the chat keeps parts of. */
  partMade(subject: ChatSubject, name: string): void {
    this.#db
      .update(made)
      .set({ made: true, name })
      .where(
        and(eq(made.subjectKind, subject.kind), eq(made.subjectId, subject.id))
      )
      .run();
  }

  /** The chat's agent made `subject`, with no plan: the chat may change it from now. */
  agentMade(subject: Subject): void {
    this.#db
      .insert(made)
      .values({ subjectKind: subject.kind, subjectId: subject.id, made: true })
      .onConflictDoNothing()
      .run();
  }

  /** Whether the chat's agent made `subject` itself (`agentMade`). */
  madeByAgent(subject: Subject): boolean {
    return (
      this.#db
        .select({ id: made.subjectId })
        .from(made)
        .where(
          and(
            eq(made.subjectKind, subject.kind),
            eq(made.subjectId, subject.id),
            isNull(made.planCallId)
          )
        )
        .get() !== undefined
    );
  }

  /**
   * What a turn of the chat may change: in a chat about something, that
   * and what Build it made in it; in any other, what `built` names for the
   * turn Build it asks; `undefined` for a turn held to nothing but its
   * person's own permissions.
   */
  targets(built: readonly ChatSubject[]): ChatSubject[] | undefined {
    const about = this.about() ?? null;
    if (about === null) {
      return built.length === 0 ? undefined : [...built];
    }
    const parts = this.#db
      .select({ kind: made.subjectKind, id: made.subjectId })
      .from(made)
      .where(eq(made.made, true))
      .all()
      .flatMap(({ kind, id }) =>
        kind === "connector" || sameSubject({ kind, id }, about)
          ? []
          : [{ kind, id }]
      );
    return [about, ...parts];
  }
}
