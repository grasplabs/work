import { definitionManifest } from "@grasp-os/runtime/definition";
import { schemaHash } from "@grasp-os/runtime/host";
import type { FunctionResult } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { appDraftedAt, draftOf } from "../src/app-drafted.ts";
import { callAppFunction } from "../src/app-functions.ts";
import { addMember, removeMember } from "../src/app-members.ts";
import {
  loadRelease,
  readBackRelease,
  sealRelease,
} from "../src/app-releases.ts";
import type { Release } from "../src/app-releases.ts";
import {
  applyVersionSchema,
  resetAppData,
  unfinishedPublish,
} from "../src/app-schema.ts";
import { appKind, createApp, findApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { deleteStore } from "../src/data-stores.ts";
import { appDefaultStores } from "../src/db/core/schema.ts";
import { discardInObject } from "../src/object-drafts.ts";
import { publish, restoreVersion } from "../src/publish.ts";
import { revokeRelease } from "../src/release-retention.ts";
import {
  changesOf,
  definedWith,
  redefined,
  testApp,
  withFiles,
} from "./app-definitions.ts";
import type {
  AppSpec,
  TestApp,
  TestChanges,
  TestSource,
} from "./app-definitions.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { commitDefined, failingDb, racingDb, setRole } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { makeLive, restoredAndPublished } from "./live-version.ts";
import { appConnection } from "./mail-connection.ts";
import { failure, person, sweptAway } from "./sealed-apps.ts";
import { storedGrant } from "./stored-grants.ts";

// Publishing a version of spec 8's layout seals it on the App's one
// default store, which the host creates the first time a version needs
// one and binds to every later version, so the App's data outlives its
// versions.

/** The Notes App's definition: its tables `notes` and `more`. */
const notesSpec = (more: AppSpec["tables"] = {}): AppSpec => ({
  tables: {
    notes: {
      fields: { title: "v.string().min(1).max(200)" },
      access: { read: "appMembers", write: "appMembers" },
    },
    ...more,
  },
});

/** The Notes App, its server code saying `title`, so each title is another version. */
const notesFiles = (title = "Notes"): TestApp =>
  testApp(notesSpec(), {
    "server/notes.ts": `// ${title}
import { v } from "@grasp-os/sdk/app";
import { mutation, query } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(100);
    return notes.map((note) => note.title);
  },
});
`,
  });

const emptyFiles: TestApp = testApp(
  { tables: {} },
  {
    "server/hello.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const hello = query({
  args: {},
  returns: v.string(),
  handler: () => "hello",
});
`,
  }
);

/**
 * `emptyFiles` over a version of `notesFiles`: its functions replaced,
 * the notes' file gone with the tables it reads.
 */
const withoutNotes: TestChanges = changesOf(emptyFiles, {
  "server/notes.ts": null,
});

type Caller = Awaited<ReturnType<typeof person>>;

/** A builder's App with `files` as its first version. */
const appWith = async (files: TestSource) => {
  const owner = await person("builder");
  const { id } = await createApp(env, owner, { name: "Notes" });
  await commitDefined(env, owner, id, files);
  return { owner, app: id };
};

/** Calls `path` of `release` for `by`, as a page sends it. */
const call = async (
  by: Caller,
  release: Release,
  path: string,
  input: Json
): Promise<FunctionResult> => {
  const fn = release.app.functions[path];
  const { result } = await callAppFunction(
    env,
    by,
    release.manifest.resourceId,
    JSON.stringify({
      reference: { name: path, kind: fn?.kind },
      args: input,
    }),
    "workflow"
  );
  return result;
};

const currentOf = async (app: string): Promise<number | null> => {
  const found = await findApp(env, app);
  return found.currentVersion;
};

const storeOf = async (app: AppId, version: number) => {
  const release = await loadRelease(env, app, version);
  return release.store;
};

const defaultStores = async (app: string) =>
  await drizzle(env.DB)
    .select()
    .from(appDefaultStores)
    .where(eq(appDefaultStores.appId, app))
    .all();

/**
 * A Notes App whose `notes` hold a title and the optional fields
 * `optional` (TypeScript source of each field's validator, by name), with
 * `create`, `rename` (a patch), `retitle` (a replacement) and `rows` (each
 * note's fields this version declares) as its functions.
 */
const evolvingFiles = (
  optional: Record<string, string> = {},
  defaulted: Record<string, string> = {},
  { indexed = false } = {}
): TestApp => {
  const extra = [
    ...Object.entries(optional).map(
      ([name, validator]) => `${name}: ${validator}.optional(), `
    ),
    ...Object.entries(defaulted).map(
      ([name, validator]) => `${name}: ${validator}, `
    ),
  ].join("");
  const fields = `title: v.string().min(1).max(200), ${extra}`;
  return testApp(
    {
      tables: {
        notes: {
          fields: {
            title: "v.string().min(1).max(200)",
            ...Object.fromEntries(
              Object.entries(optional).map(([name, validator]) => [
                name,
                `${validator}.optional()`,
              ])
            ),
            ...defaulted,
          },
          ...(indexed ? { indexes: { by_title: ["title"] } } : {}),
          access: { read: "appMembers", write: "appMembers" },
        },
      },
    },
    {
      "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { mutation, query } from "@server/_generated/server";

const note = v.object({ ${fields} });

export const create = mutation({
  args: { ${fields} },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const rename = mutation({
  args: { id: v.id("notes"), title: v.string().min(1).max(200) },
  returns: v.null(),
  handler: async (ctx, { id, title }) => {
    const found = await ctx.db.get("notes", id);
    if (found === null) {
      throw new Error("No such note");
    }
    await ctx.db.patch("notes", id, { title });
    return null;
  },
});

export const retitle = mutation({
  args: { id: v.id("notes"), title: v.string().min(1).max(200) },
  returns: v.null(),
  handler: async (ctx, { id, title }) => {
    const found = await ctx.db.get("notes", id);
    if (found === null) {
      throw new Error("No such note");
    }
    await ctx.db.replace("notes", id, { title });
    return null;
  },
});

export const rows = query({
  args: {},
  returns: v.array(note),
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(100);
    return notes
      .map(({ _id, _ownerId, _createdAt, _updatedAt, ...fields }) => fields)
      .toSorted((a, b) => (a.title < b.title ? -1 : 1));
  },
});
`,
    }
  );
};

/** The value `path` of the current release of `app` answers `by` for `input`. */
/**
 * What the audit log holds of version `version` of `app` made current:
 * its `version.published` event's detail, and the store's entries of
 * what its schema did to the records (`app.data.*`, the version's).
 */
const schemaAudit = async (app: AppId, version: number) => {
  const events = await allEvents();
  return {
    current: events.find(
      ({ action, target, detail }) =>
        action === "version.published" &&
        target?.id === app &&
        detail.version === version
    )?.detail,
    changes: events
      .filter(
        ({ action, target, detail }) =>
          action.startsWith("app.data.") &&
          action !== "app.data.erased" &&
          target?.id === app &&
          detail.version === version
      )
      .map(({ action, detail }) => ({ action, detail })),
  };
};

const valueOf = async (
  by: Caller,
  app: AppId,
  path: string,
  input: Json = {}
): Promise<Json> => {
  const current = await currentOf(app);
  if (current === null) {
    throw new Error("The App has no current version");
  }
  const result = await call(
    by,
    await loadRelease(env, app, current),
    path,
    input
  );
  if (!result.ok) {
    throw new Error(`${path} failed: ${JSON.stringify(result)}`);
  }
  return result.value;
};

/** The error code of `path` of `app`'s current release for `by`, or "ok". */
const codeOfCall = async (
  by: Caller,
  app: AppId,
  path: string,
  input: Json = {}
): Promise<string> => {
  const current = await currentOf(app);
  const result = await call(
    by,
    await loadRelease(env, app, current ?? 0),
    path,
    input
  );
  return result.ok ? "ok" : result.error.code;
};

/** Commits `files` as the App's next version, and answers its number. */
const nextVersion = async (
  owner: Caller,
  app: AppId,
  files: TestSource
): Promise<number> => {
  const committed = await commitDefined(env, owner, app, files);
  return committed.version;
};

describe(
  "activating a version of spec 8's layout",
  { timeout: 120_000 },
  () => {
    it("seals it on the App's own store, which the host creates, and its functions run", async () => {
      const { owner, app } = await appWith(notesFiles());
      const activated = await makeLive(env, owner, app, 1);
      expect(activated.version).toBe(1);

      const release = await loadRelease(env, app, 1);
      const [store] = await defaultStores(app);
      expect(release.store?.storeId).toBe(store?.storeId);

      await expect(
        call(owner, release, "notes.create", { title: "Launch" })
      ).resolves.toMatchObject({ ok: true });
      await expect(
        call(owner, release, "notes.titles", {})
      ).resolves.toStrictEqual({
        ok: true,
        value: ["Launch"],
      });
    });

    it("binds every later version to the same store, so the data stays", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      const first = await loadRelease(env, app, 1);
      await call(owner, first, "notes.create", { title: "Kept" });

      await commitDefined(env, owner, app, notesFiles("Notes 2"));
      await makeLive(env, owner, app, 2);
      const second = await loadRelease(env, app, 2);
      expect(second.store?.storeId).toBe(first.store?.storeId);
      await expect(defaultStores(app)).resolves.toHaveLength(1);
      await expect(
        call(owner, second, "notes.titles", {})
      ).resolves.toStrictEqual({
        ok: true,
        value: ["Kept"],
      });
    });

    it("lets another builder of the App activate on the store the first one's activation created", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      const first = await loadRelease(env, app, 1);
      await call(owner, first, "notes.create", { title: "Shared" });
      // A second builder, who doesn't manage the store the first created.
      const other = await person("builder");
      await addMember(env, owner, app, {
        type: "person",
        id: other.userId,
        role: "builder",
      });
      await commitDefined(env, other, app, notesFiles("Notes 2"));
      const activated = await makeLive(env, other, app, 2);
      const second = await loadRelease(env, app, 2);
      expect([
        activated.version,
        second.store?.storeId === first.store?.storeId,
        await call(other, second, "notes.titles", {}),
      ]).toStrictEqual([2, true, { ok: true, value: ["Shared"] }]);
    });

    it("is refused to someone who doesn't build the App, sealing it directly", async () => {
      const { owner, app } = await appWith(notesFiles());
      await commitDefined(env, owner, app, notesFiles("Notes 2"));
      const stranger = await person("builder");
      await expect(
        failure(
          async () => await sealRelease(env, { app, version: 2, by: stranger })
        )
      ).resolves.toBe("app.not_found");
      await expect(defaultStores(app)).resolves.toHaveLength(0);
    });

    it("creates no store for an App without tables", async () => {
      const { owner, app } = await appWith(emptyFiles);
      await makeLive(env, owner, app, 1);
      await expect(storeOf(app, 1)).resolves.toBeNull();
      await expect(defaultStores(app)).resolves.toHaveLength(0);
    });

    it("gives two Apps two stores, never one between them", async () => {
      const first = await appWith(notesFiles());
      const second = await appWith(notesFiles());
      await makeLive(env, first.owner, first.app, 1);
      await makeLive(env, second.owner, second.app, 1);
      const [a] = await defaultStores(first.app);
      const [b] = await defaultStores(second.app);
      expect(a?.storeId).toBeDefined();
      expect(a?.storeId).not.toBe(b?.storeId);
    });

    it("is refused to someone who doesn't build the App, who creates nothing", async () => {
      const { app } = await appWith(notesFiles());
      const stranger = await person("builder");
      await expect(
        failure(async () => await makeLive(env, stranger, app, 1))
      ).resolves.toBe("app.not_found");
      await expect(defaultStores(app)).resolves.toHaveLength(0);
      await expect(currentOf(app)).resolves.toBeNull();
    });

    it("gives two first activations at once one store, listed and audited once", async () => {
      const { owner, app } = await appWith(notesFiles());
      const outcomes = await Promise.all([
        failure(async () => await makeLive(env, owner, app, 1)),
        failure(async () => await makeLive(env, owner, app, 1)),
      ]);
      expect(outcomes).toContain("ok");
      const stores = await defaultStores(app);
      expect(stores).toHaveLength(1);
      const events = await allEvents();
      const created = events.filter(
        (event) => event.action === "store.created" && event.detail?.app === app
      );
      expect(created.map((event) => event.target?.id)).toStrictEqual([
        stores[0]?.storeId,
      ]);
      await expect(storeOf(app, 1)).resolves.toMatchObject({
        storeId: stores[0]?.storeId,
      });
    });

    it("refuses a revoked version, even one revoked as it is made current", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      await commitDefined(env, owner, app, notesFiles("Notes 2"));
      await makeLive(env, owner, app, 2);
      await commitDefined(env, owner, app, notesFiles("Notes 3"));
      await makeLive(env, owner, app, 3);
      const admin = await person("admin");

      // Revoked before: what it held is refused, restored and published.
      await revokeRelease(env, admin, { app, version: 1 }, "Leaks data");
      await expect(
        failure(async () => await restoredAndPublished(env, owner, app, 1))
      ).resolves.toBe("version.revoked");

      // Revoked between the check and the change: refused by the change.
      const { version: next } = await commitDefined(
        env,
        owner,
        app,
        notesFiles("Notes 4")
      );
      const racing = racingDb(async () => {
        await revokeRelease(env, admin, { app, version: next }, "Leaks data");
      }, /update "apps"/iu);
      await expect(
        failure(
          async () => await makeLive({ ...env, DB: racing }, owner, app, next)
        )
      ).resolves.toBe("version.revoked");
      await expect(currentOf(app)).resolves.toBe(3);
    });

    it("seals an older version restored and published on the App's own store, making no second one, its release kept or not", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      const [own] = await defaultStores(app);
      await commitDefined(env, owner, app, notesFiles("Notes 2"));
      await makeLive(env, owner, app, 2);
      await restoredAndPublished(env, owner, app, 1);
      await restoredAndPublished(env, owner, app, 2);
      // One whose release retention let go, on the same store too.
      await sweptAway(app, 1);
      const back = await restoredAndPublished(env, owner, app, 1);
      const bound = await env.DB.prepare(
        "SELECT DISTINCT store_id AS store FROM app_release_stores WHERE app_id = ?"
      )
        .bind(app)
        .all<{ store: string }>();
      expect({
        current: back.version,
        stores: await defaultStores(app),
        bound: bound.results.map(({ store }) => store),
      }).toStrictEqual({
        current: 5,
        stores: [own],
        bound: [own?.storeId],
      });
    });

    it("seals an older version restored and published on a fresh store once retention let go of its release and an admin of its store, and later versions share it", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      const [deleted] = await defaultStores(app);
      await commitDefined(env, owner, app, withoutNotes);
      await makeLive(env, owner, app, 2);
      // Version 1 kept binds its store; once retention lets it go, the
      // store can be deleted.
      await sweptAway(app, 1);
      await deleteStore(env, owner, deleted?.storeId ?? "");

      // Restored and published, sealed on the App's fresh default store:
      // its records went with the store an admin deleted.
      const back = await restoredAndPublished(env, owner, app, 1);
      expect(back.version).toBe(3);

      await commitDefined(env, owner, app, notesFiles("Notes 4"));
      await makeLive(env, owner, app, 4);
      const [fresh] = await defaultStores(app);
      expect(fresh?.storeId).not.toBe(deleted?.storeId);
      const release = await loadRelease(env, app, 4);
      expect(release.store?.storeId).toBe(fresh?.storeId);
      await expect(
        call(owner, release, "notes.create", { title: "Fresh" })
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses a version whose store is deleted as it is made current", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      const [store] = await defaultStores(app);
      await commitDefined(env, owner, app, withoutNotes);
      await makeLive(env, owner, app, 2);
      await commitDefined(env, owner, app, notesFiles("Notes 3"));
      // Its store gone as the statement runs (deletion itself is refused
      // while a version bound to it is kept: this is the guard behind that).
      const racing = racingDb(async () => {
        await env.DB.prepare(
          "UPDATE business_stores SET deleted_at = ? WHERE id = ?"
        )
          .bind(Date.now(), store?.storeId ?? "")
          .run();
      }, /update "apps"/iu);
      await expect(
        failure(
          async () => await makeLive({ ...env, DB: racing }, owner, app, 3)
        )
      ).resolves.toBe("data.store_unavailable");
      await expect(currentOf(app)).resolves.toBe(2);
    });

    it("refuses a version that can't be sealed, and leaves the current one", async () => {
      const { owner, app } = await appWith(notesFiles());
      await makeLive(env, owner, app, 1);
      await commitDefined(
        env,
        owner,
        app,
        withFiles(notesFiles(), {
          "server/broken.ts": 'throw new Error("Broken");\n',
        })
      );
      await expect(
        failure(async () => await makeLive(env, owner, app, 2))
      ).resolves.not.toBe("ok");
      await expect(currentOf(app)).resolves.toBe(1);
    });
  }
);

/** What deleting store `store` comes to for `by`: who manages it gets past `managedBy`. */
const deleting = async (by: Acting, store: string): Promise<string> =>
  await failure(async () => {
    await deleteStore(env, by, store);
  });

/** Makes `userId` a user of the organization, a role that doesn't build. */
const demote = async (userId: string): Promise<void> => {
  await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
    .bind(userId)
    .run();
};

// Who manages an App's store is who builds the App, decided on each call:
// a store is never shared on its own. Deleting it is how that shows: one
// who manages it is refused only because a kept release binds it
// (`data.store_bound`), anyone else as for a store that doesn't exist.
describe("an App's store", { timeout: 120_000 }, () => {
  it("is managed by whoever builds the App, not by the builder who first activated once they leave", async () => {
    const { owner, app } = await appWith(notesFiles());
    // A builder the App is shared with activates first, so the store's
    // inventory row names them as its creator.
    const first = await person("builder");
    await addMember(env, owner, app, {
      type: "person",
      id: first.userId,
      role: "builder",
    });
    await makeLive(env, first, app, 1);
    const [recorded] = await defaultStores(app);
    const store = recorded?.storeId ?? "";
    const whileBuilding = await deleting(first, store);
    await removeMember(env, owner, app, { type: "person", id: first.userId });
    const admin = await person("admin");
    expect([
      whileBuilding,
      await deleting(first, store),
      await deleting(owner, store),
      await deleting(admin, store),
    ]).toStrictEqual([
      "data.store_bound",
      "data.store_unavailable",
      "data.store_bound",
      "data.store_bound",
    ]);
  });

  it("identifies a revoked version that still binds the store", async () => {
    const { owner, app } = await appWith(notesFiles());
    await makeLive(env, owner, app, 1);
    const [recorded] = await defaultStores(app);
    const admin = await person("admin");
    await revokeRelease(
      env,
      admin,
      { app, version: 1 },
      "Withdraw this release"
    );
    await expect(
      deleteStore(env, admin, recorded?.storeId ?? "")
    ).rejects.toMatchObject({
      code: "data.store_bound",
      details: { version: 1, revoked: true },
    });
  });

  it("is managed by none of the App's users, nor anyone outside it, nor a builder whose organization role no longer builds", async () => {
    const { owner, app } = await appWith(notesFiles());
    await makeLive(env, owner, app, 1);
    const [recorded] = await defaultStores(app);
    const store = recorded?.storeId ?? "";
    const reader = await person("builder");
    await addMember(env, owner, app, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const outsider = await person("builder");
    const capped = await person("builder");
    await addMember(env, owner, app, {
      type: "person",
      id: capped.userId,
      role: "builder",
    });
    await demote(capped.userId);
    expect([
      await deleting(reader, store),
      await deleting(outsider, store),
      await deleting({ ...capped, role: "user" }, store),
    ]).toStrictEqual([
      "data.store_unavailable",
      "data.store_unavailable",
      "data.store_unavailable",
    ]);
  });

  it("is refused to everyone once its App row is gone", async () => {
    const creator = await person("builder");
    const store = await storeOfNewApp(env, creator);
    await drizzle(env.DB)
      .update(appDefaultStores)
      .set({ appId: "app_00000000000000000000missing" })
      .where(eq(appDefaultStores.storeId, store));
    const admin = await person("admin");
    expect([
      await deleting(creator, store),
      await deleting(admin, store),
    ]).toStrictEqual(["data.store_unavailable", "data.store_unavailable"]);
  });
});

describe("a store's definitions", { timeout: 120_000 }, () => {
  it("are recorded once each, numbered, and bound by each version", async () => {
    const { owner, app } = await appWith(notesFiles());
    await makeLive(env, owner, app, 1);
    // The same schema and functions in other code: one definition.
    await commitDefined(env, owner, app, notesFiles("Notes 2"));
    await makeLive(env, owner, app, 2);
    // Another table: a second definition.
    const widened = testApp(
      notesSpec({ tags: { fields: { name: "v.string()" } } }),
      notesFiles("Notes 3").files
    );
    await commitDefined(env, owner, app, widened);
    await makeLive(env, owner, app, 3);
    const [recorded] = await defaultStores(app);
    const store = recorded?.storeId ?? "";
    const definitions = await env.DB.prepare(
      "SELECT version, schema_hash AS schemaHash, function_manifest_hash AS functions, source_tree_hash AS tree FROM business_store_versions WHERE store_id = ? ORDER BY version"
    )
      .bind(store)
      .all<{
        version: number;
        schemaHash: string;
        functions: string;
        tree: string;
      }>();
    const bound = await env.DB.prepare(
      "SELECT version, store_version AS definition FROM app_release_stores WHERE store_id = ? ORDER BY version"
    )
      .bind(store)
      .all<{ version: number; definition: number }>();
    const [first, third] = await Promise.all([
      loadRelease(env, app, 1),
      loadRelease(env, app, 3),
    ]);
    expect([definitions.results, bound.results]).toStrictEqual([
      [
        {
          version: 1,
          schemaHash: first.store?.schemaHash,
          functions: first.store?.functionManifestHash,
          tree: first.manifest.sourceTreeHash,
        },
        {
          version: 2,
          schemaHash: third.store?.schemaHash,
          functions: third.store?.functionManifestHash,
          tree: third.manifest.sourceTreeHash,
        },
      ],
      [
        { version: 1, definition: 1 },
        { version: 2, definition: 1 },
        { version: 3, definition: 2 },
      ],
    ]);
  });
});

/** The hash of the schema the definition `files` hold declares. */
const schemaOf = async (files: TestApp): Promise<string> =>
  await schemaHash(definitionManifest(files.definition).schema);

/**
 * A Tickets App whose row rule reads each ticket's `team`, holding
 * `tickets` as their team's members wrote them, then a version renaming
 * `team` to `group` and making `title` a number by a migration (`handler`,
 * TypeScript over `row`, with `prelude` as its module's state; its fixture
 * of "abc" expects `fixtureTitle`): whether it published, and the
 * records it left, by ID.
 */
const teamRenamedMigration = async (
  tickets: readonly { id: string; team: string; title: string }[],
  handler: string,
  fixtureTitle: number,
  prelude = ""
) => {
  const first = testApp(
    {
      tables: {
        tickets: {
          fields: { title: "v.string()", team: "v.string()" },
          access: {
            read: "appMembers",
            write: "appMembers",
            rows: { read: [{ kind: "team", field: "team" }] },
          },
        },
      },
    },
    {
      "server/hello.ts": emptyFiles.files["server/hello.ts"] ?? "",
    }
  );
  const { owner, app } = await appWith(first);
  await makeLive(env, owner, app, 1);
  const [own] = await defaultStores(app);
  const store = env.DATA_STORES.getByName(own?.storeId ?? "");
  await runInDurableObject(store, (_, state) => {
    const [table] = state.storage.sql
      .exec<{ id: string }>("SELECT table_id AS id FROM sdk_tables")
      .toArray();
    const { hash } = state.storage.sql
      .exec<{ hash: string }>("SELECT contract_hash AS hash FROM sdk_store")
      .one();
    for (const { id, team, title } of tickets) {
      state.storage.sql.exec(
        `INSERT INTO sdk_records (table_id, record_id, owner_id, revision, created_at, updated_at, value_json, schema_hash)
          VALUES (?, ?, ?, 1, 0, 0, ?, ?)`,
        table?.id ?? "",
        id,
        owner.userId,
        JSON.stringify({ team, title }),
        hash
      );
    }
  });
  const renamed = definedWith(
    first,
    { op: "renameField", table: "tickets", field: "team", name: "group" },
    { op: "changeField", table: "tickets", field: "title", type: "v.number()" }
  );
  const second = await nextVersion(
    owner,
    app,
    withFiles(renamed, {
      "server/migrations/title.ts": `import { defineMigration, v } from "@grasp-os/sdk/app";

${prelude}

export default defineMigration({
  name: "title",
  table: "tickets",
  fromSchema: ${JSON.stringify(await schemaOf(first))},
  toSchema: ${JSON.stringify(await schemaOf(renamed))},
  input: v.object({ title: v.string(), team: v.string() }),
  output: v.object({ title: v.number(), group: v.string() }),
  fixtures: [
    { row: { title: "abc", team: "t_a" }, expect: { title: ${fixtureTitle}, group: "t_a" } },
  ],
  handler: ${handler},
});
`,
    })
  );

  const published = await failure(
    async () => await makeLive(env, owner, app, second)
  );
  const stored = await runInDurableObject(store, (_, state) =>
    state.storage.sql
      .exec<{ value: string }>(
        "SELECT value_json AS value FROM sdk_records ORDER BY record_id"
      )
      .toArray()
      .map(({ value }): unknown => JSON.parse(value))
  );
  return { published, stored };
};

/**
 * `evolvingFiles` with an optional `category` that is a number, and a
 * migration from the schema of `from`, where it is text, that answers
 * each record's `category` as `category` (TypeScript over `row`) derives it.
 */
const migratedFiles = async (
  from: TestApp,
  category: string
): Promise<TestApp> => {
  const files = evolvingFiles({ category: "v.number()" });
  return withFiles(files, {
    "server/migrations/category.ts": `import { defineMigration, v } from "@grasp-os/sdk/app";

export default defineMigration({
  name: "category",
  table: "notes",
  fromSchema: ${JSON.stringify(await schemaOf(from))},
  toSchema: ${JSON.stringify(await schemaOf(files))},
  input: v.object({ title: v.string(), category: v.string() }),
  output: v.object({
    title: v.string().min(1).max(200),
    category: v.number().optional(),
  }),
  fixtures: [
    { row: { title: "Fixture", category: "abc" }, expect: { title: "Fixture", category: 3 } },
  ],
  handler: (ctx, row) => ({ title: row.title, category: ${category} }),
});
`,
  });
};

/**
 * App `app`'s store as a minute after its schema was last applied, past
 * the settle window in which a publish over another version waits
 * (store-host.ts, `publishSettleMs`): "Publish again in a moment".
 */
const aMinuteLater = async (app: AppId): Promise<void> => {
  const [own] = await defaultStores(app);
  const store = env.DATA_STORES.getByName(own?.storeId ?? "");
  await runInDurableObject(store, (_, state) => {
    state.storage.sql.exec(
      "UPDATE sdk_store SET schema_applied_at = schema_applied_at - 61000"
    );
  });
};

/**
 * `env`, its stores' `method` first running `meanwhile`, once: what
 * happens while a publish or a reset waits on its store there.
 */
const storesWhere = (method: string, meanwhile: () => Promise<void>): Env => {
  let pending: (() => Promise<void>) | undefined = meanwhile;
  const stubOf = (stub: object): object =>
    new Proxy(stub, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          const before = property === method ? pending : undefined;
          if (before !== undefined) {
            pending = undefined;
            await before();
          }
          return await Reflect.apply(value, target, args);
        };
      },
    });
  return {
    ...env,
    DATA_STORES: new Proxy(env.DATA_STORES, {
      get: (target, property): unknown =>
        property === "getByName"
          ? (name: string) => stubOf(target.getByName(name))
          : Reflect.get(target, property),
    }),
  };
};

/**
 * App `app`, live at version 1 with a record whose `category` is text,
 * a code-only version 2 (version 1's schema), and a version 3 migrating
 * `category` to a number from version 1's schema.
 */
const raced = async () => {
  const first = evolvingFiles({ category: "v.string()" });
  const { owner, app } = await appWith(first);
  await makeLive(env, owner, app, 1);
  await valueOf(owner, app, "notes.create", {
    title: "Launch",
    category: "news",
  });
  const codeOnly = await nextVersion(
    owner,
    app,
    withFiles(first, {
      "server/hello.ts": emptyFiles.files["server/hello.ts"] ?? "",
    })
  );
  const migrated = await nextVersion(
    owner,
    app,
    await migratedFiles(first, "row.category.length")
  );
  return { owner, app, codeOnly, migrated };
};

/**
 * App `app`, live at version 1 with a record whose `category` is text,
 * and a publish of its migration to a number whose batch failed after
 * the store took the schema: what that publish refused with, what the
 * live version's calls answer then, and the version it left stranded.
 */
const unfinished = async () => {
  const first = evolvingFiles({ category: "v.string()" });
  const { owner, app } = await appWith(first);
  await makeLive(env, owner, app, 1);
  await valueOf(owner, app, "notes.create", {
    title: "Launch",
    category: "news",
  });
  // The migration as the draft, as a builder's change leaves it.
  const migrated = await nextVersion(
    owner,
    app,
    await migratedFiles(first, "row.category.length")
  );
  const { revision } = await draftOf(env, app);
  const drafted = await restoreVersion(
    env,
    appKind,
    owner,
    app,
    migrated,
    revision
  );
  // Its migration applied, then core's batch failing: the first
  // version's schema can't hold the numbers again.
  const refused = await failure(
    async () =>
      await publish(
        { ...env, DB: failingDb(/update "apps"/iu) },
        appKind,
        owner,
        app,
        drafted.revision
      )
  );
  return {
    owner,
    app,
    refused,
    stranded: await codeOfCall(owner, app, "notes.rows"),
    version: migrated + 1,
  };
};

describe(
  "a version's schema applied as it is published",
  { timeout: 180_000 },
  () => {
    it("applies an optional field, and an older version restored and published keeps its values", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });

      const second = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.string()" })
      );
      await makeLive(env, owner, app, second);
      const renamed = await valueOf(owner, app, "notes.create", {
        title: "Hiring",
        category: "jobs",
      });
      const replaced = await valueOf(owner, app, "notes.create", {
        title: "News",
        category: "press",
      });

      // The first version restored and published: it reads and writes its
      // own fields, and the store keeps what the second stored.
      await restoredAndPublished(env, owner, app, 1);
      await valueOf(owner, app, "notes.rename", {
        id: renamed,
        title: "Hired",
      });
      await valueOf(owner, app, "notes.retitle", {
        id: replaced,
        title: "Newsroom",
      });
      const firstRows = await valueOf(owner, app, "notes.rows");

      await restoredAndPublished(env, owner, app, second);
      expect({
        first: firstRows,
        second: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        first: [{ title: "Hired" }, { title: "Launch" }, { title: "Newsroom" }],
        second: [
          { title: "Hired", category: "jobs" },
          { title: "Launch" },
          { title: "Newsroom", category: "press" },
        ],
      });
    });

    it("brings a removed field's values back when a version from before its removal is restored as the draft and published", async () => {
      const { owner, app } = await appWith(
        evolvingFiles({ category: "v.string()" })
      );
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Hiring",
        category: "jobs",
      });
      const second = await nextVersion(owner, app, evolvingFiles());
      await makeLive(env, owner, app, second);
      const without = await valueOf(owner, app, "notes.rows");

      // Version 1 restored from its versions as the draft, its definition
      // too, and published as the next version.
      const { revision } = await draftOf(env, app);
      const restored = await restoreVersion(
        env,
        appKind,
        owner,
        app,
        1,
        revision
      );
      const live = await publish(env, appKind, owner, app, restored.revision);

      expect({
        without,
        live: live.version,
        back: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        without: [{ title: "Hiring" }],
        live: second + 1,
        back: [{ title: "Hiring", category: "jobs" }],
      });
    });

    it("restores and publishes an older version after a newer one changed only its indexes", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });
      const indexed = await nextVersion(
        owner,
        app,
        evolvingFiles({}, {}, { indexed: true })
      );
      await makeLive(env, owner, app, indexed);

      await restoredAndPublished(env, owner, app, 1);

      expect({
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({ current: 3, rows: [{ title: "Launch" }] });
    });

    it("refuses a type change without a migration, losing nothing, and the current version keeps running", async () => {
      const { owner, app } = await appWith(
        evolvingFiles({ category: "v.string()" })
      );
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Launch",
        category: "news",
      });

      const retyped = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.number()" })
      );
      await expect(
        failure(async () => await makeLive(env, owner, app, retyped))
      ).resolves.toBe("migration.required");

      expect({
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        current: 1,
        rows: [{ title: "Launch", category: "news" }],
      });
    });

    it("fills in a defaulted field as it publishes, and the records an older version wrote meanwhile", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });
      const defaulted = await nextVersion(
        owner,
        app,
        evolvingFiles({}, { category: 'v.string().default("general")' })
      );

      await makeLive(env, owner, app, defaulted);
      const filled = await valueOf(owner, app, "notes.rows");
      // The first version, restored and published, writes without the
      // field; restored and published again, the defaulted one fills it in.
      await restoredAndPublished(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Hiring" });
      const again = await restoredAndPublished(env, owner, app, defaulted);
      const events = await allEvents();

      // One event per fill, counting its records: none per record.
      expect({
        filled,
        after: await valueOf(owner, app, "notes.rows"),
        audited: events
          .filter(
            ({ action, target }) =>
              action === "app.data.filled" && target?.id === app
          )
          .map(({ actor, detail }) => ({ actor, detail })),
      }).toStrictEqual({
        filled: [{ title: "Launch", category: "general" }],
        after: [
          { title: "Hiring", category: "general" },
          { title: "Launch", category: "general" },
        ],
        audited: [defaulted, again.version].map((version) => ({
          actor: { type: "person", userId: owner.userId },
          detail: { table: "notes", field: "category", version, records: 1 },
        })),
      });
    });

    it("asks a value for the records that lack a new required field, and fills in the answer", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });
      const required = evolvingFiles({}, { category: "v.string()" });
      // Its writes keep the field it requires.
      const files = withFiles(required, {
        "server/notes.ts": (required.files["server/notes.ts"] ?? "").replaceAll(
          "{ title });",
          "{ title, category: found.category });"
        ),
      });
      const unanswered = await nextVersion(owner, app, files);
      const refused = await failure(
        async () => await makeLive(env, owner, app, unanswered)
      );
      const answered = await nextVersion(
        owner,
        app,
        redefined(files, (definition) => ({
          ...definition,
          answers: [
            {
              table: "table:notes",
              field: "field:notes.category",
              value: "general",
            },
          ],
        }))
      );
      await makeLive(env, owner, app, answered);

      expect({
        refused,
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "migration.required",
        rows: [{ title: "Launch", category: "general" }],
      });
    });

    it("keeps a renamed field's values by its stable ID, back and forth as older versions are restored and published", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Launch",
        category: "news",
      });
      const renamed = definedWith(first, {
        op: "renameField",
        table: "notes",
        field: "category",
        name: "topic",
      });
      const second = await nextVersion(
        owner,
        app,
        withFiles(renamed, {
          "server/notes.ts": (
            renamed.files["server/notes.ts"] ?? ""
          ).replaceAll("category", "topic"),
        })
      );

      await makeLive(env, owner, app, second);
      const moved = await valueOf(owner, app, "notes.rows");
      await valueOf(owner, app, "notes.create", {
        title: "Hiring",
        topic: "jobs",
      });
      await restoredAndPublished(env, owner, app, 1);
      const back = await valueOf(owner, app, "notes.rows");
      await restoredAndPublished(env, owner, app, second);

      expect({
        moved,
        back,
        again: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        moved: [{ title: "Launch", topic: "news" }],
        back: [
          { title: "Hiring", category: "jobs" },
          { title: "Launch", category: "news" },
        ],
        again: [
          { title: "Hiring", topic: "jobs" },
          { title: "Launch", topic: "news" },
        ],
      });
    });

    it("keeps a renamed table's records by its stable ID", async () => {
      const first = evolvingFiles();
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      const id = await valueOf(owner, app, "notes.create", { title: "Launch" });
      const renamed = definedWith(first, {
        op: "renameTable",
        table: "notes",
        name: "memos",
      });
      const second = await nextVersion(
        owner,
        app,
        withFiles(renamed, {
          "server/notes.ts": (
            renamed.files["server/notes.ts"] ?? ""
          ).replaceAll('"notes"', '"memos"'),
        })
      );

      await makeLive(env, owner, app, second);
      await valueOf(owner, app, "notes.rename", { id, title: "Launched" });

      expect({
        rows: await valueOf(owner, app, "notes.rows"),
        audited: await schemaAudit(app, second),
      }).toMatchObject({
        rows: [{ title: "Launched" }],
        audited: {
          current: {
            tablesRenamed: 1,
            fieldsRenamed: 0,
            tablesMigrated: 0,
            recordsRewritten: 0,
          },
          changes: [
            {
              action: "app.data.renamed",
              detail: {
                table: "memos",
                field: null,
                from: "notes",
                to: "memos",
                version: second,
              },
            },
          ],
        },
      });
    });

    it("keeps the store's version moving through a version without tables", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });
      const empty = await nextVersion(
        owner,
        app,
        withFiles(emptyFiles, {
          "server/notes.ts": "",
        })
      );
      await makeLive(env, owner, app, empty);
      const back = await nextVersion(owner, app, evolvingFiles());

      const published = await failure(
        async () => await makeLive(env, owner, app, back)
      );

      expect({
        published,
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({ published: "ok", rows: [{ title: "Launch" }] });
    });

    it("migrates a table whose row rule's field is renamed in the same version", async () => {
      const outcome = await teamRenamedMigration(
        [{ id: "r1", team: "t_a", title: "Launch" }],
        "(ctx, row) => ({ title: row.title.length, group: row.team })",
        3
      );

      expect(outcome).toStrictEqual({
        published: "ok",
        stored: [{ group: "t_a", title: 6 }],
      });
    });

    it("runs a migration on each team's records apart when that team's field is renamed in the same version", async () => {
      // Module state counts the records one call saw: across teams, a
      // call would carry one team's into another's.
      const outcome = await teamRenamedMigration(
        [
          { id: "r1", team: "t_a", title: "Launch" },
          { id: "r2", team: "t_b", title: "Hiring" },
        ],
        "(ctx, row) => { seen += 1; return { title: seen, group: row.team }; }",
        1,
        "let seen = 0;"
      );

      expect(outcome).toStrictEqual({
        published: "ok",
        stored: [
          { group: "t_a", title: 1 },
          { group: "t_b", title: 1 },
        ],
      });
    });

    it("runs a migration once on every record as it publishes, in one transaction with the schema", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      for (const [title, category] of [
        ["Launch", "news"],
        ["Hiring", "jobs!"],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one note after the other
        await valueOf(owner, app, "notes.create", { title, category });
      }
      const second = await nextVersion(
        owner,
        app,
        await migratedFiles(first, "row.category.length")
      );

      await makeLive(env, owner, app, second);

      expect({
        rows: await valueOf(owner, app, "notes.rows"),
        audited: await schemaAudit(app, second),
      }).toMatchObject({
        rows: [
          { title: "Hiring", category: 5 },
          { title: "Launch", category: 4 },
        ],
        audited: {
          current: {
            tablesMigrated: 1,
            recordsRewritten: 2,
          },
          changes: [
            {
              action: "app.data.migrated",
              detail: { table: "notes", records: 2, version: second },
            },
          ],
        },
      });
    });

    it("changes nothing when its migration fails midway, and the current version keeps running", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      for (const title of ["Alpha", "Bad", "Zulu"]) {
        // oxlint-disable-next-line no-await-in-loop -- one note after the other
        await valueOf(owner, app, "notes.create", { title, category: "news" });
      }
      const second = await nextVersion(
        owner,
        app,
        await migratedFiles(
          first,
          '(() => { if (row.title === "Bad") throw new Error("No"); return row.category.length; })()'
        )
      );

      const refused = await failure(
        async () => await makeLive(env, owner, app, second)
      );

      expect({
        refused,
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "migration.failed",
        current: 1,
        rows: [
          { title: "Alpha", category: "news" },
          { title: "Bad", category: "news" },
          { title: "Zulu", category: "news" },
        ],
      });
    });

    it("changes nothing for a builder demoted while its migration runs", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Launch",
        category: "news",
      });
      const second = await nextVersion(
        owner,
        app,
        await migratedFiles(first, "row.category.length")
      );

      const refused = await failure(
        async () =>
          await makeLive(
            storesWhere("stageMigration", async () => {
              await setRole(owner.userId, "user");
            }),
            owner,
            app,
            second
          )
      );
      await setRole(owner.userId, "builder");

      expect({
        refused,
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
        audited: await schemaAudit(app, second),
      }).toStrictEqual({
        refused: "role.forbidden",
        current: 1,
        rows: [{ title: "Launch", category: "news" }],
        audited: { current: undefined, changes: [] },
      });
    });

    it("goes live with its records migrated when connect can't be reached once they are", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Launch",
        category: "news",
      });
      // A source of the App's, so who reads it is asked of connect.
      const mail = await appConnection([], ["mail.search"], {
        audience: "everyone",
      });
      await storedGrant(
        { type: "app", id: app },
        { type: "connection", id: mail.id },
        ["mail.search"],
        "MAIL"
      );
      const second = await nextVersion(
        owner,
        app,
        await migratedFiles(first, "row.category.length")
      );
      let applying = false;
      const CONNECT = new Proxy(env.CONNECT, {
        get: (target, name): unknown =>
          applying && name === "connectionAccess"
            ? async () => {
                await Promise.resolve();
                throw new Error("Connect unavailable");
              }
            : Reflect.get(target, name),
      });

      await makeLive(
        {
          ...storesWhere("applySchema", async () => {
            await Promise.resolve();
            applying = true;
          }),
          CONNECT,
        },
        owner,
        app,
        second
      );

      expect({
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        current: second,
        rows: [{ title: "Launch", category: 4 }],
      });
    });

    it("makes one of two conflicting versions current when both are published at once", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      const asText = await nextVersion(
        owner,
        app,
        evolvingFiles({ colour: "v.string()" })
      );
      const asNumber = await nextVersion(
        owner,
        app,
        evolvingFiles({ colour: "v.number()" })
      );

      const outcomes = await Promise.all([
        failure(async () => await makeLive(env, owner, app, asText)),
        failure(async () => await makeLive(env, owner, app, asNumber)),
      ]);

      const winner = outcomes[0] === "ok" ? asText : asNumber;
      const [refused, made] = outcomes.toSorted();
      expect({
        // Refused at its store, the other's schema applied or being made
        // current, or by core's compare and set: never both applied.
        refused: [
          "migration.required",
          "migration.busy",
          "draft.conflict",
        ].includes(refused ?? ""),
        made,
        current: await currentOf(app),
        // The version made current still writes to its store.
        writes: await failure(
          async () =>
            await valueOf(owner, app, "notes.create", { title: "After" })
        ),
      }).toStrictEqual({
        refused: true,
        made: "ok",
        current: winner,
        writes: "ok",
      });
    });

    it("finishes a publish whose store took the schema before it stopped", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      const second = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.string()" })
      );
      // A publish of it that stopped after its store took its schema, and
      // before core made it current.
      await sealRelease(env, { app, version: second, by: owner });
      await applyVersionSchema(
        env,
        owner,
        await readBackRelease(env, app, second),
        1
      );

      await makeLive(env, owner, app, second);

      const events = await allEvents();
      const made = events.filter(
        (event) =>
          event.action === "version.published" &&
          event.target?.id === app &&
          event.detail.version === second &&
          event.detail.previous === 1
      );
      expect({
        current: await currentOf(app),
        changed: made.map(({ detail }) => detail.schemaChanged),
        writes: await failure(
          async () =>
            await valueOf(owner, app, "notes.create", { title: "After" })
        ),
      }).toStrictEqual({ current: second, changed: [false], writes: "ok" });
    });

    it("says a publish is unfinished when its migration can't be taken back, audits it, and finishes it as the draft is published again", async () => {
      const { owner, app, refused, stranded, version } = await unfinished();
      const events = await allEvents();
      await aMinuteLater(app);
      // The draft still holds the changes: the failed batch emptied nothing.
      const { revision } = await draftOf(env, app);
      const live = await publish(env, appKind, owner, app, revision);

      expect({
        refused,
        stranded,
        audited: events
          .filter(
            ({ action, target }) =>
              action === "app.version.unfinished" && target?.id === app
          )
          .map(({ detail }) => detail),
        live: live.version,
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "app.publish_unfinished",
        stranded: "migration.not_current",
        audited: [{ version, current: 1, code: "migration.required" }],
        live: version + 1,
        current: version + 1,
        rows: [{ title: "Launch", category: 4 }],
      });
    });

    it("finishes an unfinished publish whose draft was discarded, from the version restored and published", async () => {
      const { owner, app, version } = await unfinished();
      await aMinuteLater(app);
      const read = await draftOf(env, app);
      await discardInObject(await appDraftedAt(env, app), owner, read.revision);
      const { revision } = await draftOf(env, app);
      const restored = await restoreVersion(
        env,
        appKind,
        owner,
        app,
        version,
        revision
      );
      const live = await publish(env, appKind, owner, app, restored.revision);

      expect({
        live: live.version,
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        live: version + 1,
        rows: [{ title: "Launch", category: 4 }],
      });
    });

    it("puts the current version's schema back when the batch making another current fails, so it keeps working", async () => {
      const { owner, app } = await appWith(evolvingFiles());
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", { title: "Launch" });
      const second = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.string()" })
      );
      await makeLive(env, owner, app, second);
      const third = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.string()", topic: "v.string()" })
      );

      // The third's schema applied, then core's batch failing.
      const refused = await failure(
        async () =>
          await makeLive(
            { ...env, DB: failingDb(/update "apps"/iu) },
            owner,
            app,
            third
          )
      );
      const writes = await failure(
        async () =>
          await valueOf(owner, app, "notes.create", {
            title: "Hiring",
            category: "jobs",
          })
      );

      expect({
        refused,
        current: await currentOf(app),
        writes,
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "Error: D1 refused the batch",
        current: second,
        writes: "ok",
        rows: [{ title: "Hiring", category: "jobs" }, { title: "Launch" }],
      });
    });

    it("refuses a migration's apply once another version went live as it ran, however long ago, and every live record stays", async () => {
      const { owner, app, codeOnly, migrated } = await raced();

      // The code-only version goes live as the migration stages its
      // output, and stands past the settle window before it applies.
      const refused = await failure(
        async () =>
          await makeLive(
            storesWhere("stageMigration", async () => {
              await makeLive(env, owner, app, codeOnly);
              await aMinuteLater(app);
            }),
            owner,
            app,
            migrated
          )
      );

      expect({
        refused,
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "migration.busy",
        current: codeOnly,
        rows: [{ title: "Launch", category: "news" }],
      });
    });

    it("runs no migration once the version current moved before the publish read its store", async () => {
      const { owner, app, codeOnly, migrated } = await raced();

      // The code-only version goes live after the publish checked its base,
      // and stands past the settle window as the publish reads its store.
      const refused = await failure(
        async () =>
          await makeLive(
            storesWhere("schemaState", async () => {
              await makeLive(env, owner, app, codeOnly);
              await aMinuteLater(app);
            }),
            owner,
            app,
            migrated
          )
      );

      expect({
        refused,
        current: await currentOf(app),
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        refused: "draft.conflict",
        current: codeOnly,
        rows: [{ title: "Launch", category: "news" }],
      });
    });

    it("clears the schema a failed first publish applied, so the next publish changes a field's type without a migration", async () => {
      const { owner, app } = await appWith(
        evolvingFiles({ category: "v.string()" })
      );
      // Its schema applied, then core's batch failing.
      const refused = await failure(
        async () =>
          await makeLive(
            { ...env, DB: failingDb(/update "apps"/iu) },
            owner,
            app,
            1
          )
      );
      const [own] = await defaultStores(app);
      const held = await runInDurableObject(
        env.DATA_STORES.getByName(own?.storeId ?? ""),
        (_, state) => ({
          store: state.storage.sql
            .exec(
              "SELECT contract_hash, contract_manifest, schema_catalog, schema_version, schema_applied_at FROM sdk_store"
            )
            .one(),
          tables: state.storage.sql
            .exec("SELECT count(*) AS n FROM sdk_tables")
            .one().n,
        })
      );
      const events = await allEvents();
      const retyped = await nextVersion(
        owner,
        app,
        evolvingFiles({ category: "v.number()" })
      );

      await makeLive(env, owner, app, retyped);

      expect({
        refused,
        held,
        cleared: events
          .filter(
            ({ action, target }) =>
              action === "app.schema.cleared" && target?.id === app
          )
          .map(({ detail }) => detail),
        current: await currentOf(app),
        writes: await failure(
          async () =>
            await valueOf(owner, app, "notes.create", {
              title: "Launch",
              category: 4,
            })
        ),
      }).toStrictEqual({
        refused: "Error: D1 refused the batch",
        held: {
          store: {
            contract_hash: null,
            contract_manifest: null,
            schema_catalog: null,
            schema_version: null,
            schema_applied_at: null,
          },
          tables: 0,
        },
        cleared: [{ store: own?.storeId, tables: 1, version: 1 }],
        current: retyped,
        writes: "ok",
      });
    });

    it("audits app.version.unfinished and throws app.publish_unfinished when clearing a failed first publish is refused", async () => {
      const { owner, app } = await appWith(
        evolvingFiles({ category: "v.string()" })
      );
      await makeLive(
        { ...env, DB: failingDb(/update "apps"/iu) },
        owner,
        app,
        1
      ).catch(() => {});
      // With no version current, passing a stale appliedAt makes clearSchema
      // refuse with migration.busy, which unfinishedPublish must audit and report.
      const refused = await failure(async () => {
        await unfinishedPublish(env, owner, app, 1, 1);
      });
      const events = await allEvents();
      expect({
        refused,
        unfinished: events
          .filter(
            ({ action, target }) =>
              action === "app.version.unfinished" && target?.id === app
          )
          .map(({ detail }) => detail),
      }).toStrictEqual({
        refused: "app.publish_unfinished",
        unfinished: [{ version: 1, current: null, code: "migration.busy" }],
      });
    });

    it("migrates a table left out and kept as a version brings it back changed", async () => {
      const first = evolvingFiles({ category: "v.string()" });
      const { owner, app } = await appWith(first);
      await makeLive(env, owner, app, 1);
      await valueOf(owner, app, "notes.create", {
        title: "Launch",
        category: "news",
      });
      const without = withFiles(emptyFiles, { "server/notes.ts": "" });
      await makeLive(env, owner, app, await nextVersion(owner, app, without));
      const back = await nextVersion(
        owner,
        app,
        await migratedFiles(without, "row.category.length")
      );

      const published = await failure(
        async () => await makeLive(env, owner, app, back)
      );

      expect({
        published,
        rows: await valueOf(owner, app, "notes.rows"),
      }).toStrictEqual({
        published: "ok",
        rows: [{ title: "Launch", category: 4 }],
      });
    });
  }
);

/** How many mutation receipts `store` keeps. */
const receiptsOf = async (store: string): Promise<number> =>
  await runInDurableObject(env.DATA_STORES.getByName(store), (_, state) =>
    Number(
      state.storage.sql
        .exec("SELECT count(*) AS n FROM sdk_mutation_receipts")
        .one().n
    )
  );

/** The store's reset entries in the audit log: its own, then each table's. */
const resetAudit = async (store: string) => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, target, detail }) =>
        (action === "store.reset" && target?.id === store) ||
        (action === "app.data.erased" && detail.store === store)
    )
    .map(({ action, actor, detail }) => ({ action, actor, detail }));
};

/** A Notes App with one note, made current, and its store. */
const notedApp = async () => {
  const { owner, app } = await appWith(evolvingFiles());
  await makeLive(env, owner, app, 1);
  await valueOf(owner, app, "notes.create", { title: "Launch" });
  const bound = await storeOf(app, 1);
  return { owner, app, store: bound?.storeId ?? "" };
};

describe("resetting an App's data", { timeout: 120_000 }, () => {
  it("lets an admin reset every record, the App's name typed to confirm, and its current version runs again", async () => {
    const { owner, app, store } = await notedApp();
    const admin = await person("admin");

    const mistyped = await failure(async () => {
      await resetAppData(env, admin, app, "notes");
    });
    await resetAppData(env, admin, app, "Notes");
    const audited = await resetAudit(store);

    expect({
      mistyped,
      rows: await valueOf(owner, app, "notes.rows"),
      receipts: await receiptsOf(store),
      audited: audited.map(({ detail }) => detail),
    }).toStrictEqual({
      mistyped: "app.reset_name_mismatch",
      rows: [],
      receipts: 0,
      audited: [
        {
          app,
          tables: 1,
          records: 1,
          files: 0,
          outbox: 0,
          version: 1,
        },
        { store, table: "notes", records: 1 },
      ],
    });
  });

  it("resets over a current version without tables, applying its schema (none) as its version", async () => {
    const { owner, app } = await appWith(evolvingFiles());
    await makeLive(env, owner, app, 1);
    await valueOf(owner, app, "notes.create", { title: "Launch" });
    const empty = await nextVersion(
      owner,
      app,
      withFiles(emptyFiles, {
        "server/notes.ts": "",
      })
    );
    await makeLive(env, owner, app, empty);
    const admin = await person("admin");

    const reset = await failure(async () => {
      await resetAppData(env, admin, app, "Notes");
    });
    // Its tables back, and empty: the reset took every record.
    await restoredAndPublished(env, owner, app, 1);

    expect({
      reset,
      rows: await valueOf(owner, app, "notes.rows"),
    }).toStrictEqual({ reset: "ok", rows: [] });
  });

  it("resets nothing, refusing nothing, for an App whose current version has no tables", async () => {
    const { owner, app } = await appWith(emptyFiles);
    await makeLive(env, owner, app, 1);
    const admin = await person("admin");

    await expect(
      failure(async () => {
        await resetAppData(env, admin, app, "Notes");
      })
    ).resolves.toBe("ok");
  });

  it("refuses a full reset to the App's builders, changing nothing", async () => {
    const { owner, app } = await notedApp();

    expect({
      builder: await failure(async () => {
        await resetAppData(env, owner, app, "Notes");
      }),
      rows: await valueOf(owner, app, "notes.rows"),
    }).toStrictEqual({
      builder: "role.forbidden",
      rows: [{ title: "Launch" }],
    });
  });

  it("refuses a reset that read the version current before another went live, however long ago, changing nothing", async () => {
    const { owner, app, codeOnly } = await raced();
    const admin = await person("admin");

    // The code-only version goes live after the reset read version 1 as
    // current, and stands past the settle window before the store resets.
    const refused = await failure(async () => {
      await resetAppData(
        storesWhere("resetData", async () => {
          await makeLive(env, owner, app, codeOnly);
          await aMinuteLater(app);
        }),
        admin,
        app,
        "Notes"
      );
    });

    expect({
      refused,
      current: await currentOf(app),
      rows: await valueOf(owner, app, "notes.rows"),
    }).toStrictEqual({
      refused: "migration.busy",
      current: codeOnly,
      rows: [{ title: "Launch", category: "news" }],
    });
  });

  it("refuses a reset when an unsettled publish has already applied a newer version to the store", async () => {
    const { owner, app, codeOnly } = await raced();
    const admin = await person("admin");
    let refused = "not-run";

    // While codeOnly has applied its schema to the store and is about to
    // commit current_version = 2 in D1, resetAppData must refuse immediately
    // with migration.busy and leave v2's data untouched.
    await makeLive(
      {
        ...env,
        DB: racingDb(async () => {
          refused = await failure(async () => {
            await resetAppData(env, admin, app, "Notes");
          });
        }, /^update "apps"/iu),
      },
      owner,
      app,
      codeOnly
    );

    expect({
      refused,
      current: await currentOf(app),
      rows: await valueOf(owner, app, "notes.rows"),
    }).toStrictEqual({
      refused: "migration.busy",
      current: codeOnly,
      rows: [{ title: "Launch", category: "news" }],
    });
  });
});
