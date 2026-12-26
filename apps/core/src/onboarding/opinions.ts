import type { StatementKind } from "@grasp-os/shared/brain";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { onlyForAsking } from "@grasp-os/shared/interview-links";
import type { InterviewFact } from "@grasp-os/shared/interview-links";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import type { Roster } from "@grasp-os/shared/onboarding";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { inList } from "../db/d1.ts";
import {
  brainOpinions,
  drawFailures,
  interviewStates,
  opinionBackers,
  opinionCandidates,
  opinionInputs,
  opinionPeople,
} from "../db/onboarding/schema.ts";
import {
  candidateId,
  candidateInputOf,
  companyMayHaveOpinions,
  companyOpinions,
  givenUpPrefix,
  mergeInputOf,
  opinionBackersMin,
  OpinionTeamError,
  teamCandidates,
} from "./company-opinions.ts";
import type { CandidateBrief, opinionChecks } from "./company-opinions.ts";
import { drawNextMs, drawRetryMs } from "./retries.ts";
import { SourcesFallError } from "./sources-fall.ts";
import type { FallingSource } from "./sources-fall.ts";

// The company's opinions as the onboarding's store (store.ts) keeps them
// (GRA-1987): what people left only counted anonymously, put together a
// team at a time and then for the company (company-opinions.ts), whom each
// opinion rests on, and which stand. Whom one rests on never leaves here.

/** What a run of the company's opinions is noted as among the failures (`draw_failures`). */
const opinionsItem = "opinions";

/**
 * An opinion of the company's that stands now (GRA-1987): not owed an
 * erasure, as `standingClaim` for a team's claims (store.ts).
 */
const standingOpinion = eq(brainOpinions.erase, false);

/**
 * An opinion of the company's standing now, as the Brain page shows it
 * (`standing`): its words alone, never a team, nor who or how many back
 * it.
 */
export interface StandingOpinion {
  /** Its id in the Brain (`opinion:<source>`). */
  source: string;
  kind: StatementKind;
  text: string;
  /** The day the company's opinions were put together, for the page's source. */
  at: string;
}

/**
 * The one rule for whether an opinion of the company's resting on
 * `backers` stands now (GRA-1987): the company has seven or more who may
 * back one (`companyMayHaveOpinions`, `#tellers`), and five or more of
 * `backers` are among them (`opinionBackersMin`). Noting opinions
 * (`#note`) and the recount (`falling`) both ask it.
 */
const opinionStands = (
  backers: readonly string[],
  tellers: ReadonlyMap<string, unknown>
): boolean =>
  companyMayHaveOpinions(tellers.size) &&
  backers.filter((person) => tellers.has(person)).length >= opinionBackersMin;

/** A hash of the lines `person` left only counted anonymously, with whose they are: what a run of the opinions compares (`opinion_people`). */
const linesMark = async (
  person: string,
  lines: readonly string[]
): Promise<string> =>
  await sha256Hex(canonicalJson([person, [...lines].toSorted()]));

/** What the opinions take from the store they are part of (store.ts). */
export interface OpinionsHost {
  /** The staff list, once there is one. */
  roster: () => Roster | null;
  /** The teams that wait for the admin to say whether they take part. */
  waitingTeams: () => ReadonlySet<string>;
  /** Whose interview is agreed to. */
  agreedPeople: () => ReadonlySet<string>;
  /** The facts of `person`'s interview that count now. */
  admitted: (person: string) => InterviewFact[];
  /** The team `person` is in. */
  teamOf: (person: string) => string | null;
  /** Where each interview stands, for `goneSince` to compare. */
  interviewsOf: (people: readonly string[]) => Map<string, string | null>;
  /** Whose interview moved since `began`. */
  goneSince: (began: Map<string, string | null>) => string[];
  /** The model's checks, counted as used at `at`. */
  checks: (at: string) => ReturnType<typeof opinionChecks>;
  /** Whether an opinion may still be in use in the Brain. */
  mayBeInUse: (source: FallingSource, erase: boolean) => boolean;
  /** Notes an opinion for the hand-over to the Brain. */
  noteHandOver: (source: string) => void;
  /**
   * Makes a change that may take opinions down: those it drops are out of
   * use in the Brain before it commits, and its events go out after it.
   */
  change: (change: () => void) => Promise<void>;
  /** Sets the alarm for `time` at the latest. */
  alarmBy: (time: number) => Promise<void>;
}

/** The company's opinions, in the onboarding's object's storage. */
export class OnboardingOpinions {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;
  readonly #host: OpinionsHost;

  constructor(
    storage: DurableObjectStorage,
    db: DrizzleSqliteDODatabase,
    host: OpinionsHost
  ) {
    this.#storage = storage;
    this.#db = db;
    this.#host = host;
  }

  /**
   * The company's opinions standing now (`standingOpinion`, GRA-1987), as
   * every member reads them on the Brain page, by the rule the hand-over
   * adds them by (`toHand`): each with its kind and words, in the
   * order of its words, never by when, and never with a team or who or
   * how many back it.
   */
  standing(): StandingOpinion[] {
    return this.#db
      .select({
        source: brainOpinions.source,
        kind: brainOpinions.kind,
        text: brainOpinions.text,
        at: brainOpinions.at,
      })
      .from(brainOpinions)
      .where(standingOpinion)
      .orderBy(asc(brainOpinions.text), asc(brainOpinions.source))
      .all();
  }

  /**
   * The opinion `source` as the hand-over adds it now: its sentence, only
   * while it stands (`standingOpinion`). Null otherwise.
   */
  toHand(source: string): { text: string } | null {
    const [row] = this.#db
      .select({ text: brainOpinions.text })
      .from(brainOpinions)
      .where(and(eq(brainOpinions.source, source), standingOpinion))
      .all();
    return row ?? null;
  }

  /**
   * The lines `person` left only counted anonymously that count now
   * (GRA-1987): approved, in an interview they agree to, not shared as
   * how their team works, and never a line only used to know whom to ask
   * (`onlyForAsking`, the one guard). As the record keeps them.
   */
  #anonymousLines(person: string, agreed: ReadonlySet<string>): string[] {
    const [state] = this.#db
      .select({ kind: interviewStates.kind })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    if (state === undefined || !agreed.has(person)) {
      return [];
    }
    return this.#host
      .admitted(person)
      .flatMap((fact) =>
        fact.share === "team" || onlyForAsking(fact.tag, state.kind)
          ? []
          : [fact.record]
      );
  }

  /**
   * Who may back the company's opinions now, with their lines only
   * counted anonymously, by team: everyone on the list with such a line
   * that counts, in a team taking part (not switched off, not waiting for
   * the admin), leads too: a role says nothing in a company's opinion.
   * The one rule for the company's floor and for whom an opinion rests on.
   */
  #tellers(
    roster: Roster | null = this.#host.roster()
  ): Map<string, { team: string; lines: string[] }> {
    if (roster === null) {
      return new Map();
    }
    const waiting = this.#host.waitingTeams();
    const teamsTakingPart = new Set(
      roster.teams.flatMap(({ id, off }) =>
        off || waiting.has(id) ? [] : [id]
      )
    );
    const agreed = this.#host.agreedPeople();
    return new Map(
      roster.people.flatMap(({ id, team }) => {
        if (team === null || !teamsTakingPart.has(team)) {
          return [];
        }
        const lines = this.#anonymousLines(id, agreed);
        return lines.length === 0 ? [] : [[id, { team, lines }]];
      })
    );
  }

  /**
   * The company's opinions that no longer stand (`opinionStands`) and
   * may still be in use in the Brain, or that are owed their erasure and
   * this object hasn't seen taken out: what any recount takes out before
   * its change commits (the store's `#recountStanding`). Opinions have no
   * team, so every recount asks.
   */
  falling(): FallingSource[] {
    const held = this.#db
      .select({
        source: brainOpinions.source,
        record: brainOpinions.record,
        erase: brainOpinions.erase,
      })
      .from(brainOpinions)
      .all();
    if (held.length === 0) {
      return [];
    }
    const standing = held.filter(({ erase }) => !erase);
    const tellers = standing.length === 0 ? new Map() : this.#tellers();
    return held.flatMap(({ source, record, erase }) => {
      const id = { producer: "opinion" as const, id: source };
      if (erase) {
        return this.#host.mayBeInUse(id, erase) ? [id] : [];
      }
      const backers = this.#db
        .select({ person: opinionBackers.person })
        .from(opinionBackers)
        .where(eq(opinionBackers.record, record))
        .all()
        .map(({ person }) => person);
      return opinionStands(backers, tellers) ? [] : [id];
    });
  }

  /**
   * Marks the opinions `sources` to be erased, in the caller's
   * transaction (the store's `#fallenFirst`), and forgets whom those
   * still standing rested on. Nothing is made due: the opinions are put
   * together again once five more people's lines change (`next`).
   */
  fell(sources: readonly string[]): void {
    if (sources.length === 0) {
      return;
    }
    const fell = this.#db
      .select({ record: brainOpinions.record })
      .from(brainOpinions)
      .where(and(inList(brainOpinions.source, sources), standingOpinion))
      .all()
      .map(({ record }) => record);
    this.#db
      .delete(opinionBackers)
      .where(inList(opinionBackers.record, fell))
      .run();
    this.#db
      .update(brainOpinions)
      .set({ erase: true })
      .where(inList(brainOpinions.source, sources))
      .run();
  }

  /**
   * Forgets, in the caller's transaction, every candidate and opinion
   * `person` was behind: what they approved stopped counting, or they are
   * erased. The recount of the change then takes out what that leaves
   * under five (the store's `#recountStanding`).
   */
  forget(person: string): void {
    // Every hash taken over their lines goes too: the teams their
    // candidates were of, the team they are in, and the merge's. So the
    // next run puts those teams together anew, and their lines count as
    // changed (no `opinion_people` row): a line moved away and back, an
    // edit undone or a new start with the same lines backs again.
    const teamsOf = new Set(
      this.#db
        .select({ team: opinionCandidates.team })
        .from(opinionCandidates)
        .where(eq(opinionCandidates.person, person))
        .all()
        .map(({ team }) => team)
    );
    const now = this.#host.teamOf(person);
    if (now !== null) {
      teamsOf.add(now);
    }
    this.#db
      .delete(opinionInputs)
      .where(
        inList(opinionInputs.key, [
          "merge",
          ...[...teamsOf].map((team) => `team:${team}`),
        ])
      )
      .run();
    this.#db
      .delete(opinionCandidates)
      .where(eq(opinionCandidates.person, person))
      .run();
    this.#db
      .delete(opinionBackers)
      .where(eq(opinionBackers.person, person))
      .run();
    this.#db
      .delete(opinionPeople)
      .where(eq(opinionPeople.person, person))
      .run();
  }

  /**
   * Forgets, in the caller's transaction, every candidate, backing and
   * line mark of the company's opinions held for someone on `roster` whose
   * team doesn't take part (switched off, or waiting for the admin): they
   * back nothing (`#tellers`), so nothing of theirs is kept.
   */
  forgetTeamsOut(roster: Roster): void {
    const waiting = this.#host.waitingTeams();
    const out = new Set(
      roster.teams.flatMap(({ id, off }) =>
        off || waiting.has(id) ? [id] : []
      )
    );
    const held = new Set(
      [
        ...this.#db
          .select({ person: opinionPeople.person })
          .from(opinionPeople)
          .all(),
        ...this.#db
          .select({ person: opinionCandidates.person })
          .from(opinionCandidates)
          .all(),
        ...this.#db
          .select({ person: opinionBackers.person })
          .from(opinionBackers)
          .all(),
      ].map(({ person }) => person)
    );
    for (const { id, team } of roster.people) {
      if (held.has(id) && team !== null && out.has(team)) {
        this.forget(id);
      }
    }
  }

  /**
   * Forgets, in a transaction of its own, everything the company's
   * opinions are put together from: every candidate, every hash of what
   * a model was given, and of anyone's lines. While fewer than seven may
   * back an opinion none stands (the recount took them out), and nothing
   * taken over people's lines is kept for a merge that can't happen.
   */
  #belowFloor(): void {
    this.#storage.transactionSync(() => {
      this.#db.delete(opinionCandidates).run();
      this.#db.delete(opinionInputs).run();
      this.#db.delete(opinionPeople).run();
    });
  }

  /**
   * Who of `tellers` (`#tellers`) has lines only counted
   * anonymously other than when the opinions were last put together from
   * them, each with a hash of their lines now (`linesMark`), and the run
   * under way, if any: each person it took in, with the hash it took.
   */
  async #state(
    tellers: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<{
    marks: Map<string, string>;
    changed: string[];
    run: Map<string, string>;
  }> {
    const marks = new Map<string, string>();
    for (const [person, { lines }] of tellers) {
      // oxlint-disable-next-line no-await-in-loop -- a hash each
      marks.set(person, await linesMark(person, lines));
    }
    const rows = this.#db.select().from(opinionPeople).all();
    const merged = new Map(rows.map((row) => [row.person, row.mergedFrom]));
    const run = new Map(
      rows.flatMap(({ person, runFrom }) =>
        runFrom === null ? [] : [[person, runFrom] as const]
      )
    );
    return {
      marks,
      changed: [...marks].flatMap(([person, mark]) =>
        merged.get(person) === mark ? [] : [person]
      ),
      run,
    };
  }

  /**
   * Sets the alarm for the company's opinions (GRA-1987) when a run is
   * under way, or five or more people's lines only counted anonymously
   * changed since they were last put together: the same five that protect
   * whom an opinion rests on, so whatever tips one to standing hides among
   * five people's changes. While the company has fewer than seven who may
   * back one, nothing is armed and nothing is kept (`#belowFloor`).
   */
  async arm(): Promise<void> {
    const tellers = this.#tellers();
    if (!companyMayHaveOpinions(tellers.size)) {
      this.#belowFloor();
      return;
    }
    const { changed, run } = await this.#state(tellers);
    if (run.size === 0 && changed.length < opinionBackersMin) {
      return;
    }
    const [failed] = this.#db
      .select()
      .from(drawFailures)
      .where(eq(drawFailures.item, opinionsItem))
      .all();
    const after = failed === undefined ? 0 : Date.parse(failed.after);
    await this.#host.alarmBy(Math.max(after, Date.now() + drawNextMs));
  }

  /**
   * Puts the company's opinions together (GRA-1987): a run starts once
   * five or more people's lines only counted anonymously changed since
   * they were last put together, and takes in only what was agreed as it
   * started (`opinion_people.run_from`): anyone whose lines change while it
   * runs counts towards the next five instead. Each run does one team
   * whose lines changed (`opinions:<team>`), then the company's merge
   * (`opinions`). A company with fewer than seven who may back one asks no
   * model. What fails is tried again after a minute, five and thirty, then
   * given up until five more change. Returns what it did, or null.
   */
  async next(now: number): Promise<string | null> {
    const roster = this.#host.roster();
    const tellers = this.#tellers(roster);
    if (roster === null || !companyMayHaveOpinions(tellers.size)) {
      this.#belowFloor();
      return null;
    }
    const [failed] = this.#db
      .select()
      .from(drawFailures)
      .where(eq(drawFailures.item, opinionsItem))
      .all();
    if (failed !== undefined && Date.parse(failed.after) > now) {
      return null;
    }
    const state = await this.#state(tellers);
    let { run } = state;
    if (run.size === 0) {
      if (state.changed.length < opinionBackersMin) {
        return null;
      }
      // The run starts: it takes in each teller as their lines are now.
      run = state.marks;
      this.#storage.transactionSync(() => {
        for (const [person, mark] of run) {
          this.#db
            .insert(opinionPeople)
            .values({ person, runFrom: mark })
            .onConflictDoUpdate({
              target: opinionPeople.person,
              set: { runFrom: mark },
            })
            .run();
        }
      });
    }
    // Only who still holds the lines the run took them in with.
    const taken = new Map(
      [...tellers].filter(
        ([person]) => run.get(person) === state.marks.get(person)
      )
    );
    const at = new Date(now).toISOString();
    try {
      const team = await this.#formCandidates(at, roster, taken);
      if (team !== null) {
        return `${opinionsItem}:${team}`;
      }
      await this.#mergeOpinions(at, roster, taken);
      this.#ended();
    } catch (error) {
      const tries = (failed?.tries ?? 0) + 1;
      log.error("onboarding.opinions_failed", {
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      const wait = drawRetryMs[tries - 1];
      if (wait === undefined && error instanceof OpinionTeamError) {
        // One team given up on until its lines change: the run goes on
        // with the other teams and the merge, never held up by it.
        const { team, input } = error;
        this.#storage.transactionSync(() => {
          this.#db
            .delete(drawFailures)
            .where(eq(drawFailures.item, opinionsItem))
            .run();
          this.#db
            .insert(opinionInputs)
            .values({ key: `team:${team}`, input: `${givenUpPrefix}${input}` })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input: `${givenUpPrefix}${input}` },
            })
            .run();
        });
        return `${opinionsItem}:${team}`;
      }
      if (wait === undefined) {
        // The merge given up until five more change: what it took in
        // counts as merged, so the next run starts from them.
        this.#ended();
        return opinionsItem;
      }
      const after = new Date(now + wait).toISOString();
      this.#storage.transactionSync(() => {
        this.#db
          .insert(drawFailures)
          .values({ item: opinionsItem, tries, after })
          .onConflictDoUpdate({
            target: drawFailures.item,
            set: { tries, after },
          })
          .run();
      });
    }
    return opinionsItem;
  }

  /** Ends the run under way: what each person's lines were as it took them in is what was last merged. */
  #ended(): void {
    this.#storage.transactionSync(() => {
      this.#db
        .delete(drawFailures)
        .where(eq(drawFailures.item, opinionsItem))
        .run();
      this.#db
        .update(opinionPeople)
        .set({ mergedFrom: opinionPeople.runFrom, runFrom: null })
        .where(isNotNull(opinionPeople.runFrom))
        .run();
    });
  }

  /**
   * Puts the candidates of the first team whose lines, as the run took
   * them in (`taken`), changed since they were last put together
   * (`candidateInputOf`), and keeps them in this store alone: the team,
   * or null when every team's are current. A team that left the list
   * takes its candidates with it.
   */
  async #formCandidates(
    at: string,
    roster: Roster,
    taken: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<string | null> {
    const listed = new Set(roster.teams.map(({ id }) => `team:${id}`));
    this.#storage.transactionSync(() => {
      for (const { key } of this.#db.select().from(opinionInputs).all()) {
        if (key.startsWith("team:") && !listed.has(key)) {
          this.#db
            .delete(opinionCandidates)
            .where(eq(opinionCandidates.team, key.slice("team:".length)))
            .run();
          this.#db
            .delete(opinionInputs)
            .where(eq(opinionInputs.key, key))
            .run();
        }
      }
    });
    const formed = new Map(
      this.#db
        .select()
        .from(opinionInputs)
        .all()
        .map(({ key, input }) => [key, input])
    );
    for (const { id: team } of roster.teams.toSorted((a, b) =>
      a.id.localeCompare(b.id)
    )) {
      const brief: CandidateBrief = {
        names: roster.people.map(({ name }) => name),
        teamNames: roster.teams.map(({ name }) => name),
        tellers: [...taken].flatMap(([person, told]) =>
          told.team === team ? [{ person, lines: told.lines }] : []
        ),
      };
      // oxlint-disable-next-line no-await-in-loop -- a hash a team, until one changed
      const input = await candidateInputOf(brief);
      const held = formed.get(`team:${team}`);
      // Put together from this input already, or given up on for it after
      // its tries: either way nothing to ask until its lines change.
      if (held === input || held === `${givenUpPrefix}${input}`) {
        continue;
      }
      // Whose interviews it is put together from, before anything is
      // awaited: anyone's that moves meanwhile counts for nothing of it.
      const began = this.#host.interviewsOf(
        brief.tellers.map(({ person }) => person)
      );
      let candidates: Awaited<ReturnType<typeof teamCandidates>>;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one team a run
        candidates = await teamCandidates(brief, this.#host.checks(at));
      } catch (error) {
        throw new OpinionTeamError(team, input, error);
      }
      // oxlint-disable-next-line no-await-in-loop -- one team a run
      const ids = await Promise.all(
        candidates.map(async ({ text }) => await candidateId(team, text))
      );
      this.#storage.transactionSync(() => {
        const gone = new Set(this.#host.goneSince(began));
        // Nor anyone who may back none now (their team switched off while
        // the model was asked).
        const telling = this.#tellers();
        for (const person of brief.tellers.map(({ person: of }) => of)) {
          if (!telling.has(person)) {
            gone.add(person);
          }
        }
        this.#db
          .delete(opinionCandidates)
          .where(eq(opinionCandidates.team, team))
          .run();
        for (const [index, { text, people: on }] of candidates.entries()) {
          for (const person of on.filter((each) => !gone.has(each))) {
            this.#db
              .insert(opinionCandidates)
              .values({ id: ids[index] ?? "", team, text, person })
              .onConflictDoNothing()
              .run();
          }
        }
        // Kept only while nobody it was taken over went meanwhile.
        if (gone.size === 0) {
          this.#db
            .insert(opinionInputs)
            .values({ key: `team:${team}`, input })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input },
            })
            .run();
        }
      });
      return team;
    }
    return null;
  }

  /**
   * Merges every team's candidates of the people the run took in
   * (`taken`) into the company's opinions (company-opinions.ts) and notes
   * them (`#note`): from the candidates' sentences alone, never a
   * person or a team. When what it would be given is what the opinions
   * standing were put together from (`opinion_inputs` `merge`), no model is
   * asked and nothing changes.
   */
  async #mergeOpinions(
    at: string,
    roster: Roster,
    taken: ReadonlyMap<string, { team: string; lines: string[] }>
  ): Promise<void> {
    const byId = new Map<
      string,
      { id: string; text: string; people: string[] }
    >();
    for (const { id, text, person } of this.#db
      .select()
      .from(opinionCandidates)
      .all()) {
      if (!taken.has(person)) {
        continue;
      }
      const held = byId.get(id) ?? { id, text, people: [] };
      held.people.push(person);
      byId.set(id, held);
    }
    const candidates = [...byId.values()];
    const brief = {
      candidates,
      names: roster.people.map(({ name }) => name),
      teamNames: roster.teams.map(({ name }) => name),
      lines: new Map([...taken].map(([person, { lines }]) => [person, lines])),
    };
    const input = await mergeInputOf(brief);
    const [held] = this.#db
      .select()
      .from(opinionInputs)
      .where(eq(opinionInputs.key, "merge"))
      .all();
    if (held?.input === input) {
      return;
    }
    const began = this.#host.interviewsOf([
      ...new Set(candidates.flatMap(({ people: on }) => on)),
    ]);
    const opinions = await companyOpinions(brief, this.#host.checks(at));
    await this.#host.change(() => {
      this.#storage.transactionSync(() => {
        const gone = new Set(this.#host.goneSince(began));
        this.#note(
          opinions.map((opinion) => ({
            ...opinion,
            people: opinion.people.filter((person) => !gone.has(person)),
          })),
          at
        );
        // Kept only while nobody it was taken over went meanwhile.
        if (gone.size === 0) {
          this.#db
            .insert(opinionInputs)
            .values({ key: "merge", input })
            .onConflictDoUpdate({
              target: opinionInputs.key,
              set: { input },
            })
            .run();
        }
      });
    });
  }

  /**
   * Notes, in the caller's transaction, that `opinions` are the company's
   * opinions now (GRA-1987): each new one that stands (`opinionStands`)
   * is to be written to the new Brain under a change key minted here, and
   * whom it rests on is noted here alone. Each noted before that isn't one
   * of them any more (no longer made, or no longer backed by five) falls:
   * it is out of use in the Brain before this transaction commits
   * (`SourcesFallError`, the store's `#fallenFirst`).
   */
  #note(
    opinions: readonly {
      record: string;
      kind: StatementKind;
      text: string;
      people: readonly string[];
    }[],
    at: string
  ): void {
    const tellers = this.#tellers();
    const shown = opinions.filter(({ people: on }) =>
      opinionStands(on, tellers)
    );
    const current = new Set(shown.map(({ record }) => record));
    const held = this.#db
      .select({ source: brainOpinions.source, record: brainOpinions.record })
      .from(brainOpinions)
      .where(standingOpinion)
      .all();
    const dropped = held.filter(({ record }) => !current.has(record));
    if (dropped.length > 0) {
      throw new SourcesFallError(
        dropped.map(({ source }) => ({ producer: "opinion", id: source }))
      );
    }
    const kept = new Set(held.map(({ record }) => record));
    for (const { record, kind, text, people: on } of shown) {
      // Whom it rests on is exactly who backs it now.
      this.#db
        .delete(opinionBackers)
        .where(eq(opinionBackers.record, record))
        .run();
      // Only who may back one now: someone whose team was switched off
      // while the run asked its model is never noted again.
      for (const person of on.filter((each) => tellers.has(each))) {
        this.#db
          .insert(opinionBackers)
          .values({ record, person })
          .onConflictDoNothing()
          .run();
      }
      if (!kept.has(record)) {
        const source = crypto.randomUUID();
        this.#db
          .insert(brainOpinions)
          .values({ source, record, kind, text, at: at.slice(0, 10) })
          .run();
        this.#host.noteHandOver(source);
      }
    }
  }
}
