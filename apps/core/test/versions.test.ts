import { definitionText } from "@grasp-os/runtime/definition";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { workflowResourceIdSchema, appIdSchema } from "@grasp-os/shared/ids";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { createApp } from "../src/apps.ts";
import {
  readAppVersion,
  readWorkflowDefinition,
  readWorkflowVersion,
  releaseDefinitionOf,
} from "../src/versions.ts";
import { loadRunVersion } from "../src/workflow-builds.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { liveInputsOf, workflowStartForm } from "../src/workflow-start-form.ts";
import {
  versionContract,
  workflowVersion,
  workflowVersions,
} from "../src/workflow-versions.ts";
import { definitionOf } from "./app-definitions.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-apps.ts";
import { unique } from "./sign-in.ts";
import {
  alteredVersion,
  publishDefinition,
  storedBefore,
} from "./workflow-publishing.ts";

// Reading a version (versions.ts), an App's and a workflow's, from its
// threat model: what doesn't match the hash it was stored with is
// corruption, an internal error, never read on; what an earlier Grasp
// stored, its hash checking out, is `version.outdated`, the same refusal
// for both kinds, to publish again. Each test makes its own people, Apps
// and workflows.

/** How a read of a version ended: read, its refusal's code, or an internal error. */
const endOf = async (read: () => Promise<unknown>): Promise<string> => {
  try {
    await read();
    return "read";
  } catch (error) {
    return (
      versionErrors.codeOf(error) ??
      appErrors.codeOf(error) ??
      workflowResourceErrors.codeOf(error) ??
      "internal"
    );
  }
};

/**
 * Stores version `version` of App `app` holding `definition` under
 * `hash`, written straight to the database as a release before stored it.
 */
const storedAppVersion = async (
  app: string,
  version: number,
  author: string,
  definition: string,
  hash: string
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, ?, 'tree', ?, ?, 0, ?, 0)"
  )
    .bind(app, version, definition, hash, author)
    .run();
};

/** Version 1 of workflow `id`'s manifest as stored. */
const manifestOf = async (id: string): Promise<string> => {
  const row = await env.DB.prepare(
    "SELECT manifest FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
  )
    .bind(id)
    .first<{ manifest: string }>();
  return row?.manifest ?? "";
};

const frozenCall = (
  target: object,
  method: string,
  ...args: readonly unknown[]
): string => {
  const fn: unknown = Reflect.get(target, method);
  if (typeof fn !== "function") {
    return "missing";
  }
  try {
    Reflect.apply(fn, target, args);
    return "mutated";
  } catch (error) {
    return error instanceof TypeError ? "frozen" : "other";
  }
};

describe("reading a version", { timeout: 60_000 }, () => {
  it("of an App refuses a definition whose hash doesn't match as corrupt, and one an earlier Grasp stored as outdated", async () => {
    const owner = await person("builder");
    const made = await createApp(env, owner, { name: `Desk ${unique()}` });
    const app = appIdSchema.parse(made.id);
    const valid = definitionText(definitionOf({}));
    // Its hash checks out, but this release reads no such definition: the
    // shape before app/1, named, with its permissions and no `$schema`.
    const earlier = JSON.stringify({
      name: "Desk",
      permissions: [],
      tables: [],
      answers: [],
      functions: [],
    });
    await storedAppVersion(app, 1, owner.userId, valid, await sha256Hex(valid));
    await storedAppVersion(app, 2, owner.userId, valid, "0".repeat(64));
    await storedAppVersion(
      app,
      3,
      owner.userId,
      earlier,
      await sha256Hex(earlier)
    );

    expect({
      read: await endOf(async () => await readAppVersion(env, app, 1)),
      corrupt: await endOf(async () => await readAppVersion(env, app, 2)),
      outdated: await endOf(async () => await readAppVersion(env, app, 3)),
      missing: await endOf(async () => await readAppVersion(env, app, 4)),
    }).toStrictEqual({
      read: "read",
      corrupt: "internal",
      outdated: "version.outdated",
      missing: "app.version_not_found",
    });
  });

  it("of a workflow refuses a definition or manifest whose hash doesn't match as corrupt, and a definition or build an earlier Grasp stored as outdated", async () => {
    const owner = await person("builder");
    const published = async () => {
      const { id } = await createWorkflowResource(
        env,
        owner,
        `flow-${unique()}`
      );
      await publishDefinition(env, owner, id, greetingOf(undefined, "v1"));
      return id;
    };
    const [read, definition, manifest, earlier, built, format] =
      await Promise.all(Array.from({ length: 6 }, published));
    if (
      read === undefined ||
      definition === undefined ||
      manifest === undefined ||
      earlier === undefined ||
      built === undefined ||
      format === undefined
    ) {
      throw new Error("Not published");
    }
    await alteredVersion(definition, "definition_hash = ?", ["0".repeat(64)]);
    await alteredVersion(manifest, "manifest_hash = ?", ["0".repeat(64)]);
    // Its hash checks out, but this release reads no such definition.
    await storedBefore(earlier);
    // A manifest of the format before this one (3), its hash checking out.
    const fourth = await manifestOf(format);
    const third = fourth.replace(/"formatVersion":4/u, '"formatVersion":3');
    await alteredVersion(format, "manifest = ?, manifest_hash = ?", [
      third,
      await sha256Hex(third),
    ]);
    // Sealed by a generator this release no longer runs.
    const stored = await manifestOf(built);
    const sealed = stored.replace(
      /"generator":"[^"]+"/u,
      '"generator":"grasp-workflow-ts/0"'
    );
    await alteredVersion(built, "manifest = ?, manifest_hash = ?", [
      sealed,
      await sha256Hex(sealed),
    ]);
    const ended = async (id: string) =>
      await endOf(async () => await readWorkflowVersion(env, id, 1));

    const current = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await manifestOf(read)));
    expect({
      // This format's manifest: its contract's version by that name, and
      // no profile, the definition's `$schema` saying its format.
      sealed: {
        formatVersion: current.formatVersion,
        contractVersion: typeof current.contractVersion,
        named: ["profile", "definitionVersion"].filter((key) =>
          Object.hasOwn(current, key)
        ),
      },
      read: await ended(read),
      definition: await ended(definition),
      manifest: await ended(manifest),
      earlier: await ended(earlier),
      built: await ended(built),
      format: await ended(format),
      missing: await endOf(async () => await readWorkflowVersion(env, read, 2)),
      // Its definition alone, whatever release sealed its build.
      definitionOfBuilt: await endOf(
        async () => await readWorkflowDefinition(env, built, 1)
      ),
      definitionOfEarlier: await endOf(
        async () => await readWorkflowDefinition(env, earlier, 1)
      ),
    }).toStrictEqual({
      sealed: { formatVersion: 4, contractVersion: "string", named: [] },
      read: "read",
      definition: "workflow.version_corrupt",
      manifest: "workflow.version_corrupt",
      earlier: "version.outdated",
      built: "version.outdated",
      format: "version.outdated",
      missing: "workflow.version_not_found",
      definitionOfBuilt: "read",
      definitionOfEarlier: "version.outdated",
    });
  });

  it("refuses what changed in storage since it was read, however often it was read before", async () => {
    const owner = await person("builder");
    const made = await createApp(env, owner, { name: `Desk ${unique()}` });
    const app = appIdSchema.parse(made.id);
    const valid = definitionText(definitionOf({}));
    const hash = await sha256Hex(valid);
    await storedAppVersion(app, 1, owner.userId, valid, hash);
    const { id: workflow } = await createWorkflowResource(
      env,
      owner,
      `flow-${unique()}`
    );
    await publishDefinition(env, owner, workflow, greetingOf(undefined, "v1"));
    // A release of the version, as a call of the App by ID reads its
    // definition (apps.ts `releaseFunctionsOf`), and a start of the
    // workflow its contract.
    const sealedWith = (definitionHash: string) => ({
      manifest: { resourceId: app, resourceVersion: 1, definitionHash },
    });
    const reads = async () => ({
      release: await endOf(
        async () => await releaseDefinitionOf(env, sealedWith(hash))
      ),
      contract: await endOf(
        async () => await versionContract(env, workflow, 1)
      ),
    });
    const before = [await reads(), await reads()];
    const another = await endOf(
      async () => await releaseDefinitionOf(env, sealedWith("0".repeat(64)))
    );
    // As storage could, past the trigger that keeps a version's definition.
    const trigger = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'app_versions_definition_immutable'"
    ).first<{ sql: string }>();
    if (trigger === null) {
      throw new Error("No trigger app_versions_definition_immutable");
    }
    await env.DB.batch([
      env.DB.prepare("DROP TRIGGER app_versions_definition_immutable"),
      env.DB.prepare(
        "UPDATE app_versions SET definition = ? WHERE app_id = ? AND version = 1"
      ).bind(`${valid} `, app),
      env.DB.prepare(trigger.sql),
    ]);
    await alteredVersion(workflow, "contract = contract || ' '", []);

    expect({ before, another, after: await reads() }).toStrictEqual({
      before: [
        { release: "read", contract: "read" },
        { release: "read", contract: "read" },
      ],
      another: "internal",
      after: { release: "internal", contract: "workflow.version_corrupt" },
    });
  });

  it("lists a workflow's versions reading the live one's definition alone, each that is damaged or outdated refused beside the others", async () => {
    const owner = await person("builder");
    const flow = async (texts: readonly string[]): Promise<string> => {
      const { id } = await createWorkflowResource(
        env,
        owner,
        `flow-${unique()}`
      );
      for (const text of texts) {
        // oxlint-disable-next-line no-await-in-loop -- one version after another
        await publishDefinition(env, owner, id, greetingOf(undefined, text));
      }
      return id;
    };
    const [damaged, unread, earlier] = await Promise.all([
      flow(["v1", "v2"]),
      flow(["v1", "v2"]),
      flow(["v1"]),
    ]);
    await alteredVersion(damaged, "manifest_hash = ?", ["0".repeat(64)]);
    // An older version's definition, which the list doesn't read.
    await alteredVersion(unread, "definition_hash = ?", ["0".repeat(64)]);
    await storedBefore(earlier);
    const listed = async (id: string) => {
      const all = await workflowVersions(env, owner, id);
      return all.map(({ version, refused, build }) => ({
        version,
        refused: refused?.code,
        built: build !== null,
      }));
    };
    const opened = await workflowVersion(env, owner, unread, 1);

    expect({
      damaged: await listed(damaged),
      unread: await listed(unread),
      opened: opened.refused?.code,
      earlier: await listed(earlier),
    }).toStrictEqual({
      damaged: [
        { version: 2, refused: undefined, built: true },
        { version: 1, refused: "workflow.version_corrupt", built: false },
      ],
      unread: [
        { version: 2, refused: undefined, built: true },
        { version: 1, refused: undefined, built: true },
      ],
      opened: "workflow.version_corrupt",
      earlier: [{ version: 1, refused: "version.outdated", built: false }],
    });
  });

  it("has a workflow whose stored input this release can't read published again, and still reads the others'", async () => {
    const owner = await person("builder");
    const published = async () => {
      const { id } = await createWorkflowResource(
        env,
        owner,
        `flow-${unique()}`
      );
      await publishDefinition(env, owner, id, greetingOf(undefined, "v1"));
      return id;
    };
    const [read, unread, garbled, mistyped] = await Promise.all([
      published(),
      published(),
      published(),
      published(),
    ]);
    const contract = JSON.stringify({
      ...(await versionContract(env, unread, 1)),
      args: { descriptorVersion: 0 },
    });
    await alteredVersion(unread, "contract = ?, contract_hash = ?", [
      contract,
      await sha256Hex(contract),
    ]);
    await alteredVersion(garbled, "contract = ?, contract_hash = ?", [
      "not JSON",
      await sha256Hex("not JSON"),
    ]);
    const notDescribed = JSON.stringify({ args: 5 });
    await alteredVersion(mistyped, "contract = ?, contract_hash = ?", [
      notDescribed,
      await sha256Hex(notDescribed),
    ]);
    const { row, build } = await readWorkflowVersion(env, unread, 1);
    // What a run of it under way reads as it goes on.
    const underWay = await loadRunVersion(
      env,
      {
        workflow: workflowResourceIdSchema.parse(unread),
        version: 1,
        manifest: row.manifestHash,
      },
      build.hash
    );
    const inputs = await liveInputsOf(env, [
      { id: unread, currentVersion: 1 },
      { id: mistyped, currentVersion: 1 },
      { id: garbled, currentVersion: 1 },
      { id: read, currentVersion: 1 },
    ]);

    const form = await endOf(
      async () => await workflowStartForm(env, owner, unread)
    );
    const [[listed], [garbledListed]] = await Promise.all([
      workflowVersions(env, owner, unread),
      workflowVersions(env, owner, garbled),
    ]);
    // The draft unchanged: only an outdated version is published again.
    const again = await publishDefinition(
      env,
      owner,
      unread,
      greetingOf(undefined, "v1")
    );

    expect({
      underWay: underWay.build.hash === build.hash,
      inputs: [...inputs.keys()],
      form,
      listed: [listed?.refused?.code, garbledListed?.refused?.code],
      again: again.version,
      formAgain: await endOf(
        async () => await workflowStartForm(env, owner, unread)
      ),
    }).toStrictEqual({
      underWay: true,
      inputs: [read],
      form: "version.outdated",
      listed: ["version.outdated", "version.outdated"],
      again: 2,
      formAgain: "read",
    });
  });

  it("keeps a cached workflow definition's collections frozen across reads", async () => {
    const owner = await person("builder");
    const { id: workflow } = await createWorkflowResource(
      env,
      owner,
      `flow-${unique()}`
    );
    await publishDefinition(env, owner, workflow, greetingOf(undefined, "v1"));

    const { checked: first } = await readWorkflowVersion(env, workflow, 1);
    const exprSize = first.expressions.size;
    const rootsSize = first.roots.size;
    const checks = {
      expressions: frozenCall(first.expressions, "clear"),
      state: frozenCall(first.state, "set", "tampered", null),
      roots: frozenCall(first.roots, "add", "tampered"),
      valuesFrozen: [...first.expressions.values()].every((expression) =>
        Object.isFrozen(expression)
      ),
      readsFrozen: [...first.reads.values()].every(
        (readSet) => frozenCall(readSet, "clear") === "frozen"
      ),
    };

    const { checked: second } = await readWorkflowVersion(env, workflow, 1);
    expect({
      checks,
      same: second === first,
      expressions: second.expressions.size,
      roots: second.roots.size,
      hasTampered: second.roots.has("tampered"),
    }).toStrictEqual({
      checks: {
        expressions: "frozen",
        state: "frozen",
        roots: "frozen",
        valuesFrozen: true,
        readsFrozen: true,
      },
      same: true,
      expressions: exprSize,
      roots: rootsSize,
      hasTampered: false,
    });
  });
});
