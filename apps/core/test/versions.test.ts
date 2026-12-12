import { definitionText } from "@grasp-os/runtime/definition";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../src/apps.ts";
import {
  definitionHashOf,
  readAppVersion,
  readWorkflowDefinition,
  readWorkflowVersion,
} from "../src/versions.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { definitionOf } from "./app-definitions.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-apps.ts";
import { unique } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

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

/**
 * Changes version 1 of workflow `id` as `set` says (an SQL `SET` with its
 * values), past the trigger that keeps it as published, made again as it
 * was.
 */
const tampered = async (
  id: string,
  set: string,
  values: readonly unknown[]
): Promise<void> => {
  const trigger = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'workflow_resource_versions_immutable_update'"
  ).first<{ sql: string }>();
  if (trigger === null) {
    throw new Error("No trigger workflow_resource_versions_immutable_update");
  }
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER workflow_resource_versions_immutable_update"),
    env.DB.prepare(
      `UPDATE workflow_resource_versions SET ${set} WHERE workflow_resource_id = ? AND version = 1`
    ).bind(...values, id),
    env.DB.prepare(trigger.sql),
  ]);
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

describe("reading a version", { timeout: 60_000 }, () => {
  it("of an App refuses a definition whose hash doesn't match as corrupt, and one an earlier Grasp stored as outdated", async () => {
    const owner = await person("builder");
    const made = await createApp(env, owner, { name: `Desk ${unique()}` });
    const app = appIdSchema.parse(made.id);
    const valid = definitionText(definitionOf({ name: "Desk" }));
    // Its hash checks out, but this release reads no such definition.
    const earlier = JSON.stringify({ name: "Desk", tables: 3 });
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
    const [read, definition, manifest, earlier, built] = await Promise.all(
      Array.from({ length: 5 }, published)
    );
    if (
      read === undefined ||
      definition === undefined ||
      manifest === undefined ||
      earlier === undefined ||
      built === undefined
    ) {
      throw new Error("Not published");
    }
    await tampered(definition, "definition_hash = ?", ["0".repeat(64)]);
    await tampered(manifest, "manifest_hash = ?", ["0".repeat(64)]);
    // Its hash checks out, but this release reads no such definition.
    const old = { steps: "all of them" };
    await tampered(earlier, "definition = ?, definition_hash = ?", [
      JSON.stringify(old),
      await definitionHashOf(old),
    ]);
    // Sealed by a generator this release no longer runs.
    const stored = await manifestOf(built);
    const sealed = stored.replace(
      /"generator":"[^"]+"/u,
      '"generator":"grasp-workflow-ts/0"'
    );
    await tampered(built, "manifest = ?, manifest_hash = ?", [
      sealed,
      await sha256Hex(sealed),
    ]);
    const ended = async (id: string) =>
      await endOf(async () => await readWorkflowVersion(env, id, 1));

    expect({
      read: await ended(read),
      definition: await ended(definition),
      manifest: await ended(manifest),
      earlier: await ended(earlier),
      built: await ended(built),
      missing: await endOf(async () => await readWorkflowVersion(env, read, 2)),
      // Its definition alone, whatever release sealed its build.
      definitionOfBuilt: await endOf(
        async () => await readWorkflowDefinition(env, built, 1)
      ),
      definitionOfEarlier: await endOf(
        async () => await readWorkflowDefinition(env, earlier, 1)
      ),
    }).toStrictEqual({
      read: "read",
      definition: "workflow.version_corrupt",
      manifest: "workflow.version_corrupt",
      earlier: "version.outdated",
      built: "version.outdated",
      missing: "workflow.version_not_found",
      definitionOfBuilt: "read",
      definitionOfEarlier: "version.outdated",
    });
  });
});
