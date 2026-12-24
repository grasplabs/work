import {
  labCommandSchema,
  personaInputSchema,
  publicEnrollmentSchema,
} from "@grasp-os/shared/interview-lab";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vite-plus/test";

import { ResearchCatalogStore } from "../src/catalog.ts";
import { seedPersonas } from "../src/personas.ts";

const staff = "researcher@grasp.test";

/** Runs `check` on the catalog of a fresh, migrated and seeded object. */
const runDurableCatalog = async (
  name: string,
  check: (catalog: ResearchCatalogStore, storage: DurableObjectStorage) => void
) => {
  await runInDurableObject(env.LAB.getByName(name), (_, state) => {
    check(new ResearchCatalogStore(drizzle(state.storage)), state.storage);
  });
};

const reopen = (storage: DurableObjectStorage) =>
  new ResearchCatalogStore(drizzle(storage));

const assignment = (catalog: ResearchCatalogStore) => {
  const ref = catalog.choose();
  if (!ref) {
    throw new Error("Missing assignment");
  }
  const pinned = catalog.resolve(ref);
  if (!pinned) {
    throw new Error("Missing persona");
  }
  const { id, version, name, title, company, kind, team, background } = pinned;
  const edit = labCommandSchema.parse({
    action: "savePersona",
    id,
    version,
    persona: {
      name,
      title,
      company,
      kind,
      team,
      background,
      facts: ["Updated fact"],
    },
  });
  if (edit.action !== "savePersona") {
    throw new Error("Expected a persona edit");
  }
  return { ref, pinned, edit };
};

describe("Research catalog", () => {
  it("keeps private facts and assignment choices out of public enrollment", () => {
    const request = {
      email: "alex@example.com",
      locale: "en",
      turnstileToken: "proof",
      role: "random",
    };
    expect(publicEnrollmentSchema.parse(request)).toStrictEqual(request);
    for (const fields of [
      { role: "self" },
      { role: "persona" },
      { version: "other" },
      { variant: "open" },
      { facts: ["answer"] },
      { personaId: crypto.randomUUID() },
    ]) {
      expect(
        publicEnrollmentSchema.safeParse({ ...request, ...fields }).success
      ).toBeFalsy();
    }
    expect(
      publicEnrollmentSchema.parse({
        ...request,
        role: "self",
        name: "Alex",
        kind: "own",
      })
    ).toMatchObject({ name: "Alex" });
  });

  it("requires a complete revision reference and limits delivery batches", () => {
    const persona = personaInputSchema.parse(seedPersonas[0]);
    expect(
      labCommandSchema.safeParse({
        action: "savePersona",
        persona,
        version: 1,
      }).success
    ).toBeFalsy();
    const invite = {
      name: "Alex",
      version: "Test",
      retentionDays: 7,
    };
    const command = {
      action: "email",
      invite,
      message: "",
      emails: Array.from(
        { length: 20 },
        (_, index) => `alex${index}@example.com`
      ),
    };
    expect(labCommandSchema.parse(command)).toStrictEqual(command);
    for (const extra of [
      { locale: "nl" },
      { kind: "lead" },
      { persona: { id: crypto.randomUUID(), version: 1 } },
    ]) {
      expect(
        labCommandSchema.safeParse({
          ...command,
          invite: { ...invite, ...extra },
        }).success
      ).toBeFalsy();
    }
    expect(
      labCommandSchema.safeParse({
        ...command,
        emails: [...command.emails, "one-more@example.com"],
      }).success
    ).toBeFalsy();
  });

  it("rejects mismatched guides before saving a revision", () => {
    const persona = personaInputSchema.parse(seedPersonas[0]);
    const save = (factGuides?: unknown) =>
      labCommandSchema.safeParse({
        action: "savePersona",
        id: crypto.randomUUID(),
        persona: { ...persona, factGuides },
      }).success;
    expect(save(persona.factGuides?.slice(1))).toBeFalsy();
    expect(
      save(persona.facts.map(() => ({ topic: "tools", depth: "secret" })))
    ).toBeFalsy();
    expect(save(persona.factGuides)).toBeTruthy();
    expect(save()).toBeTruthy();
  });

  it("lists only public fields for current personas", async () => {
    await runDurableCatalog("options", (catalog) => {
      for (const seed of seedPersonas) {
        expect(personaInputSchema.parse(seed)).toStrictEqual(seed);
      }
      const { id, version, name, title, company } = assignment(catalog).pinned;
      expect(catalog.catalog().personas).toContainEqual({
        id,
        version,
        name,
        title,
        company,
      });
    });
  });

  it("seeds a fresh study once, each persona a single revision", async () => {
    await runDurableCatalog("fresh", (catalog, storage) => {
      const current = catalog.catalog().personas;
      expect(current).toHaveLength(seedPersonas.length);
      expect(current.every(({ version }) => version === 1)).toBeTruthy();
      const reopened = reopen(storage);
      reopened.seed(Date.now());
      expect(reopened.catalog().personas).toStrictEqual(current);
      for (const option of current) {
        const seed = seedPersonas.find(({ name }) => name === option.name);
        expect(reopened.resolve({ ...option, variant: "open" })).toMatchObject(
          personaInputSchema.parse(seed)
        );
      }
      expect(
        storage.sql
          .exec<{ revisions: number }>(
            "SELECT count(*) AS revisions FROM persona_revisions"
          )
          .one().revisions
      ).toBe(seedPersonas.length);
    });
  });

  it("assigns stable IDs to new personas with the same name", async () => {
    await runDurableCatalog("creation", (catalog, storage) => {
      const persona = personaInputSchema.parse(seedPersonas[0]);
      const before = catalog.catalog().personas;
      const create = {
        action: "savePersona",
        id: crypto.randomUUID(),
        persona,
      } as const;
      expect(catalog.manage(create, Date.now())).toStrictEqual({
        type: "done",
      });
      // Its answer lost, it is sent again: refused, not created twice.
      expect(catalog.manage(create, Date.now())).toStrictEqual({
        type: "error",
        message:
          "This persona was already created. Close this and refresh the page to see it.",
      });
      const reopened = reopen(storage);
      const added = reopened
        .catalog()
        .personas.filter(
          (item) => !before.some((previous) => previous.id === item.id)
        );
      expect(added).toMatchObject([
        { id: create.id, name: persona.name, version: 1 },
      ]);
      const [option] = added;
      if (!option) {
        throw new Error("Missing new persona");
      }
      expect(
        reopened.resolve({ id: option.id, version: 1, variant: "reserved" })
      ).toMatchObject(persona);
    });
  });

  it("rejects stale assignments, edits and archives after a revision", async () => {
    await runDurableCatalog("revisions", (catalog, storage) => {
      const { ref, edit } = assignment(catalog);
      expect(catalog.manage(edit, Date.now())).toStrictEqual({ type: "done" });
      const reopened = reopen(storage);
      expect(reopened.resolve(ref)).toBeNull();
      expect(reopened.manage(edit, Date.now())).toMatchObject({
        type: "error",
      });
      expect(
        reopened.manage(
          { action: "archivePersona", id: ref.id, version: ref.version },
          Date.now()
        )
      ).toMatchObject({ type: "error" });
      expect(reopened.choose(ref.id)).toMatchObject({
        version: ref.version + 1,
      });
    });
  });

  it("archives every revision while retaining the original facts for staff", async () => {
    await runDurableCatalog("archives", (catalog, storage) => {
      const { ref, edit, pinned } = assignment(catalog);
      catalog.manage(edit, Date.now());
      const version = ref.version + 1;
      expect(
        catalog.manage(
          { action: "archivePersona", id: ref.id, version },
          Date.now()
        )
      ).toStrictEqual({ type: "done" });
      const reopened = reopen(storage);
      expect(reopened.choose(ref.id)).toBeNull();
      expect(reopened.resolve({ ...ref, version })).toBeNull();
      expect(
        reopened.catalog().personas.some((item) => item.id === ref.id)
      ).toBeFalsy();
      expect(
        reopened.personas().filter((item) => item.id === ref.id)
      ).toMatchObject([
        { version, facts: ["Updated fact"], archived: true },
        { ...pinned, archived: true },
      ]);
    });
  });

  it("persists a pause and rejects stale settings", async () => {
    await runDurableCatalog("settings", (catalog, storage) => {
      const settings = catalog.settings();
      const next = { ...settings, paused: true };
      const save = (store: ResearchCatalogStore) =>
        store.saveSettings(next, settings, new Set(), staff, Date.now());
      expect(save(catalog)).toStrictEqual({ type: "done" });
      const reopened = reopen(storage);
      expect(save(reopened)).toMatchObject({ type: "error" });
      expect(reopened.settings().paused).toBeTruthy();
    });
  });

  it("activates only current versions and closes sign-ups once the last is retired", async () => {
    await runDurableCatalog("versions", (catalog) => {
      const settings = catalog.settings();
      const next = {
        ...settings,
        publicRegistration: true,
        versions: ["Pilot", "Second"],
      };
      expect(
        catalog.saveSettings(next, settings, new Set(["Pilot"]), staff, 1)
      ).toMatchObject({ type: "error" });
      expect(
        catalog.saveSettings(
          next,
          settings,
          new Set(["Pilot", "Second"]),
          staff,
          1
        )
      ).toStrictEqual({ type: "done" });
      catalog.retireVersion("Pilot", staff, 2);
      expect(catalog.settings()).toMatchObject({
        publicRegistration: true,
        versions: ["Second"],
      });
      catalog.retireVersion("Second", staff, 3);
      expect(catalog.settings()).toMatchObject({
        publicRegistration: false,
        versions: [],
      });
    });
  });
});
