import { isDeepStrictEqual } from "node:util";

import {
  labRetentionDays,
  personaVariants,
} from "@grasp-os/shared/interview-lab";
import type {
  LabCommand,
  LabResult,
  PersonaInput,
  PersonaRef,
  PersonaVersion,
  ResearchCatalog,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { personaRevisions, personas, settings } from "./db/schema.ts";
import { seedPersonas } from "./personas.ts";

const conflict = {
  type: "error",
  message: "This item has changed. Refresh and try again.",
} as const;

/** For a persona whose creation is sent again, its first answer lost. */
const alreadyCreated = {
  type: "error",
  message:
    "This persona was already created. Close this and refresh the page to see it.",
} as const;

const pick = <T>(items: readonly T[]): T | undefined =>
  items[Math.floor(Math.random() * items.length)];

/** A new study's settings: closed to sign-ups, interviews kept five years. */
const initialSettings: ResearchSettings = {
  paused: false,
  publicRegistration: false,
  versions: [],
  retentionDays: labRetentionDays,
  dailyLimit: 100,
};

const labels = z.array(z.string());

/** The settings' row as its columns hold them. */
export const settingsRow = (value: ResearchSettings) => ({
  paused: value.paused,
  registrationOpen: value.publicRegistration,
  activeVersionsJson: JSON.stringify(value.versions),
  retentionDays: value.retentionDays,
  dailyLimit: value.dailyLimit,
});

/** A persona revision's content, as stored: the editable input alone. */
const contentOf = (data: string): PersonaInput =>
  // SAFETY: only #write stores revisions, each a PersonaInput the command
  // schema checked, as JSON.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  JSON.parse(data) as PersonaInput;

// Never copy a staff label or the private fact sheet into Stephen's profile.
export const personaProfile = ({
  name,
  company,
  team,
  title,
  kind,
}: PersonaVersion) => ({ name, company, team, title, kind });

/** The study's settings and its personas, each revision kept for good. */
export class ResearchCatalogStore {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** Gives a new study its settings and starter personas, once. */
  seed(now: number) {
    this.#db.transaction((tx) => {
      const inserted = tx
        .insert(settings)
        .values({ id: 1, ...settingsRow(initialSettings) })
        .onConflictDoNothing()
        .returning({ id: settings.id })
        .get();
      if (inserted !== undefined) {
        for (const input of seedPersonas) {
          this.#write(input, crypto.randomUUID(), undefined, now);
        }
      }
    });
  }

  settings(): ResearchSettings {
    const row = this.#db
      .select()
      .from(settings)
      .where(eq(settings.id, 1))
      .get();
    if (!row) {
      throw new Error("Missing research settings");
    }
    return {
      paused: row.paused,
      publicRegistration: row.registrationOpen,
      versions: labels.parse(JSON.parse(row.activeVersionsJson)),
      retentionDays: row.retentionDays,
      dailyLimit: row.dailyLimit,
    };
  }

  /**
   * Saves `next` if the settings are still `expected`. `usable` says which
   * versions may be active: added and not archived.
   */
  saveSettings(
    next: ResearchSettings,
    expected: ResearchSettings,
    usable: ReadonlySet<string>,
    staff: string,
    now: number
  ): LabResult {
    return this.#db.transaction((): LabResult => {
      if (!isDeepStrictEqual(expected, this.settings())) {
        return conflict;
      }
      if (!next.versions.every((label) => usable.has(label))) {
        return {
          type: "error",
          message: "Choose interviewer versions that are added and current.",
        };
      }
      this.#db
        .update(settings)
        .set({ ...settingsRow(next), updatedAt: now, updatedBy: staff })
        .where(eq(settings.id, 1))
        .run();
      return { type: "done" };
    });
  }

  /** Takes an archived version off the versions public sign-ups get. */
  retireVersion(label: string, staff: string, now: number) {
    const current = this.settings();
    if (!current.versions.includes(label)) {
      return;
    }
    const versions = current.versions.filter((each) => each !== label);
    // With no version left, public sign-ups close rather than stay "open"
    // to no interviewer at all.
    this.#db
      .update(settings)
      .set({
        ...settingsRow({
          ...current,
          versions,
          publicRegistration: current.publicRegistration && versions.length > 0,
        }),
        updatedAt: now,
        updatedBy: staff,
      })
      .where(eq(settings.id, 1))
      .run();
  }

  /** Every persona's current revision, archived ones too. */
  #current() {
    return this.#db
      .select({
        id: personas.id,
        version: personas.version,
        archivedAt: personas.archivedAt,
        data: personaRevisions.dataJson,
        createdAt: personaRevisions.createdAt,
      })
      .from(personas)
      .innerJoin(
        personaRevisions,
        and(
          eq(personaRevisions.personaId, personas.id),
          eq(personaRevisions.version, personas.version)
        )
      )
      .orderBy(asc(personas.id))
      .all();
  }

  catalog(): Pick<ResearchCatalog, "personas"> {
    return {
      personas: this.#current()
        .filter(({ archivedAt }) => archivedAt === null)
        .map(({ id, version, data }) => {
          const { name, title, company } = contentOf(data);
          return { id, version, name, title, company };
        }),
    };
  }

  /** The persona revision `ref` names, while it is current and offered. */
  resolve(ref: PersonaRef): PersonaVersion | null {
    const row = this.#db
      .select({
        data: personaRevisions.dataJson,
        createdAt: personaRevisions.createdAt,
      })
      .from(personas)
      .innerJoin(
        personaRevisions,
        and(
          eq(personaRevisions.personaId, personas.id),
          eq(personaRevisions.version, personas.version)
        )
      )
      .where(
        and(
          eq(personas.id, ref.id),
          eq(personas.version, ref.version),
          isNull(personas.archivedAt)
        )
      )
      .get();
    return row
      ? {
          ...contentOf(row.data),
          id: ref.id,
          version: ref.version,
          createdAt: row.createdAt,
          archived: false,
        }
      : null;
  }

  /** A persona offered for sign-ups, `id` or one at random, and a variant. */
  choose(id?: string): PersonaRef | null {
    const offered = this.#db
      .select({ id: personas.id, version: personas.version })
      .from(personas)
      .where(isNull(personas.archivedAt))
      .orderBy(asc(personas.id))
      .all();
    const persona =
      id === undefined ? pick(offered) : offered.find((each) => each.id === id);
    const variant = pick(personaVariants);
    return persona && variant
      ? { id: persona.id, version: persona.version, variant }
      : null;
  }

  /** Every revision of every persona, newest first per persona. */
  personas(): PersonaVersion[] {
    return this.#db
      .select({
        id: personaRevisions.personaId,
        version: personaRevisions.version,
        data: personaRevisions.dataJson,
        createdAt: personaRevisions.createdAt,
        archivedAt: personas.archivedAt,
      })
      .from(personaRevisions)
      .innerJoin(personas, eq(personas.id, personaRevisions.personaId))
      .orderBy(asc(personaRevisions.personaId), desc(personaRevisions.version))
      .all()
      .map(({ id, version, data, createdAt, archivedAt }) => ({
        ...contentOf(data),
        id,
        version,
        createdAt,
        archived: archivedAt !== null,
      }));
  }

  manage(
    command: Extract<LabCommand, { action: "savePersona" | "archivePersona" }>,
    now: number
  ): LabResult {
    return this.#db.transaction((): LabResult => {
      const previous = this.#db
        .select()
        .from(personas)
        .where(eq(personas.id, command.id))
        .get();
      if (command.version === undefined && previous !== undefined) {
        return alreadyCreated;
      }
      if (
        (previous !== undefined && previous.archivedAt !== null) ||
        previous?.version !== command.version
      ) {
        return conflict;
      }
      if (command.action === "archivePersona") {
        this.#db
          .update(personas)
          .set({ archivedAt: now })
          .where(eq(personas.id, command.id))
          .run();
      } else {
        this.#write(command.persona, command.id, command.version, now);
      }
      return { type: "done" };
    });
  }

  /** Writes `input` as persona `id`'s next revision after `previous`, or its first. */
  #write(
    input: PersonaInput,
    id: string,
    previous: number | undefined,
    now: number
  ) {
    const version = (previous ?? 0) + 1;
    this.#db
      .insert(personas)
      .values({ id, version, archivedAt: null })
      .onConflictDoUpdate({ target: personas.id, set: { version } })
      .run();
    this.#db
      .insert(personaRevisions)
      .values({
        personaId: id,
        version,
        dataJson: JSON.stringify(input),
        createdAt: now,
      })
      .run();
  }
}
