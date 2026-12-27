import { createHash } from "node:crypto";

import {
  definitionSources,
  generatedFiles,
  readDefinition,
} from "@grasp-os/runtime/definition";
import { appLimits } from "@grasp-os/shared/app-limits";
import { appIdSchema, blueprintIdSchema } from "@grasp-os/shared/ids";
import type {
  DeclaredPermission,
  Authority,
} from "@grasp-os/shared/permissions";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { BuiltinBlueprint } from "#blueprints";

import {
  createFromBlueprint,
  installBuiltinBlueprint,
  removeBuiltinBlueprint,
} from "../src/apps/blueprints.ts";
import { draftOf } from "../src/apps/drafts/drafted.ts";
import { startAppBinding } from "../src/apps/workflow-bindings.ts";
import {
  installBuiltins,
  loadBuiltinRelease,
} from "../src/builtins/builtins.ts";
import type { Release } from "../src/builtins/builtins.ts";
import { blueprintsDigestText } from "../src/builtins/digest.ts";
import { builtins, fingerprintOf } from "../src/builtins/start.ts";
import { appOf } from "./app-definitions.ts";
import { commitApp, grantReviewed, racingDb } from "./apps.ts";
import { gateVerdict } from "./draft-verdicts.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { fakeProvider, testModel } from "./model-provider.ts";
import { configuredLimits } from "./quota-limits.ts";
import { calledAs } from "./sealed-apps.ts";
import { auditedDuring, outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { testBinding } from "./test-env.ts";

// The built-in blueprints: blueprints that ship with each release,
// installed on the first request (src/builtins/builtins.ts) as blueprints like
// any other (src/apps/blueprints.ts). These tests start from the ways that can
// fail: a built-in isn't listed, or can't be created from, as any
// blueprint is; it leaves an App behind that anyone finds, changes, runs,
// shares or asks permissions for; anyone, an admin too, unmarks it; a
// changed release doesn't reach it, is recorded twice when two installs
// race, or changes an App already created from it; an unchanged release
// writes again; a failure halfway is recorded as done; someone who builds
// can't find or copy it, or a user can; a copy doesn't ask for what the
// release declares, or keeps asking once it no longer does; and a
// built-in the release ships doesn't build; and one the release no
// longer ships stays offered, takes Apps created from it along when it
// goes, or is recorded as gone while it stays.
//
// The global setup embeds the tests' own built-in, `hello`
// (test/fixtures/blueprints/), with the release's, which may be none. The tests of a file
// share their storage, so each test that changes the built-in starts from
// the release, installed again, and ends by installing it again.

const idp = mockIdp();

/**
 * A migration's statement that deletes rows: readD1Migrations keeps the
 * comments before each statement.
 */
const deleteStatement = /^DELETE\b/mu;

/** This release's built-ins, blueprints included. */
const release = await loadBuiltinRelease();

const hello = (): BuiltinBlueprint => {
  const found = release.blueprints.find(({ id }) => id === "hello");
  if (!found) {
    throw new Error("The global setup didn't embed the tests' built-in");
  }
  return found;
};

/**
 * The files an App created from `blueprint` (of a release) holds: its own,
 * and what Grasp generates among them (`server/_generated/`), as every
 * version's.
 */
const committed = (
  blueprint: Pick<BuiltinBlueprint, "files" | "definition"> | undefined
): Readonly<Record<string, string>> | undefined =>
  blueprint === undefined
    ? undefined
    : appOf(readDefinition(JSON.parse(blueprint.definition)), blueprint.files)
        .files;

/** The singleton's install, asked for by an isolate of this release. */
const ensureInstalled = async (): Promise<boolean> =>
  await builtins(env).ensureInstalled(await fingerprintOf(release));

/** A release of these blueprints, as this one but for them, with the digest its build would embed. */
const releaseOf = (blueprints: readonly BuiltinBlueprint[]): Release => ({
  ...release,
  blueprints,
  blueprintsDigest: createHash("sha256")
    .update(blueprintsDigestText(blueprints))
    .digest("hex"),
});

/**
 * This release, with each built-in changed as `change` says of it: another
 * release, with the digest its build would embed.
 */
const releaseChanging = (
  change: (blueprint: BuiltinBlueprint) => Partial<BuiltinBlueprint>
): Release =>
  releaseOf(
    release.blueprints.map((blueprint) => ({
      ...blueprint,
      ...change(blueprint),
    }))
  );

/** This release without `hello`: a later one that no longer ships it. */
const withoutHello = (): Release =>
  releaseOf(release.blueprints.filter(({ id }) => id !== "hello"));

/**
 * This release, with `hello` changed as `change` says: another release,
 * with the digest its build would embed.
 */
const releaseWith = (change: Partial<BuiltinBlueprint>): Release =>
  releaseChanging((blueprint) => (blueprint.id === "hello" ? change : {}));

/** Where `hello` keeps its greeting, a function of its release. */
const greetings = "server/greetings.ts";

/** A release whose `hello` greets differently. */
const changedHello = (): Release =>
  releaseWith({
    files: {
      ...hello().files,
      [greetings]: `${hello().files[greetings]}\n// Changed.\n`,
    },
  });

/** Installs `of` as the singleton would, whatever it installed before. */
const install = async (of: Release, coreEnv: Env = env): Promise<boolean> =>
  await runInDurableObject(builtins(env), async (_instance, state) => {
    await state.storage.delete("installed");
    return await installBuiltins(coreEnv, state.storage, of);
  });

/** The release's built-ins, installed again. */
const reinstall = async (): Promise<void> => {
  await expect(install(release)).resolves.toBeTruthy();
};

/** `hello` as stored. */
const helloRow = async () =>
  await env.DB.prepare(
    "SELECT name, description, tree, definition, permissions FROM blueprints WHERE id = 'hello'"
  ).first<{
    name: string;
    description: string;
    tree: string;
    definition: string;
    permissions: string;
  }>();

/** The actions of the audit events of `hello` in `events`. */
const helloActions = (
  events: { action: string; target?: { id: string } }[]
): string[] =>
  events
    .filter(({ target }) => target?.id === "hello")
    .map(({ action }) => action);

/** A permission to recall from the platform's Brain. */
const brainGrant: DeclaredPermission = {
  object: { type: "platform" },
  actions: ["brain"],
  binding: "NOTES",
};

/** A workflow value of an object of `fields`, all required. */
const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/**
 * A workflow a release ships with `hello`: a model, bound as `model` to
 * the catalog's `contract`, greets its input's `who`.
 */
const greeter = (contract: string): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ line: { kind: "string" } }),
    result: { line: { $expr: "greet.line" } },
    bindings: { model: { contract } },
    steps: [
      {
        id: "greet",
        type: "generate",
        instructions: "Greet them.",
        input: { who: { $expr: "args.who" } },
        returns: objectSchema({ line: { kind: "string" } }),
      },
    ],
  });

/** A release whose `hello` ships `greeter` as `greet`, binding `contract`. */
const shippingGreeter = (contract: string, definition = greeter(contract)) =>
  releaseWith({
    contracts: [{ key: contract, kind: "model" }],
    workflows: [{ alias: "greet", binding: "GREET", definition }],
  });

/** An App's authority, for the person `by`, on its first version. */
const authorityOf = (app: string, by: string): Authority => ({
  subject: { type: "app", appId: appIdSchema.parse(app) },
  onBehalfOf: by,
  mode: "interactive",
  appVersion: 1,
});

/** The trees stored for `hello`, by their hashes. */
const helloTrees = async (): Promise<string[]> => {
  const { objects } = await env.FILES.list({
    prefix: "blueprints/hello/trees/",
  });
  return objects
    .map(({ key }) => key.replace(/^.*\//u, "").replace(/\.json$/u, ""))
    .toSorted((one, other) => one.localeCompare(other));
};

/** `files`, where every delete fails. */
const refusingDeletes = (files: R2Bucket): R2Bucket =>
  new Proxy(files, {
    get: (target, key) => {
      if (key === "delete") {
        return async () => {
          await Promise.resolve();
          throw new Error("R2 unavailable");
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** `one` before `other`, by their IDs. */
const byId = (one: { id: string }, other: { id: string }): number =>
  one.id.localeCompare(other.id);

/** A built-in's name, as a changed release names it. */
const renamed = (name: string): string => `${name}, changed`;

const writesBlueprint = /^update "blueprints"/iu;

/** `racingDb`, racing the batch that changes a blueprint. */
const dbRacing = (first: () => Promise<unknown>): D1Database =>
  racingDb(first, writesBlueprint);

describe("the built-in blueprints", () => {
  it("are every folder under apps/core/blueprints, and the tests' own", () => {
    // Vite lists the folders at build time; the build embeds each one.
    const folders = Object.keys(
      import.meta.glob("../blueprints/*/blueprint.json")
    ).map((file) => file.split("/")[2] ?? file);
    expect(release.blueprints.map(({ id }) => id).toSorted()).toStrictEqual(
      [...folders, "hello"].toSorted()
    );
  });

  it("hold their config and schema exactly as their definition generates them", () => {
    expect(
      release.blueprints.map(({ id, files }) => ({
        id,
        generated: {
          [generatedFiles.config]: files[generatedFiles.config],
          [generatedFiles.schema]: files[generatedFiles.schema],
        },
      }))
    ).toStrictEqual(
      release.blueprints.map(({ id, definition }) => ({
        id,
        generated: definitionSources(readDefinition(JSON.parse(definition))),
      }))
    );
  });

  it("are blueprints that everyone who builds finds and creates from, and users don't", async () => {
    await expect(ensureInstalled()).resolves.toBeTruthy();
    const builder = await signedInApi(idp, "builder");
    const user = await signedInApi(idp, "user");

    // Shared with nobody, and found by every builder all the same.
    const listed = await builder.api.apps.blueprints.list();
    expect(listed.find(({ id }) => id === "hello")).toMatchObject({
      id: "hello",
      name: hello().name,
      description: hello().description,
      app: null,
      version: null,
      markedBy: null,
      permissions: [],
    });

    const created = await builder.api.apps.blueprints.create("hello", {
      name: "Our hello",
    });
    await makeLive(env, await builder.api.whoami(), created.app.id, 1);
    expect({
      blueprint: created.app.blueprint,
      owner: created.app.owner,
      permissions: created.permissions,
      files: await builder.api.versions.files(
        { kind: "app", id: created.app.id },
        1
      ),
      greeting: await calledAs(
        await builder.api.whoami(),
        created.app.id,
        { name: "greetings.hello", kind: "mutation" },
        { name: "Ann" }
      ),
    }).toStrictEqual({
      blueprint: "hello",
      owner: builder.userId,
      permissions: [],
      files: committed(hello()),
      greeting: { ok: true, value: "Hello, Ann: greeting 1" },
    });

    // Users build no Apps: they neither find a built-in nor create from one.
    const theirs = await user.api.apps.blueprints.list();
    expect({
      found: theirs.some(({ id }) => id === "hello"),
      create: await outcome(
        user.api.apps.blueprints.create("hello", { name: "Mine" })
      ),
    }).toStrictEqual({ found: false, create: "role.forbidden" });
  });

  it("leave no App behind, and can't be unmarked, by an admin neither", async () => {
    await expect(ensureInstalled()).resolves.toBeTruthy();
    const admin = await signedInApi(idp, "admin");
    const before = await helloRow();
    const listed = await admin.api.apps.list();

    expect({
      // No App for anyone to change, run, share or ask permissions for.
      apps: listed.filter(({ owner }) => owner === "grasp"),
      unmark: await outcome(admin.api.apps.blueprints.unmark("hello")),
      calls: await outcome(
        admin.api.permissions.request({
          subject: { type: "agent", agentId: `agent-${unique()}` },
          object: { type: "app", appId: "hello" },
          actions: ["read"],
          binding: "HELLO",
        })
      ),
      after: await helloRow(),
    }).toStrictEqual({
      apps: [],
      // Only the release changes it.
      unmark: "role.forbidden",
      // There's no App of it to call.
      calls: "app.not_found",
      after: before,
    });
  });

  // One test per built-in, each within its own time limit: on a slow
  // runner only a built-in that is slow fails, and a new one is covered as
  // it ships. Each signs in a builder of its own, so a retry never finds
  // an App an attempt before it created.
  it.each(release.blueprints.map((blueprint) => [blueprint.id, blueprint]))(
    "each create an App that builds: %s",
    async (_id, blueprint) => {
      await expect(ensureInstalled()).resolves.toBeTruthy();
      const builder = await signedInApi(idp, "builder");
      const created = await builder.api.apps.blueprints.create(blueprint.id, {
        name: blueprint.name,
      });
      // It becomes current, as its creator makes it.
      await makeLive(env, await builder.api.whoami(), created.app.id, 1);
      // Its draft, which changes nothing, passes the App's gate: its pages
      // the compiler's checks, with the references they import
      // (`@server/_generated/api`), as its preview opens them.
      const { revision } = await draftOf(env, created.app.id);
      const verdict = await gateVerdict(created.app.id, revision);
      const pages = Object.keys(blueprint.files).some((path) =>
        path.startsWith("src/routes/")
      );
      if (
        verdict.outcome !== "passed" ||
        (pages &&
          (verdict.builds.pages.status !== "ok" ||
            verdict.builds.pages.diagnostics.length > 0))
      ) {
        throw new Error(
          `The draft of ${blueprint.id} doesn't pass: ${JSON.stringify(verdict.builds)}`
        );
      }
    }
  );

  it("take a changed release once, and leave Apps created from them alone", async () => {
    await reinstall();
    const admin = await signedInApi(idp, "admin");
    const before = await helloRow();
    const created = await admin.api.apps.blueprints.create("hello", {
      name: "Kept",
    });

    const events = await auditedDuring(async () => {
      await expect(install(changedHello())).resolves.toBeTruthy();
      // Installed again with nothing changed: nothing more is written.
      await expect(install(changedHello())).resolves.toBeTruthy();
    });
    const after = await admin.api.apps.blueprints.create("hello", {
      name: "Changed",
    });
    const stored = await helloRow();
    expect({
      changed: stored?.tree !== before?.tree,
      audited: helloActions(events),
      kept: await admin.api.versions.files(
        { kind: "app", id: created.app.id },
        1
      ),
      after: await admin.api.versions.files(
        { kind: "app", id: after.app.id },
        1
      ),
    }).toStrictEqual({
      changed: true,
      audited: ["blueprint.changed"],
      kept: committed(hello()),
      after: committed(
        changedHello().blueprints.find(({ id }) => id === "hello")
      ),
    });

    await reinstall();
  });

  it("each take a changed name and the longest description an App may have, audited", async () => {
    const admin = await signedInApi(idp, "admin");
    await reinstall();
    // Every built-in the release ships, the tests' own and the real ones:
    // one the install rejects leaves every install after it partial.
    const description = "d".repeat(appLimits.descriptionLength);
    const events = await auditedDuring(async () => {
      await expect(
        install(
          releaseChanging(({ name }) => ({ name: renamed(name), description }))
        )
      ).resolves.toBeTruthy();
    });
    const ids = new Set(release.blueprints.map(({ id }) => id));
    const listed = await admin.api.apps.blueprints.list();
    expect({
      listed: listed
        .filter(({ id }) => ids.has(id))
        .toSorted(byId)
        .map(({ id, name, description: listedDescription }) => [
          id,
          name,
          listedDescription,
        ]),
      audited: events
        .filter(({ target }) => ids.has(target?.id ?? ""))
        .map(({ action, target, detail }) => ({
          id: target?.id ?? "",
          action,
          name: detail.name,
          description: detail.description,
        }))
        .toSorted(byId),
    }).toStrictEqual({
      listed: release.blueprints
        .toSorted(byId)
        .map(({ id, name }) => [id, renamed(name), description]),
      // What each became, the description by its SHA-256: the audit log
      // keeps identifiers, never content.
      audited: release.blueprints.toSorted(byId).map(({ id, name }) => ({
        id,
        action: "blueprint.changed",
        name: renamed(name),
        description: createHash("sha256").update(description).digest("hex"),
      })),
    });

    await reinstall();
  });

  it("are recorded once when two installs race to change them", async () => {
    await reinstall();
    const changed = changedHello().blueprints.find(({ id }) => id === "hello");
    if (!changed) {
      throw new Error("There's no changed hello");
    }

    const events = await auditedDuring(async () => {
      const racing: Env = {
        ...env,
        DB: dbRacing(async () => {
          await installBuiltinBlueprint(env, changed);
        }),
      };
      // The other install changed it first: this one changes nothing, and
      // records nothing.
      await expect(
        outcome(installBuiltinBlueprint(racing, changed))
      ).resolves.toBe("ok");
    });
    const raced = await helloRow();
    await expect(install(changedHello())).resolves.toBeTruthy();
    expect({
      stored: raced,
      audited: helloActions(events),
    }).toStrictEqual({
      stored: await helloRow(),
      audited: ["blueprint.changed"],
    });

    await reinstall();
  });

  it("aren't recorded as installed after a failure halfway, and the next install finishes", async () => {
    await reinstall();
    const before = await helloRow();
    const down: Env = {
      ...env,
      DB: dbRacing(() => {
        throw new Error("D1 unavailable");
      }),
    };

    await expect(install(changedHello(), down)).resolves.toBeFalsy();
    const stamped = await runInDurableObject(
      builtins(env),
      async (_instance, state) => await state.storage.get("installed")
    );
    expect([stamped, await helloRow()]).toStrictEqual([undefined, before]);

    await expect(install(changedHello())).resolves.toBeTruthy();
    const finished = await helloRow();
    expect(finished?.tree).not.toBe(before?.tree);

    await reinstall();
  });

  it("keep only the tree of the release they are at, and delete one a failed delete left at the next install", async () => {
    await reinstall();
    const before = await helloRow();
    const deletesDown: Env = { ...env, FILES: refusingDeletes(env.FILES) };

    // The row moves on whether or not the old tree is deleted.
    await expect(install(changedHello(), deletesDown)).resolves.toBeTruthy();
    const changed = await helloRow();
    const leftBehind = await helloTrees();
    await expect(install(changedHello())).resolves.toBeTruthy();
    const deletedNext = await helloTrees();
    const admin = await signedInApi(idp, "admin");
    const created = await admin.api.apps.blueprints.create("hello", {
      name: "From the release it is at",
    });
    expect({
      leftBehind,
      deletedNext,
      created: await admin.api.versions.files(
        { kind: "app", id: created.app.id },
        1
      ),
    }).toStrictEqual({
      leftBehind: [before?.tree ?? "", changed?.tree ?? ""].toSorted(
        (one, other) => one.localeCompare(other)
      ),
      deletedNext: [changed?.tree],
      created: committed(
        changedHello().blueprints.find(({ id }) => id === "hello")
      ),
    });

    await reinstall();
    await expect(helloTrees()).resolves.toStrictEqual([before?.tree]);
  });

  it("are removed by the first release that no longer ships them, once, leaving Apps created from them working and marked blueprints as they are, and installed again by one that ships them", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const copy = await builder.api.apps.blueprints.create("hello", {
      name: "Kept",
    });
    await makeLive(env, await builder.api.whoami(), copy.app.id, 1);
    // A blueprint a builder marked, which no release ships either.
    const { id: marked } = await builder.api.apps.blueprints.mark(
      copy.app.id,
      1
    );

    const events = await auditedDuring(async () => {
      await expect(install(withoutHello())).resolves.toBeTruthy();
      // Installed again: nothing more is removed, or recorded.
      await expect(install(withoutHello())).resolves.toBeTruthy();
    });
    const listed = await builder.api.apps.blueprints.list();
    const created = await outcome(
      builder.api.apps.blueprints.create("hello", { name: "Too late" })
    );
    const fromMarked = await outcome(
      builder.api.apps.blueprints.create(marked, { name: "From the marked" })
    );
    const label = await env.DB.prepare(
      "SELECT blueprint FROM apps WHERE id = ?"
    )
      .bind(copy.app.id)
      .first<{ blueprint: string }>();
    const removed = {
      audited: helloActions(events),
      markedAudited: events.filter(({ target }) => target?.id === marked),
      listed: listed
        .map(({ id }) => id)
        .filter((id) => [marked, "hello"].includes(id)),
      created,
      fromMarked,
      trees: await helloTrees(),
      label: label?.blueprint,
      kept: await builder.api.versions.files(
        { kind: "app", id: copy.app.id },
        1
      ),
      greeting: await calledAs(
        await builder.api.whoami(),
        copy.app.id,
        { name: "greetings.hello", kind: "mutation" },
        { name: "Ann" }
      ),
    };

    const again = await auditedDuring(reinstall);
    const relisted = await builder.api.apps.blueprints.list();
    expect({
      removed,
      again: helloActions(again),
      listed: relisted.some(({ id }) => id === "hello"),
    }).toStrictEqual({
      removed: {
        audited: ["blueprint.removed"],
        markedAudited: [],
        listed: [marked],
        created: "app.blueprint_not_found",
        fromMarked: "ok",
        trees: [],
        label: "hello",
        kept: committed(hello()),
        greeting: { ok: true, value: "Hello, Ann: greeting 1" },
      },
      again: ["blueprint.installed"],
      listed: true,
    });

    await reinstall();
  });

  it("keep one whose removal failed whole, for the next install to remove or a release that ships it again to offer", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const before = await helloTrees();
    const removalDown: Env = {
      ...env,
      DB: racingDb(() => {
        throw new Error("D1 unavailable");
      }, /^delete from "blueprints"/iu),
    };
    const logged = vi.spyOn(console, "error").mockReturnValue();
    let partial: boolean;
    let failures: number;
    try {
      partial = await install(withoutHello(), removalDown);
      // Read before the spy is restored, which forgets its calls.
      failures = logged.mock.calls
        .flat()
        .map((entry) => JSON.stringify(entry))
        .filter((entry) =>
          entry.includes("builtins.blueprint_remove_failed")
        ).length;
    } finally {
      logged.mockRestore();
    }
    const stamped = await runInDurableObject(
      builtins(env),
      async (_instance, state) => await state.storage.get("installed")
    );
    const left = {
      row: (await helloRow()) !== null,
      trees: await helloTrees(),
    };

    // A release that ships it again (a rollback) finds it whole.
    await reinstall();
    const created = await builder.api.apps.blueprints.create("hello", {
      name: "After a failed removal",
    });
    expect({
      partial,
      failures,
      stamped,
      left,
      created: await builder.api.versions.files(
        { kind: "app", id: created.app.id },
        1
      ),
    }).toStrictEqual({
      partial: false,
      failures: 1,
      stamped: undefined,
      left: { row: true, trees: before },
      created: committed(hello()),
    });
  });

  it("are removed though their trees' delete fails, which a release that ships them again rewrites and tidies", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const before = await helloTrees();
    const deletesDown: Env = { ...env, FILES: refusingDeletes(env.FILES) };

    await expect(install(withoutHello(), deletesDown)).resolves.toBeTruthy();
    const removed = { row: await helloRow(), trees: await helloTrees() };
    await reinstall();
    const created = await builder.api.apps.blueprints.create("hello", {
      name: "After a failed delete",
    });
    expect({
      removed,
      trees: await helloTrees(),
      created: await builder.api.versions.files(
        { kind: "app", id: created.app.id },
        1
      ),
    }).toStrictEqual({
      removed: { row: null, trees: before },
      trees: before,
      created: committed(hello()),
    });
  });

  it("refuse a create that read one just before its removal as gone, not with the missing code", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    // Removed, row and trees, between the create reading its row and its code.
    const racing: R2Bucket = new Proxy(env.FILES, {
      get: (target, key) => {
        if (key === "get") {
          return async (...args: Parameters<R2Bucket["get"]>) => {
            if (args[0].startsWith("blueprints/hello/")) {
              await removeBuiltinBlueprint(
                env,
                blueprintIdSchema.parse("hello")
              );
            }
            return await target.get(...args);
          };
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    try {
      const refused = await outcome(
        createFromBlueprint(
          { ...env, FILES: racing },
          await builder.api.whoami(),
          "hello",
          { name: "Raced" }
        )
      );
      expect(refused).toBe("app.blueprint_not_found");
    } finally {
      await reinstall();
    }
  });

  it("ask, in each App created from them, for what their release declares, and stop when it no longer does", async () => {
    await reinstall();
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const declared = brainGrant;
    const declaring = releaseWith({ permissions: [declared] });
    // Another release: every isolate installs it again.
    await expect(fingerprintOf(declaring)).resolves.not.toBe(
      await fingerprintOf(release)
    );
    const redeclared = await auditedDuring(async () => {
      await expect(install(declaring)).resolves.toBeTruthy();
      // Installed again: nothing more is written.
      await expect(install(declaring)).resolves.toBeTruthy();
    });
    const listed = await builder.api.apps.blueprints.list();
    expect({
      declared: listed.find(({ id }) => id === "hello")?.permissions,
      audited: helloActions(redeclared),
    }).toStrictEqual({
      declared: [declared],
      audited: ["blueprint.changed"],
    });

    // A copy asks for it, for an admin to grant, and gets it.
    const created = await builder.api.apps.blueprints.create("hello", {
      name: "Asks",
    });
    const [asked] = created.permissions;
    expect(created.permissions).toStrictEqual([
      expect.objectContaining({
        subject: { type: "app", appId: created.app.id },
        ...declared,
        status: "requested",
        requestedBy: builder.userId,
      }),
    ]);
    const granted = await grantReviewed(admin.api, asked?.id ?? "");

    // The release stops declaring it: the copy keeps what it was granted,
    // and a new copy asks for nothing.
    await expect(install(release)).resolves.toBeTruthy();
    const later = await builder.api.apps.blueprints.create("hello", {
      name: "Asks nothing",
    });
    expect({
      copy: await admin.api.permissions.list({
        type: "app",
        appId: created.app.id,
      }),
      later: later.permissions,
    }).toStrictEqual({
      copy: [granted],
      later: [],
    });
  });

  it("leave what a copy was granted as its builder makes a version current, a release changes the built-in, or an older version is restored", async () => {
    await reinstall();
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const declaring = releaseWith({ permissions: [brainGrant] });
    await expect(install(declaring)).resolves.toBeTruthy();
    const created = await builder.api.apps.blueprints.create("hello", {
      name: "Granted",
    });
    const [asked] = created.permissions;
    const granted = await grantReviewed(admin.api, asked?.id ?? "");
    const copy = { type: "app", appId: created.app.id } as const;

    // Its first version, then a new release of the built-in, then code
    // of the builder's own, then the first restored and published: the
    // grant is of the access, whichever version runs.
    const kept = await auditedDuring(async () => {
      await makeLive(env, await builder.api.whoami(), created.app.id, 1);
      await expect(
        install(
          releaseWith({
            files: {
              ...hello().files,
              [greetings]: `${hello().files[greetings]}\n// Changed.\n`,
            },
            permissions: [brainGrant],
          })
        )
      ).resolves.toBeTruthy();
      const { version } = await commitApp(builder.api, created.app.id, {
        [greetings]: `${hello().files[greetings]}\n// Mine.\n`,
      });
      await makeLive(env, await builder.api.whoami(), created.app.id, version);
      const subject = { kind: "app", id: created.app.id } as const;
      const { revision } = await builder.api.drafts.get(subject);
      const restored = await builder.api.versions.restore(subject, 1, revision);
      await builder.api.drafts.publish(subject, restored.revision);
    });

    expect({
      audited: kept.filter(
        ({ action, detail }) =>
          action.startsWith("permission.") &&
          detail?.subjectId === created.app.id
      ),
      after: await admin.api.permissions.list(copy),
    }).toStrictEqual({
      audited: [],
      after: [granted],
    });

    await reinstall();
  });

  it("give each App created from them a workflow of its creator's own, bound to it, which starts only once an admin grants and approves it", async () => {
    await reinstall();
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const contract = `fixture/greeter-${unique()}`;
    const shipping = shippingGreeter(contract);
    const installed = await auditedDuring(async () => {
      await expect(install(shipping)).resolves.toBeTruthy();
      // Installed again: the contract is published once.
      await expect(install(shipping)).resolves.toBeTruthy();
    });
    const created = await builder.api.apps.blueprints.create("hello", {
      name: "Greets",
    });
    const theirs = await other.api.apps.blueprints.create("hello", {
      name: "Greets too",
    });
    const [workflow] = await builder.api.workflowResources.list();
    const [otherWorkflow] = await other.api.workflowResources.list();
    if (workflow === undefined || otherWorkflow === undefined) {
      throw new Error("Expected each copy to get a workflow");
    }
    const start = async (app: string, by: string, key: string) =>
      await outcome(
        startAppBinding(env, authorityOf(app, by), "greet", {
          args: { who: "Ada" },
          key,
        })
      );
    const asked = created.permissions.find(
      ({ binding }) => binding === "GREET"
    );

    // Nothing is allowed until an admin says so: not the start, then not
    // the version's model.
    const ungranted = await start(created.app.id, builder.userId, "k1");
    await grantReviewed(admin.api, asked?.id ?? "");
    const unapproved = await start(created.app.id, builder.userId, "k2");
    // The other copy's workflow is its own: the grant isn't its.
    const otherCopy = await start(theirs.app.id, other.userId, "k3");
    await fakeProvider({
      text: '{"line":"Hello, Ada"}',
      inputTokens: 1,
      outputTokens: 1,
    });
    await admin.api.bindingApprovals.approve(
      { type: "workflow", id: workflow.id },
      {
        alias: "ai",
        target: { kind: "model", model: testModel },
        reviewed: { version: 1 },
      }
    );
    const started = await startAppBinding(
      env,
      authorityOf(created.app.id, builder.userId),
      "greet",
      { args: { who: "Ada" }, key: "k4" }
    );
    const { runId } = started;
    if (runId === null) {
      throw new Error("Expected the start to start a run");
    }
    await vi.waitFor(
      async () => {
        const run = await builder.api.workflowResources.run(workflow.id, runId);
        expect(run.endedAt).not.toBeNull();
      },
      { timeout: 30_000, interval: 100 }
    );
    const ran = await builder.api.workflowResources.run(workflow.id, runId);

    expect({
      contract: installed
        .filter(({ target }) => target?.id === contract)
        .map(({ action, actor }) => ({ action, actor })),
      workflow: {
        name: workflow.name.startsWith("hello-greet-"),
        owner: workflow.owner,
        currentVersion: workflow.currentVersion,
      },
      distinct: workflow.id !== otherWorkflow.id,
      asked: created.permissions.map(({ object, actions, status }) => ({
        object,
        actions,
        status,
      })),
      ungranted,
      unapproved,
      otherCopy,
      ran: ran.status,
    }).toStrictEqual({
      contract: [
        { action: "workflow.contract.published", actor: { type: "system" } },
      ],
      workflow: { name: true, owner: builder.userId, currentVersion: 1 },
      distinct: true,
      asked: [
        {
          object: { type: "workflow", workflowId: workflow.id },
          actions: ["start"],
          status: "requested",
        },
      ],
      ungranted: "workflow.start_denied",
      unapproved: "workflow.binding_unapproved",
      otherCopy: "workflow.start_denied",
      ran: "completed",
    });

    await reinstall();
  });

  it("make no workflow, and no App, for a definition that wouldn't publish", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const contract = `fixture/greeter-${unique()}`;
    // The definition binds a contract the catalog doesn't hold.
    const unpublishable = releaseWith({
      workflows: [
        { alias: "greet", binding: "GREET", definition: greeter(contract) },
      ],
    });
    await expect(install(unpublishable)).resolves.toBeTruthy();
    const refused = await outcome(
      builder.api.apps.blueprints.create("hello", { name: "Refused" })
    );
    const listed = await builder.api.apps.list();
    expect({
      refused,
      workflows: await builder.api.workflowResources.list(),
      apps: listed.filter(({ name }) => name === "Refused"),
    }).toStrictEqual({
      refused: "workflow.definition_invalid",
      workflows: [],
      apps: [],
    });

    await reinstall();
  });

  it("delete the workflows they made for a copy refused partway through making them", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const contract = `fixture/greeter-${unique()}`;
    await expect(
      install(
        releaseWith({
          contracts: [{ key: contract, kind: "model" }],
          workflows: [
            { alias: "greet", binding: "GREET", definition: greeter(contract) },
            { alias: "wave", binding: "WAVE", definition: greeter(contract) },
          ],
        })
      )
    ).resolves.toBeTruthy();
    // Room for one workflow: the second is refused once the first is made.
    env.TEST_QUOTA_LIMITS = {
      ...configuredLimits,
      workflowResourcesPerPerson: 1,
    };
    let refused: string;
    try {
      refused = await outcome(
        builder.api.apps.blueprints.create("hello", { name: "Partway" })
      );
    } finally {
      env.TEST_QUOTA_LIMITS = configuredLimits;
    }
    const counted = await env.DB.prepare(
      "SELECT count(*) AS made, count(*) FILTER (WHERE deleted_at IS NULL) AS live FROM workflow_resources WHERE owner_id = ?"
    )
      .bind(builder.userId)
      .first<{ made: number; live: number }>();
    const listed = await builder.api.apps.list();
    expect({
      refused,
      made: counted?.made,
      live: counted?.live,
      apps: listed.filter(({ name }) => name === "Partway"),
    }).toStrictEqual({
      refused: "workflow.resource_limit",
      made: 1,
      live: 0,
      apps: [],
    });

    await reinstall();
  });

  it("delete the workflows they made for a copy whose App is refused", async () => {
    await reinstall();
    const builder = await signedInApi(idp, "builder");
    const contract = `fixture/greeter-${unique()}`;
    await expect(install(shippingGreeter(contract))).resolves.toBeTruthy();
    // The built-in gone just before the batch that creates the App lands:
    // the App is refused after its workflow was made.
    const racing = racingDb(
      async () =>
        await env.DB.prepare("DELETE FROM blueprints WHERE id = 'hello'").run(),
      /^insert into "apps"/iu
    );
    const refused = await outcome(
      createFromBlueprint(
        { ...env, DB: racing },
        await builder.api.whoami(),
        "hello",
        { name: "Raced" }
      )
    );
    const deleted = await env.DB.prepare(
      "SELECT count(*) AS made, count(*) FILTER (WHERE deleted_at IS NULL) AS live FROM workflow_resources WHERE owner_id = ?"
    )
      .bind(builder.userId)
      .first<{ made: number; live: number }>();
    expect({ refused, made: deleted?.made, live: deleted?.live }).toStrictEqual(
      {
        refused: "app.blueprint_not_found",
        made: 1,
        live: 0,
      }
    );

    await reinstall();
  });

  it("are installed again as blueprints, with no App of the previous install left, by the first install after the migrations that make them records", async () => {
    const builder = await signedInApi(idp, "builder");
    const declared = brainGrant;
    const declaring = releaseWith({ permissions: [declared] });
    // As the previous releases left a deployment: the built-in an App owned
    // by Grasp, with a version and its own request, no blueprint row (the
    // new table starts empty), and the singleton holding that release's
    // fingerprint.
    const previous = "builtin-hello";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Hello', '', 'grasp', 0)"
      ).bind(previous),
      env.DB.prepare(
        "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, 1, 'tree', '{}', 'hash', 1, 'grasp', 0)"
      ).bind(previous),
      env.DB.prepare("DELETE FROM blueprints WHERE id = 'hello'"),
    ]);
    await storedGrant(
      { type: "app", id: previous },
      { type: "platform", id: "platform" },
      ["brain"],
      "NOTES",
      "requested"
    );
    const { id: other } = await builder.api.apps.create({
      name: `Other ${unique()}`,
    });
    const kept = await storedGrant(
      { type: "app", id: other },
      { type: "platform", id: "platform" },
      ["brain"],
      "NOTES",
      "requested"
    );
    const migrations = z
      .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
      .parse(testBinding("CORE_MIGRATIONS"))
      .filter(
        ({ name }) =>
          name.includes("blueprint_declared_permissions") ||
          name.includes("drop_app_blueprints")
      );
    // What they do to rows, as a deploy runs them: the table they change is
    // already gone here.
    for (const { queries } of migrations) {
      for (const query of queries) {
        if (deleteStatement.test(query)) {
          // oxlint-disable-next-line no-await-in-loop -- in order, as D1 applies them
          await env.DB.prepare(query).run();
        }
      }
    }
    const installed = await runInDurableObject(
      builtins(env),
      async (_instance, state) => {
        await state.storage.put("installed", "the previous release's");
        return await installBuiltins(env, state.storage, declaring);
      }
    );

    const listed = await builder.api.apps.blueprints.list();
    const { results: apps } = await env.DB.prepare(
      "SELECT id FROM apps WHERE owner_id = 'grasp'"
    ).all<{ id: string }>();
    const { results: left } = await env.DB.prepare(
      "SELECT id FROM permissions WHERE subject_id IN (?, ?)"
    )
      .bind(previous, other)
      .all<{ id: string }>();
    expect({
      installed,
      declared: listed.find(({ id }) => id === "hello")?.permissions,
      apps,
      left: left.map(({ id }) => id),
    }).toStrictEqual({
      installed: true,
      declared: [declared],
      apps: [],
      // The built-in's own request is gone; anyone else's stays.
      left: [kept],
    });

    await reinstall();
  });
});
