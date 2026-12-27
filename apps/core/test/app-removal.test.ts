import { appIdSchema } from "@grasp-os/shared/ids";
import type { Role } from "@grasp-os/shared/roles";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { functionRoles } from "../src/apps/access.ts";
import { appFor } from "../src/apps/apps.ts";
import { eraseDraft, eraseOwedDrafts } from "../src/apps/drafts/erasures.ts";
import { addIntegration } from "../src/apps/integrations.ts";
import { eraseRemovedAppData, removeApp } from "../src/apps/removal.ts";
import { updateApp } from "../src/apps/settings.ts";
import type { Acting } from "../src/auth/identity.ts";
import { deleteStore } from "../src/data-stores/data-stores.ts";
import { requestPermission } from "../src/permissions/permissions.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import { watchEnds } from "../src/rpc/socket-watchers.ts";
import { published, settlingStop } from "./apps.ts";
import { steppedDb } from "./d1-faults.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { auditedDuring, outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";

// Removing an App (apps/removal.ts), from its threat model: someone without
// the right removes it; its work outlives it; it is reached afterwards;
// its grants outlive it, or its versions' pictures; it takes with it what
// it doesn't own (its store, its records); a race with a restore; and its
// removal goes unrecorded.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 60_000 };

const personApi = async (role: Role) => await signedInApi(idp, role);
type Person = Awaited<ReturnType<typeof personApi>>;

/** A real PNG, 8 by 8 pixels, from Pillow (organization-logo.test.ts). */
const realPng = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAGUlEQVR42mNkYGhQYGDARCwMCgxYweCUAABobwJednxjlwAAAABJRU5ErkJggg=="
  ),
  (char) => char.codePointAt(0) ?? 0
);

/**
 * A new App of `owner`'s, published, with a picture of that version,
 * shared with `members`, then archived.
 */
const archivedApp = async (
  owner: Person,
  members: { person: Person; role: "user" | "builder" }[] = []
): Promise<string> => {
  const { id } = await owner.api.apps.create({ name: `Desk ${unique()}` });
  await published(id);
  await owner.api.apps.setPicture(id, 1, realPng);
  for (const { person, role } of members) {
    // oxlint-disable-next-line no-await-in-loop -- one share at a time
    await owner.api.apps.members.add(id, {
      type: "person",
      id: person.userId,
      role,
    });
  }
  await owner.api.apps.archive(id);
  return id;
};

/** `person` as core's functions take a caller. */
const acting = (
  person: Person,
  role: Role
): Acting & { email: string; name: string; expiresAt: string } => ({
  userId: person.userId,
  email: `${person.userId}@acme.test`,
  name: "Person",
  role,
  teams: [],
  staff: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

/** The App's store, with its inventory row. */
const ownedStore = async (app: string): Promise<string> => {
  const store = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO business_stores (id, owner_id, created_at) VALUES (?, 'someone', ?)"
    ).bind(store, Date.now()),
    env.DB.prepare(
      "INSERT INTO app_default_stores (app_id, store_id, created_at) VALUES (?, ?, ?)"
    ).bind(app, store, Date.now()),
  ]);
  return store;
};

const rowCount = async (sql: string, ...values: unknown[]) => {
  const row = await env.DB.prepare(sql)
    .bind(...values)
    .first<{ n: number }>();
  return row?.n ?? -1;
};

/**
 * An archived App of `owner`'s, published, whose draft changes a file:
 * what its object keeps, to erase as it goes.
 */
const draftedArchivedApp = async (owner: Person): Promise<string> => {
  const { id: app } = await owner.api.apps.create({ name: `Desk ${unique()}` });
  await published(app);
  const subject = { kind: "app", id: app } as const;
  const { revision } = await owner.api.drafts.get(subject);
  await owner.api.drafts.write(subject, revision, { "notes.md": "Secret\n" });
  await owner.api.apps.archive(app);
  return app;
};

/** How many checkpoints App `app`'s object keeps of its draft. */
const keptCheckpoints = async (app: string): Promise<number> =>
  await runInDurableObject(
    appPreview(env, appIdSchema.parse(app)),
    (_instance, state) =>
      state.storage.sql
        .exec<{ n: number }>("SELECT count(*) AS n FROM checkpoints")
        .one().n
  );

/** Whether App `app`'s draft is recorded erased: 1, or 0 while owed. */
const draftErased = async (app: string): Promise<number> =>
  await rowCount(
    "SELECT count(*) AS n FROM apps WHERE id = ? AND draft_erased_at IS NOT NULL",
    app
  );

/** Core's env with every App's object refusing `discard`, as one out of reach. */
const discardFailing = (): Env => ({
  ...env,
  APP_PREVIEWS: new Proxy(env.APP_PREVIEWS, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "getByName" && typeof value === "function") {
        return (key: string): unknown =>
          new Proxy(Reflect.apply(value, target, [key]), {
            get: (stub, called): unknown =>
              called === "discard"
                ? async () => {
                    await Promise.resolve();
                    throw new Error("Network connection lost.");
                  }
                : Reflect.get(stub, called),
          });
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  }),
});

/** The env an object of core's was made with. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The object has no env");
  }
  return objectEnv;
};

/** `target`'s `key`, a method bound to it. */
const passOn = (target: object, key: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, key);
  if (typeof value !== "function") {
    return value;
  }
  return (...args: unknown[]): unknown => {
    const answer: unknown = Reflect.apply(value, target, args);
    return answer;
  };
};

/**
 * `db`, but with `meanwhile` run once, right after the first statement
 * whose SQL `at` matches has run, alone or in a batch: another request's writes landing
 * between two of the removal's own reads and its write.
 */
const interleaved = (
  db: D1Database,
  at: (query: string) => boolean,
  meanwhile: () => Promise<void>
): D1Database => {
  let ran = false;
  const real = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const queries = new WeakMap<D1PreparedStatement, string>();
  const after = async <T>(query: string, answer: Promise<T>): Promise<T> => {
    const value = await answer;
    if (!ran && at(query)) {
      ran = true;
      await meanwhile();
    }
    return value;
  };
  const wrap = (
    statement: D1PreparedStatement,
    query: string
  ): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get: (target, key) => {
        switch (key) {
          case "bind": {
            return (...values: unknown[]) =>
              wrap(target.bind(...values), query);
          }
          case "first": {
            return async (column?: string) =>
              await after(
                query,
                column === undefined ? target.first() : target.first(column)
              );
          }
          case "all": {
            return async () => await after(query, target.all());
          }
          case "run": {
            return async () => await after(query, target.run());
          }
          case "raw": {
            return async (options?: { columnNames?: boolean }) =>
              await after(
                query,
                options?.columnNames === true
                  ? target.raw({ columnNames: true })
                  : target.raw()
              );
          }
          default: {
            return passOn(target, key);
          }
        }
      },
    });
    real.set(wrapped, statement);
    queries.set(wrapped, query);
    return wrapped;
  };
  return new Proxy(db, {
    get: (target, key) => {
      if (key === "prepare") {
        return (query: string) => wrap(target.prepare(query), query);
      }
      if (key === "batch") {
        // A check's reads come in a batch too (apps/access.ts `appRoleReads`).
        return async (statements: D1PreparedStatement[]) =>
          await after(
            statements
              .map((statement) => queries.get(statement) ?? "")
              .join("\n"),
            target.batch(
              statements.map((statement) => real.get(statement) ?? statement)
            )
          );
      }
      return passOn(target, key);
    },
  });
};

describe("removing an App", slow, () => {
  it("is for its owner or an admin, never a builder who isn't its owner, or anyone while it isn't archived", async () => {
    const [owner, builder, admin] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("admin"),
    ]);
    const { id: live } = await owner.api.apps.create({
      name: `Live ${unique()}`,
    });
    const archived = await archivedApp(owner, [
      { person: builder, role: "builder" },
    ]);

    expect({
      notArchived: await outcome(owner.api.apps.remove(live)),
      byBuilder: await outcome(builder.api.apps.remove(archived)),
      byAdmin: await outcome(admin.api.apps.remove(archived)),
    }).toStrictEqual({
      notArchived: "app.remove_unarchived",
      byBuilder: "app.remove_forbidden",
      byAdmin: "ok",
    });
  });

  it("leaves nothing of it to reach, ends its grants and members, keeps its store, and is recorded once", async () => {
    const [owner, user] = await Promise.all([
      personApi("builder"),
      personApi("user"),
    ]);
    const app = await archivedApp(owner, [{ person: user, role: "user" }]);
    const store = await ownedStore(app);
    await env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, personal) VALUES (?, 'app', ?, 'connection', 'connection-outlook', '[\"mail.list\"]', 'OUTLOOK', 'active', ?, ?, 0)"
    )
      .bind(crypto.randomUUID(), app, owner.userId, Date.now())
      .run();
    const pictures = async () => {
      const listed = await env.FILES.list({ prefix: `apps/${app}/pictures/` });
      return listed.objects.length;
    };
    const picturesBefore = await pictures();
    const events = await auditedDuring(async () => {
      await owner.api.apps.remove(app);
    });
    const listed = await owner.api.apps.list();

    expect({
      removed: events
        .filter(({ action }) => action === "app.removed")
        .map(({ target }) => target?.id),
      get: await outcome(owner.api.apps.get(app)),
      // What a call of any of its functions reads its caller's roles by.
      functions: await outcome(
        functionRoles(env, acting(owner, "builder"), appIdSchema.parse(app))
      ),
      listed: listed.some(({ id }) => id === app),
      restore: await outcome(owner.api.apps.restore(app)),
      again: await outcome(owner.api.apps.remove(app)),
      members: await rowCount(
        "SELECT count(*) AS n FROM app_members WHERE app_id = ?",
        app
      ),
      activeGrants: await rowCount(
        "SELECT count(*) AS n FROM permissions WHERE subject_type = 'app' AND subject_id = ? AND status <> 'revoked'",
        app
      ),
      store: await rowCount(
        "SELECT count(*) AS n FROM business_stores WHERE id = ? AND deleted_at IS NULL",
        store
      ),
      keyed: await rowCount(
        "SELECT count(*) AS n FROM app_default_stores WHERE store_id = ? AND app_id = ?",
        store,
        app
      ),
      // Its version's picture goes with it.
      pictures: [picturesBefore, await pictures()],
      draftErased: await rowCount(
        "SELECT count(*) AS n FROM apps WHERE id = ? AND draft_erased_at IS NOT NULL",
        app
      ),
    }).toStrictEqual({
      removed: [app],
      get: "app.not_found",
      functions: "app.not_found",
      listed: false,
      restore: "app.not_found",
      again: "app.not_found",
      members: 0,
      activeGrants: 0,
      store: 1,
      keyed: 1,
      pictures: [1, 0],
      draftErased: 1,
    });
  });

  it("ends the pages that follow its draft as gone", async () => {
    const owner = await personApi("builder");
    const app = await archivedApp(owner);
    const response = await appPreview(env, appIdSchema.parse(app)).fetch(
      `https://draft-followers/?${new URLSearchParams({ person: owner.userId, after: "0" }).toString()}`,
      { headers: { Upgrade: "websocket" } }
    );
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("No socket");
    }
    const closed = Promise.withResolvers<number>();
    socket.addEventListener("close", (event) => {
      closed.resolve(event.code);
    });
    socket.accept();

    await owner.api.apps.remove(app);

    await expect(closed.promise).resolves.toBe(watchEnds.gone);
  });

  it("logs an erasure owed a day as an error only once the clock tried it before, however long ago the App went", async () => {
    const owner = await personApi("builder");
    const app = await draftedArchivedApp(owner);
    await removeApp(discardFailing(), acting(owner, "builder"), app);
    // Two days on, as for an App removed long before.
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const errors = vi.spyOn(console, "error");
    const warnings = vi.spyOn(console, "warn");
    onTestFinished(() => {
      vi.useRealTimers();
      errors.mockRestore();
      warnings.mockRestore();
    });
    const said = (spied: typeof errors, event: string) =>
      spied.mock.calls.some(([fields]: unknown[]) => {
        const parsed = z
          .object({ event: z.string(), id: z.string() })
          .safeParse(fields);
        return parsed.data?.event === event && parsed.data.id === app;
      });

    await eraseOwedDrafts(discardFailing());
    const first = {
      overdue: said(errors, "draft.erasure_overdue"),
      unerased: said(warnings, "draft.unerased"),
    };
    await eraseOwedDrafts(discardFailing());

    expect({
      first,
      second: said(errors, "draft.erasure_overdue"),
    }).toStrictEqual({
      first: { overdue: false, unerased: true },
      second: true,
    });
  });

  it("erases its draft by the clock once an erasure that got part of the way failed", async () => {
    const owner = await personApi("builder");
    const app = await draftedArchivedApp(owner);
    const stub = appPreview(env, appIdSchema.parse(app));
    // Its object's storage out of reach: the removal's erasure fails part
    // way, its draft erased, the preview's seals not.
    const files: unknown = await runInDurableObject(stub, (instance) => {
      const objectEnv = envOf(instance);
      const was: unknown = Reflect.get(objectEnv, "FILES");
      Reflect.set(objectEnv, "FILES", {
        list: async () => {
          await Promise.resolve();
          throw new Error("R2 is unavailable.");
        },
      });
      return was;
    });
    await owner.api.apps.remove(app);
    const owed = {
      kept: await keptCheckpoints(app),
      erased: await draftErased(app),
    };
    await runInDurableObject(stub, (instance) => {
      Reflect.set(envOf(instance), "FILES", files);
    });

    await eraseOwedDrafts(env);

    expect({
      owed,
      after: {
        kept: await keptCheckpoints(app),
        erased: await draftErased(app),
      },
    }).toStrictEqual({
      owed: { kept: 0, erased: 0 },
      after: { kept: 0, erased: 1 },
    });
  });

  it("records its draft erased by the clock when the record failed after the erasure", async () => {
    const owner = await personApi("builder");
    const app = await draftedArchivedApp(owner);
    await owner.api.apps.remove(app);
    await env.DB.prepare("UPDATE apps SET draft_erased_at = NULL WHERE id = ?")
      .bind(app)
      .run();
    // The record of an erasure that landed refused.
    const recordRefused: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (name === "prepare" && typeof value === "function") {
            return (query: string): unknown => {
              if (
                query.includes("draft_erased_at") &&
                query.startsWith("update")
              ) {
                throw new Error("D1 is away.");
              }
              return Reflect.apply(value, target, [query]);
            };
          }
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };

    const failed = await outcome(eraseDraft(recordRefused, "app", app));
    const owed = {
      kept: await keptCheckpoints(app),
      erased: await draftErased(app),
    };
    await eraseOwedDrafts(env);

    expect({
      failed,
      owed,
      erased: await draftErased(app),
    }).toStrictEqual({
      failed: "Error: D1 is away.",
      owed: { kept: 0, erased: 0 },
      erased: 1,
    });
  });

  it("erases its draft in its object, by the clock when that failed as it was removed", async () => {
    const owner = await personApi("builder");
    const app = await draftedArchivedApp(owner);
    // Its object out of reach as the App goes.
    await removeApp(discardFailing(), acting(owner, "builder"), app);
    const owed = {
      kept: await keptCheckpoints(app),
      erased: await draftErased(app),
    };
    await eraseOwedDrafts(env);

    expect({
      owed,
      after: {
        kept: await keptCheckpoints(app),
        erased: await draftErased(app),
      },
    }).toStrictEqual({
      owed: { kept: 1, erased: 0 },
      after: { kept: 0, erased: 1 },
    });
  });

  it("requires a removed App and its exact name, even for an admin, and never accepts a builder's confirmation", async () => {
    const owner = await personApi("builder");
    const admin = await personApi("admin");
    const { id, name } = await owner.api.apps.create({ name: "Accounts" });
    const erase = async (person: Person, app: string, typed = name) =>
      await outcome(person.api.apps.eraseRemovedData(app, typed));
    const live = await erase(admin, id);
    await owner.api.apps.archive(id);
    const archived = await erase(admin, id);
    await owner.api.apps.remove(id);
    const refused = {
      live,
      archived,
      missing: await erase(admin, crypto.randomUUID()),
      malformed: await erase(admin, "wrong"),
      owner: await erase(owner, id),
      guessed: await erase(owner, crypto.randomUUID()),
      mismatch: await erase(admin, id, "accounts"),
    };
    const events = await auditedDuring(async () => {
      await admin.api.apps.eraseRemovedData(id, name);
      await admin.api.apps.eraseRemovedData(id, name);
    });
    expect(refused).toStrictEqual({
      live: "app.not_found",
      archived: "app.not_found",
      missing: "app.not_found",
      malformed: "app.not_found",
      owner: "role.forbidden",
      guessed: "role.forbidden",
      mismatch: "app.erase_name_mismatch",
    });
    expect(
      events.filter(({ action }) => action === "brain.memory.erased")
    ).toMatchObject([
      {
        target: { type: "app", id },
        actor: { userId: admin.userId },
        detail: { cause: "removed_app_data_erased", memories: 0 },
      },
    ]);
  });

  it("keeps the store if its deleting admin is demoted before the closing mark", async () => {
    const admin = await personApi("admin");
    const app = await archivedApp(admin);
    const { name } = await admin.api.apps.get(app);
    const store = await ownedStore(app);
    await admin.api.apps.remove(app);
    const db = steppedDb([
      [
        /^update "business_stores" set "closing_at"/iu,
        async (run) => {
          await env.DB.prepare(
            "UPDATE members SET role = 'user' WHERE user_id = ?"
          )
            .bind(admin.userId)
            .run();
          return await run();
        },
      ],
    ]);
    const by = acting(admin, "admin");
    await expect(
      eraseRemovedAppData({ ...env, DB: db }, by, app, name)
    ).rejects.toMatchObject({ code: "role.forbidden" });
    await expect(eraseRemovedAppData(env, by, app, name)).rejects.toMatchObject(
      { code: "role.forbidden" }
    );
    await expect(
      rowCount(
        "SELECT count(*) AS n FROM business_stores WHERE deleted_at IS NULL AND closing_at IS NULL AND id = ?",
        store
      )
    ).resolves.toBe(1);
  });

  it("leaves its store to the organization's admins, never its owner, so its records are never stuck", async () => {
    const [owner, admin] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
    ]);
    const app = await archivedApp(owner);
    const store = await ownedStore(app);
    const { name } = await owner.api.apps.get(app);
    // Deleting a retained store must still work when its connection is gone.
    await storedGrant(
      { type: "app", id: app },
      { type: "connection", id: crypto.randomUUID() },
      ["mail.search"],
      "MAIL"
    );
    await expect(outcome(admin.api.apps.get(app))).resolves.toBe(
      "app.unreadable"
    );
    await owner.api.apps.remove(app);
    // Its owner still builds in the organization, yet manages it no more.
    expect({
      byOwner: await outcome(deleteStore(env, acting(owner, "builder"), store)),
      byAdmin: await outcome(admin.api.apps.eraseRemovedData(app, name)),
      repeated: await outcome(admin.api.apps.eraseRemovedData(app, name)),
    }).toStrictEqual({
      byOwner: "data.store_unavailable",
      byAdmin: "ok",
      repeated: "ok",
    });
  });

  it("is never undone by a restore racing it: one of the two wins, and a removed App stays removed", async () => {
    const owner = await personApi("builder");
    const apps = await Promise.all(
      [1, 2, 3].map(async () => await archivedApp(owner))
    );
    const outcomes: { app: string; restored: unknown; removed: unknown }[] = [];
    const events = await auditedDuring(async () => {
      await Promise.all(
        apps.map(async (app) => {
          // Both read it archived; whichever writes second is refused.
          const [restored, removed] = await Promise.all([
            outcome(owner.api.apps.restore(app)),
            outcome(owner.api.apps.remove(app)),
          ]);
          outcomes.push({ app, restored, removed });
        })
      );
    });
    const raced = await Promise.all(
      outcomes.map(async ({ app, restored, removed }) => {
        const row = await env.DB.prepare(
          "SELECT archived_at IS NOT NULL AS archived, removed_at IS NOT NULL AS removed FROM apps WHERE id = ?"
        )
          .bind(app)
          .first<{ archived: number; removed: number }>();
        const recorded = events
          .filter(({ target }) => target?.id === app)
          .map(({ action }) => action)
          .filter(
            (action) => action === "app.restored" || action === "app.removed"
          );
        return {
          oneWon: (restored === "ok") !== (removed === "ok"),
          stored:
            removed === "ok"
              ? row?.archived === 1 && row.removed === 1
              : row?.archived === 0 && row.removed === 0,
          recorded:
            recorded.length === 1 &&
            recorded[0] === (removed === "ok" ? "app.removed" : "app.restored"),
        };
      })
    );

    expect(raced).toStrictEqual(
      Array.from({ length: 3 }, () => ({
        oneWon: true,
        stored: true,
        recorded: true,
      }))
    );
  });

  it("waits for the stops of the archive it writes over, however the App changed between its checks", async () => {
    const owner = await personApi("builder");
    const [sameArchive, newerArchive] = await Promise.all([
      archivedApp(owner),
      archivedApp(owner),
    ]);
    // Right after the removal found no stop settling: a stop claimed for
    // the same archive; or a restore, new work, and another archive,
    // whose stop is settling.
    const removedWith = async (app: string, meanwhile: D1PreparedStatement[]) =>
      await outcome(
        removeApp(
          {
            ...env,
            DB: interleaved(
              env.DB,
              (query) => query.includes("stop_requested_at"),
              async () => {
                await env.DB.batch(meanwhile);
              }
            ),
          },
          acting(owner, "builder"),
          app
        )
      );
    const events = await auditedDuring(async () => {
      await removedWith(sameArchive, settlingStop(sameArchive));
      await removedWith(newerArchive, [
        env.DB.prepare(
          "UPDATE apps SET archived_at = archived_at + 60000 WHERE id = ?"
        ).bind(newerArchive),
        ...settlingStop(newerArchive),
      ]);
    });
    const removed = await rowCount(
      "SELECT count(*) AS n FROM apps WHERE id IN (?, ?) AND removed_at IS NOT NULL",
      sameArchive,
      newerArchive
    );

    expect({
      removed,
      recorded: events.filter(({ action }) => action === "app.removed").length,
      // Asked again, it is refused up front, its stop still settling.
      again: await outcome(owner.api.apps.remove(sameArchive)),
    }).toStrictEqual({ removed: 0, recorded: 0, again: "app.stops_pending" });
  });

  it("records the name an admin can confirm when a rename lands just before removal", async () => {
    const admin = await personApi("admin");
    const app = await archivedApp(admin);
    const by = acting(admin, "admin");
    const name = "Renamed before removal";
    const db = interleaved(
      env.DB,
      (query) => query.includes("stop_requested_at"),
      async () => {
        await updateApp(env, by, app, { name });
      }
    );
    const events = await auditedDuring(async () => {
      await removeApp({ ...env, DB: db }, by, app);
    });
    const removed = events.find(({ action }) => action === "app.removed");
    expect(removed?.detail.name).toBe(name);
    await admin.api.apps.eraseRemovedData(app, name);
  });

  it("takes no change that read the App before it was removed: no new name, no integration", async () => {
    const owner = await personApi("builder");
    const [renamed, integrated] = await Promise.all([
      archivedApp(owner),
      archivedApp(owner),
    ]);
    // Removed right after the change first read the App.
    const removedMeanwhile = (app: string): Env => ({
      ...env,
      DB: interleaved(
        env.DB,
        (query) => query.includes('"apps"'),
        async () => {
          await env.DB.prepare(
            "UPDATE apps SET removed_at = ?, removed_by = ?, current_version = NULL WHERE id = ?"
          )
            .bind(Date.now(), owner.userId, app)
            .run();
        }
      ),
    });
    const events = await auditedDuring(async () => {
      await outcome(
        updateApp(
          removedMeanwhile(renamed),
          acting(owner, "builder"),
          renamed,
          {
            name: "Renamed after removal",
          }
        )
      );
      await outcome(
        addIntegration(
          removedMeanwhile(integrated),
          acting(owner, "builder"),
          integrated,
          { source: "native", id: "slack" }
        )
      );
    });

    expect({
      name: await rowCount(
        "SELECT count(*) AS n FROM apps WHERE id = ? AND name = 'Renamed after removal'",
        renamed
      ),
      integrations: await rowCount(
        "SELECT count(*) AS n FROM app_integrations WHERE app_id = ?",
        integrated
      ),
      recorded: events.map(({ action }) => action),
    }).toStrictEqual({ name: 0, integrations: 0, recorded: [] });
  });

  it("takes no permission request that read the App before it was removed, and the database refuses any other write that would, but to what it is", async () => {
    const owner = await personApi("builder");
    const app = await archivedApp(owner);
    const by = acting(owner, "builder");
    // Removed right after the request first read the App.
    const racing = {
      ...env,
      DB: interleaved(
        env.DB,
        (query) => query.includes('"apps"'),
        async () => {
          await env.DB.prepare(
            "UPDATE apps SET removed_at = ?, removed_by = ?, current_version = NULL WHERE id = ?"
          )
            .bind(Date.now(), owner.userId, app)
            .run();
        }
      ),
    };
    const requested = await outcome(
      requestPermission(
        racing,
        by,
        {
          subject: { type: "app", appId: app },
          object: { type: "platform" },
          actions: ["brain"],
          binding: "BRAIN",
        },
        {
          app: async (id, role) => await appFor(env, by, id, role),
          resource: () => {
            throw new Error("Only the App is named here");
          },
        }
      )
    );
    // Whatever writes next, the database itself refuses it.
    const direct = await outcome(
      env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      )
        .bind(app, owner.userId, owner.userId, Date.now())
        .run()
    );
    const restored = await outcome(
      env.DB.prepare("UPDATE apps SET archived_at = NULL WHERE id = ?")
        .bind(app)
        .run()
    );

    // What it is stays open, for erasure, retention and migrations.
    const renamed = await outcome(
      env.DB.prepare("UPDATE apps SET name = 'Erased' WHERE id = ?")
        .bind(app)
        .run()
    );

    expect({
      renamed,
      requested,
      requests: await rowCount(
        "SELECT count(*) AS n FROM permissions WHERE subject_type = 'app' AND subject_id = ?",
        app
      ),
      direct: direct === "ok",
      restored: restored === "ok",
      archived: await env.DB.prepare(
        "SELECT archived_at IS NOT NULL AS archived FROM apps WHERE id = ?"
      )
        .bind(app)
        .first("archived"),
    }).toStrictEqual({
      renamed: "ok",
      requested: "app.not_found",
      requests: 0,
      direct: false,
      restored: false,
      archived: 1,
    });
  });

  it("changes nothing when a restore lands first", async () => {
    const owner = await personApi("builder");
    const app = await archivedApp(owner);
    // The restore wins; the App is usable again, and stays.
    await owner.api.apps.restore(app);
    const events = await auditedDuring(async () => {
      await outcome(owner.api.apps.remove(app));
    });

    const kept = await owner.api.apps.get(app);

    expect({
      refused: await outcome(owner.api.apps.remove(app)),
      recorded: events.filter(({ action }) => action === "app.removed").length,
      archived: kept.archived,
    }).toStrictEqual({
      refused: "app.remove_unarchived",
      recorded: 0,
      archived: false,
    });
  });
});
