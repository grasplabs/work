import {
  labCommandSchema,
  personaInputSchema,
  publicEnrollmentSchema,
  researchContentSchema,
} from "@grasp-os/shared/interview-lab";
import type { PersonaVersion } from "@grasp-os/shared/interview-lab";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { ResearchCatalogStore } from "../src/catalog.ts";
import { seedPersonas } from "../src/personas.ts";

const runDurableCatalog = async (
  name: string,
  check: (catalog: ResearchCatalogStore, storage: DurableObjectStorage) => void
) => {
  await runInDurableObject(env.LAB.getByName(name), (_, state) => {
    check(new ResearchCatalogStore(state.storage), state.storage);
  });
};

const originalPersona = (): PersonaVersion => ({
  id: crypto.randomUUID(),
  version: 1,
  archived: false,
  createdAt: 123,
  name: "Mara Smit",
  title: "Dispatch coordinator",
  company: "Canal Parcel",
  team: "City routes",
  kind: "own",
  background:
    "You plan the first deliveries from a Utrecht depot. Yesterday a late trailer left three drivers waiting in the yard.",
  facts: [
    "I group overnight orders by postcode in the route planner.",
    "The dock lead confirms the pallet count before I release a van.",
    "I move freight arriving after 06:30 to the afternoon run.",
    "I reserve one cargo bike for addresses inside the pedestrian zone.",
    "Drivers send photos of failed deliveries to a shared phone.",
    "I copy failed stops into tomorrow’s manifest by hand.",
  ],
});

const openOriginalCatalog = (
  storage: DurableObjectStorage,
  ...personas: PersonaVersion[]
) => {
  const { kv } = storage;
  kv.delete("personaSeedVersion");
  for (const [key] of kv.list({ prefix: "persona:" })) {
    kv.delete(key);
  }
  for (const persona of personas) {
    kv.put(`persona:${persona.id}`, persona);
  }
  return new ResearchCatalogStore(storage);
};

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
        id: crypto.randomUUID(),
      }).success
    ).toBeFalsy();
    const invite = {
      name: "Alex",
      title: "",
      company: "",
      team: "",
      locale: "en",
      kind: "own",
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

  it("seeds fresh catalogs once without creating history", async () => {
    await runDurableCatalog("fresh", (catalog, storage) => {
      const current = catalog.catalog().personas;
      expect(current).toHaveLength(seedPersonas.length);
      expect(current.every(({ version }) => version === 1)).toBeTruthy();
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.catalog().personas).toStrictEqual(current);
      for (const option of current) {
        const seed = seedPersonas.find(({ name }) => name === option.name);
        expect(reopened.resolve({ ...option, variant: "open" })).toMatchObject(
          personaInputSchema.parse(seed)
        );
      }
      expect([...storage.kv.list({ prefix: "revision:" })]).toHaveLength(0);
    });
  });

  it("revises only the original seed and keeps assigned snapshots intact", async () => {
    await runDurableCatalog("upgrade", (_, storage) => {
      const original = originalPersona();
      const custom = { ...originalPersona(), facts: ["A staff-written fact"] };
      const snapshot = { personaVersion: original, state: { version: 3 } };
      const interviewId = crypto.randomUUID();
      storage.kv.put(interviewId, snapshot);
      const catalog = openOriginalCatalog(storage, original, custom);
      const ref = { id: original.id, version: 1, variant: "open" } as const;
      expect(catalog.resolve(ref)).toBeNull();
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.resolve({ ...ref, version: 2 })).toMatchObject({
        ...personaInputSchema.parse(
          seedPersonas.find(({ name }) => name === original.name)
        ),
        id: original.id,
        version: 2,
      });
      expect(reopened.resolve({ ...ref, id: custom.id })).toStrictEqual(custom);
      expect(storage.kv.get(interviewId)).toStrictEqual(snapshot);
      expect([...storage.kv.list({ prefix: "revision:" })]).toStrictEqual([
        [`revision:${original.id}:1`, original],
      ]);
    });
  });

  it("never revisits a staff copy created after the upgrade", async () => {
    await runDurableCatalog("later-copy", (_, storage) => {
      const catalog = openOriginalCatalog(storage);
      const { name, title, company, team, kind, background, facts } =
        originalPersona();
      catalog.manage({
        action: "savePersona",
        persona: { name, title, company, team, kind, background, facts },
      });
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.catalog().personas).toMatchObject([{ name, version: 1 }]);
    });
  });

  it("preserves an archived seed and its indistinguishable copy", async () => {
    await runDurableCatalog("archived-copy", (_, storage) => {
      const archived = { ...originalPersona(), archived: true };
      const copy = originalPersona();
      openOriginalCatalog(storage, archived, copy);
      expect(storage.kv.get(`persona:${archived.id}`)).toStrictEqual(archived);
      expect(storage.kv.get(`persona:${copy.id}`)).toStrictEqual(copy);
    });
  });

  it("recognizes an edited seed by its history and leaves an exact copy alone", async () => {
    await runDurableCatalog("ambiguous", (_, storage) => {
      const original = originalPersona();
      const edited = { ...original, version: 2, name: "Renamed" };
      const copy = originalPersona();
      const historyKey = `revision:${original.id}:1`;
      storage.kv.put(historyKey, original);
      const catalog = openOriginalCatalog(storage, edited, copy);
      expect(
        catalog.resolve({ id: copy.id, version: 1, variant: "open" })
      ).toStrictEqual(copy);
      expect(storage.kv.get(`persona:${edited.id}`)).toStrictEqual(edited);
      expect(storage.kv.get(historyKey)).toStrictEqual(original);
    });
  });

  it("assigns stable IDs to new personas with the same name", async () => {
    await runDurableCatalog("creation", (catalog, storage) => {
      const persona = personaInputSchema.parse(seedPersonas[0]);
      const before = catalog.catalog().personas;
      expect(catalog.manage({ action: "savePersona", persona })).toStrictEqual({
        type: "done",
      });
      const reopened = new ResearchCatalogStore(storage);
      const added = reopened
        .catalog()
        .personas.filter(
          (item) => !before.some((previous) => previous.id === item.id)
        );
      expect(added).toMatchObject([{ name: persona.name, version: 1 }]);
      const [option] = added;
      if (!option) {
        throw new Error("Missing new persona");
      }
      expect(
        reopened.resolve({ id: option.id, version: 1, variant: "reserved" })
      ).toMatchObject(persona);
    });
  });

  it("rejects a second creation at an occupied slug", async () => {
    await runDurableCatalog("slugs", (catalog) => {
      const content = researchContentSchema.parse({
        ...catalog.catalog().content[0],
        slug: "work-study",
        kind: "study",
        published: false,
      });
      const create = labCommandSchema.parse({
        action: "saveContent",
        content,
        expected: null,
      });
      expect(catalog.manage(create)).toStrictEqual({ type: "done" });
      expect(catalog.manage(create)).toMatchObject({ type: "error" });
      expect(catalog.catalog().content.map((item) => item.slug)).toStrictEqual([
        "interview",
      ]);
    });
  });

  it("rejects stale assignments, edits and archives after a revision", async () => {
    await runDurableCatalog("revisions", (catalog, storage) => {
      const { ref, edit } = assignment(catalog);
      expect(catalog.manage(edit)).toStrictEqual({ type: "done" });
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.resolve(ref)).toBeNull();
      expect(reopened.manage(edit)).toMatchObject({ type: "error" });
      expect(
        reopened.manage({
          action: "archivePersona",
          id: ref.id,
          version: ref.version,
        })
      ).toMatchObject({ type: "error" });
      expect(reopened.choose(ref.id)).toMatchObject({
        version: ref.version + 1,
      });
    });
  });

  it("archives every revision while retaining the original facts for staff", async () => {
    await runDurableCatalog("archives", (catalog, storage) => {
      const { ref, edit, pinned } = assignment(catalog);
      catalog.manage(edit);
      const version = ref.version + 1;
      expect(
        catalog.manage({ action: "archivePersona", id: ref.id, version })
      ).toStrictEqual({ type: "done" });
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.choose(ref.id)).toBeNull();
      expect(reopened.resolve({ ...ref, version })).toBeNull();
      expect(
        reopened.catalog().personas.some((item) => item.id === ref.id)
      ).toBeFalsy();
      const history = reopened.manage({ action: "research" });
      if (history?.type !== "research") {
        throw new Error("Missing staff history");
      }
      expect(
        history.personas.filter((item) => item.id === ref.id)
      ).toMatchObject([
        { version, facts: ["Updated fact"], archived: true },
        { ...pinned, archived: true },
      ]);
    });
  });

  it("keeps drafts private and rejects stale publication changes", async () => {
    await runDurableCatalog("publication", (catalog, storage) => {
      const original = researchContentSchema.parse(
        catalog.catalog().content.find((item) => item.slug === "interview")
      );
      const edit = labCommandSchema.parse({
        action: "saveContent",
        content: { ...original, published: false },
        expected: original,
      });
      expect(catalog.manage(edit)).toStrictEqual({ type: "done" });
      expect(catalog.manage(edit)).toMatchObject({ type: "error" });
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.published()).toBeFalsy();
      expect(reopened.catalog()).toStrictEqual({ content: [], personas: [] });
      expect(reopened.manage({ action: "research" })).toMatchObject({
        content: [{ slug: "interview", published: false }],
      });
    });
  });

  it("protects the interview route and requires HTTPS resources", async () => {
    await runDurableCatalog("validation", (catalog) => {
      const original = researchContentSchema.parse(
        catalog.catalog().content.find((item) => item.slug === "interview")
      );
      expect(
        researchContentSchema.safeParse({ ...original, kind: "paper" }).success
      ).toBeFalsy();
      expect(
        researchContentSchema.safeParse({
          ...original,
          url: "http://example.com",
        }).success
      ).toBeFalsy();
    });
  });

  it("persists a pause and rejects stale settings", async () => {
    await runDurableCatalog("settings", (catalog, storage) => {
      const settings = catalog.settings();
      const update = labCommandSchema.parse({
        action: "settings",
        settings: { ...settings, paused: true },
        expected: settings,
      });
      expect(catalog.manage(update)).toStrictEqual({ type: "done" });
      const reopened = new ResearchCatalogStore(storage);
      expect(reopened.manage(update)).toMatchObject({ type: "error" });
      expect(reopened.settings().paused).toBeTruthy();
    });
  });
});
