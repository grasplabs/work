import { createHash } from "node:crypto";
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
  ResearchContent,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";

import { legacyPersonaDigests, seedPersonas } from "./personas.ts";

const interview: ResearchContent = {
  slug: "interview",
  kind: "experiment",
  title: "Work interview",
  description:
    "Help us learn how well an AI interviewer understands your work.",
  body: "Talk about your own work or take on a fictional role. After the voice interview, check what the interviewer understood.",
  minutes: 20,
  url: "",
  featured: true,
  published: true,
};

const conflict = {
  type: "error",
  message: "This item has changed. Refresh and try again.",
} as const;

const pick = <T>(items: readonly T[]): T | undefined =>
  items[Math.floor(Math.random() * items.length)];

const revision = (
  input: PersonaInput,
  previous?: PersonaVersion
): PersonaVersion => ({
  ...input,
  id: previous?.id ?? crypto.randomUUID(),
  version: (previous?.version ?? 0) + 1,
  archived: false,
  createdAt: Date.now(),
});

const matchesOriginalSeed = ({
  name,
  title,
  company,
  team,
  kind,
  background,
  facts,
  version,
  factGuides,
}: PersonaVersion) => {
  const digest = legacyPersonaDigests.get(name);
  return (
    version === 1 &&
    factGuides === undefined &&
    digest !== undefined &&
    createHash("sha256")
      .update(
        JSON.stringify([name, title, company, team, kind, background, facts])
      )
      .digest("hex") === digest
  );
};

export class ResearchCatalogStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    const { kv } = storage;
    storage.transactionSync(() => {
      if (kv.get("personaSeedVersion") !== undefined) {
        return;
      }
      if (kv.get("content:interview") === undefined) {
        kv.put("content:interview", interview);
        kv.put<ResearchSettings>("settings", {
          paused: false,
          publicRegistration: false,
          versions: [],
          retentionDays: labRetentionDays,
          dailyLimit: 100,
        });
        for (const input of seedPersonas) {
          this.#savePersona(input);
        }
      } else {
        this.#upgradeSeeds();
      }
      kv.put("personaSeedVersion", 2);
    });
  }

  #savePersona(input: PersonaInput, previous?: PersonaVersion) {
    const { kv } = this.#storage;
    const next = revision(input, previous);
    if (previous) {
      kv.put(`revision:${previous.id}:${previous.version}`, previous);
    }
    kv.put(`persona:${next.id}`, next);
  }

  #upgradeSeeds() {
    // Random IDs carry no provenance. An exact copy is ambiguous even if
    // the original was later archived or edited, so count its first revision too.
    const candidates = new Map<string, PersonaVersion | null>();
    for (const persona of this.#personas()) {
      if (matchesOriginalSeed(persona)) {
        candidates.set(
          persona.name,
          persona.archived || candidates.has(persona.name) ? null : persona
        );
      }
    }
    for (const [, past] of this.#storage.kv.list<PersonaVersion>({
      prefix: "revision:",
    })) {
      if (matchesOriginalSeed(past)) {
        candidates.delete(past.name);
      }
    }
    for (const input of seedPersonas) {
      const previous = candidates.get(input.name);
      if (previous) {
        this.#savePersona(input, previous);
      }
    }
  }

  settings(): ResearchSettings {
    const settings = this.#storage.kv.get<ResearchSettings>("settings");
    if (!settings) {
      throw new Error("Missing research settings");
    }
    return settings;
  }

  published(): boolean {
    return (
      this.#storage.kv.get<ResearchContent>("content:interview")?.published ===
      true
    );
  }

  #content() {
    return [
      ...this.#storage.kv.list<ResearchContent>({ prefix: "content:" }),
    ].map(([, item]) => item);
  }

  #personas() {
    return [
      ...this.#storage.kv.list<PersonaVersion>({ prefix: "persona:" }),
    ].map(([, persona]) => persona);
  }

  catalog(): Pick<ResearchCatalog, "content" | "personas"> {
    return {
      content: this.#content().filter((item) => item.published),
      personas: this.published()
        ? this.#personas()
            .filter((persona) => !persona.archived)
            .map(({ id, version, name, title, company }) => ({
              id,
              version,
              name,
              title,
              company,
            }))
        : [],
    };
  }

  resolve(ref: PersonaRef): PersonaVersion | null {
    const current = this.#storage.kv.get<PersonaVersion>(`persona:${ref.id}`);
    return current?.version === ref.version && !current.archived
      ? current
      : null;
  }

  choose(id?: string): PersonaRef | null {
    const persona =
      id === undefined
        ? pick(this.#personas().filter((item) => !item.archived))
        : this.#storage.kv.get<PersonaVersion>(`persona:${id}`);
    const variant = pick(personaVariants);
    if (!persona || persona.archived || !variant) {
      return null;
    }
    return {
      id: persona.id,
      version: persona.version,
      variant,
    };
  }

  manage(command: LabCommand): LabResult | undefined {
    const { kv } = this.#storage;
    if (command.action === "research") {
      const personas = this.#personas();
      const archived = new Set(
        personas.filter((item) => item.archived).map((item) => item.id)
      );
      for (const [, past] of kv.list<PersonaVersion>({
        prefix: "revision:",
      })) {
        personas.push({ ...past, archived: archived.has(past.id) });
      }
      personas.sort(
        (a, b) => a.id.localeCompare(b.id) || b.version - a.version
      );
      return {
        type: "research",
        personas,
        content: this.#content(),
        settings: this.settings(),
      };
    }
    if (
      command.action === "savePersona" ||
      command.action === "archivePersona"
    ) {
      return this.#storage.transactionSync((): LabResult => {
        const previous =
          command.id === undefined
            ? undefined
            : kv.get<PersonaVersion>(`persona:${command.id}`);
        if (
          previous?.archived === true ||
          previous?.version !== command.version ||
          previous?.id !== command.id
        ) {
          return conflict;
        }
        if (command.action === "archivePersona") {
          kv.put(`persona:${command.id}`, { ...previous, archived: true });
        } else {
          this.#savePersona(command.persona, previous);
        }
        return { type: "done" };
      });
    }
    if (command.action === "saveContent" || command.action === "settings") {
      return this.#storage.transactionSync((): LabResult => {
        const key =
          command.action === "settings"
            ? "settings"
            : `content:${command.content.slug}`;
        if (
          command.expected !== undefined &&
          !isDeepStrictEqual(command.expected, kv.get(key) ?? null)
        ) {
          return conflict;
        }
        kv.put(
          key,
          command.action === "settings" ? command.settings : command.content
        );
        return { type: "done" };
      });
    }
    return undefined;
  }
}
