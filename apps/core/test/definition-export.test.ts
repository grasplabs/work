import { generatedWorkflowEntry } from "@grasp-os/compiler";
import { definitionText, readDefinition } from "@grasp-os/runtime/definition";
import { ownFiles, readAppManifest } from "@grasp-os/runtime/host";
import { packageSchemaUrl } from "@grasp-os/shared/definition-formats";
import { definitionPackageSchema } from "@grasp-os/shared/definition-packages";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalText } from "@grasp-os/shared/json";
import { workflowNamespace } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { exportAppDefinition } from "../src/apps/definition-export.ts";
import type { Acting } from "../src/auth/identity.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { boundIn, testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { published as publishedApp } from "./apps.ts";
import { makeLive } from "./live-version.ts";
import { appWith, person, seal } from "./sealed-apps.ts";
import { auditedDuring, outcome, refusal, unique } from "./sign-in.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Exporting an App's definition (apps/definition-export.ts): its current
// sealed release and the exact workflow versions it binds, as portable
// source. What a package may carry is its schema's allow-list, so these
// assert its shape key by key, not only that known secrets are absent.

const workflowShape = `v.object({ who: v.string() })`;

/** An App that declares three workflows and a model, with a store. */
const files = (): TestApp =>
  testApp(
    {
      tables: {
        requests: {
          fields: { who: "v.string()" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
      bindings: [
        "binding.model({ maxOutputTokens: 100 })",
        `binding.workflow("followUp", {
  args: ${workflowShape},
  returns: v.object({ status: v.string() }),
})`,
        `binding.workflow("remind", {
  args: ${workflowShape},
  returns: v.object({ status: v.string() }),
})`,
        `binding.workflow("later", {
  args: ${workflowShape},
  returns: v.object({ status: v.string() }),
})`,
      ],
    },
    {
      "server/requests.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const followUp = bindings.followUp;
export const remind = bindings.remind;
export const later = bindings.later;
export const writer = bindings.ai;

export const kickOff = action({
  args: { who: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const started = await ctx.workflows.followUp.start({ who: args.who });
    return started.startId;
  },
});
`,
    }
  );

const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/** A greeting workflow's definition, with `params` as its parameters. */
const definitionOf = (params: Record<string, unknown>): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status: "done" },
    params,
    steps: [idleStep],
  });

/** A workflow `by` created and published `params` to, as version 1. */
const published = async (by: Acting, params: Record<string, unknown>) => {
  const workflow = await createWorkflowResource(env, by, `greet-${unique()}`);
  await publishDefinition(env, by, workflow.id, definitionOf(params));
  return workflow;
};

/** A refusal's code and details, as these tests read them. */
const refusedSchema = z.object({ code: z.string(), details: z.unknown() });

/** The sorted keys of `value`. */
const keys = (value: object): string[] => Object.keys(value).toSorted();

/** Where `changed` breaks a package's schema: none for a package. */
const issues = (changed: unknown): string[] => {
  const parsed = definitionPackageSchema.safeParse(changed);
  return parsed.success
    ? []
    : parsed.error.issues.map(({ path }) => path.join("/"));
};

describe("exporting an App's definition", { timeout: 120_000 }, () => {
  it("packages the sealed release and each version it binds once, as generated code with only what its allow-list names", async () => {
    const owner = await person("builder");
    const workflow = await published(owner, {
      apiKey: { label: "API key", type: { kind: "string" } },
      pageSize: {
        label: "Page size",
        type: { kind: "number", default: 25 },
        sensitive: false,
      },
    });
    const fixture = await appWith(
      boundIn(files(), { followUp: workflow.id, remind: workflow.id }),
      "Requests",
      owner
    );
    const { app, store } = fixture;
    const release = await seal(fixture);
    await makeLive(env, owner, app, 1);

    let exported: Awaited<ReturnType<typeof exportAppDefinition>> | undefined;
    const audited = await auditedDuring(async () => {
      exported = await exportAppDefinition(env, owner, app);
    });
    if (exported === undefined) {
      throw new Error("Nothing was exported");
    }
    const key = `${workflowNamespace}/${workflow.name}/1.0.0`;
    const entry = exported.workflows[key];
    if (entry === undefined) {
      throw new Error("The bound version wasn't packaged");
    }

    // The allow-list, level by level.
    expect({
      root: keys(exported),
      app: keys(exported.app),
      provenance: keys(exported.app.provenance),
      generated: keys(exported.app.provenance.generated),
      store: exported.app.store === null ? null : keys(exported.app.store),
      workflow: keys(entry),
      workflowProvenance: keys(entry.provenance),
      workflowFiles: keys(entry.files),
    }).toStrictEqual({
      root: ["$schema", "app", "unresolved", "workflows"],
      app: [
        "bindings",
        "definition",
        "files",
        "manifest",
        "provenance",
        "store",
        "version",
        "workflows",
      ],
      provenance: [
        "compilerVersion",
        "contractHash",
        "definitionHash",
        "generated",
        "manifestHash",
        "schemaHash",
        "sdkVersion",
        "sourceTreeHash",
        "uiVersion",
      ],
      generated: [
        ".grasp/contracts.json",
        ".grasp/dataModel.ts",
        ".grasp/functions.ts",
        "server/_generated/api.ts",
        "server/_generated/dataModel.ts",
        "server/_generated/internal.ts",
        "server/_generated/server.ts",
      ],
      store: ["alias", "functionManifestHash", "schemaVersion"],
      workflow: ["bindings", "files", "provenance"],
      workflowProvenance: ["buildHash", "definitionHash", "manifestHash"],
      // The code alone: the definition stays with the version.
      workflowFiles: [generatedWorkflowEntry],
    });
    // The source, and the registration the seal read from it, which the
    // SDK reads back as it was sealed.
    // The definition, apart from the files, which hashes as sealed.
    expect({
      schema: exported.$schema,
      parsed: definitionPackageSchema.safeParse(exported).success,
      files: keys(exported.app.files),
      manifest: canonicalText(readAppManifest(exported.app.manifest)),
      definitionHash: await sha256Hex(
        definitionText(readDefinition(exported.app.definition))
      ),
      provenance: exported.app.provenance.definitionHash,
    }).toStrictEqual({
      schema: packageSchemaUrl,
      parsed: true,
      files: keys(ownFiles(files().files)),
      manifest: canonicalText(release.app),
      definitionHash: release.manifest.definitionHash,
      provenance: release.manifest.definitionHash,
    });

    // Both aliases name the one version, packaged once; the unbound alias
    // is listed, so activation blocks on it.
    expect({
      version: exported.app.version,
      manifestHash: exported.app.provenance.manifestHash,
      bindings: exported.app.bindings,
      workflows: exported.app.workflows,
      packaged: keys(exported.workflows),
      unresolved: exported.unresolved,
      workflowBindings: entry.bindings,
    }).toStrictEqual({
      version: 1,
      manifestHash: release.manifestHash,
      bindings: { ai: "model" },
      workflows: { followUp: key, later: null, remind: key },
      packaged: [key],
      unresolved: [{ alias: "later", reason: "unbound" }],
      workflowBindings: {},
    });

    // The definition names the workflows its bindings bind by ID, kept so
    // it hashes as sealed: an ID grants nothing. Nothing else names a row.
    const text = JSON.stringify({
      ...exported,
      app: { ...exported.app, definition: null },
    });
    const asPublished = await env.DB.prepare(
      "SELECT definition_hash, manifest_hash FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
    )
      .bind(workflow.id)
      .first<{ definition_hash: string; manifest_hash: string }>();
    expect({
      hashes: {
        manifest: entry.provenance.manifestHash,
        definition: entry.provenance.definitionHash,
      },
      // No row of this deployment anywhere in the package.
      ids: [store, workflow.id, owner.userId, app].filter((id) =>
        text.includes(id)
      ),
    }).toStrictEqual({
      hashes: {
        manifest: asPublished?.manifest_hash,
        definition: asPublished?.definition_hash,
      },
      ids: [],
    });

    expect(
      audited
        .filter(({ target }) => target?.id === app)
        .map(({ action, actor, detail }) => ({ action, actor, detail }))
    ).toStrictEqual([
      {
        action: "app.definition.exported",
        actor: { type: "person", userId: owner.userId },
        detail: { version: 1, workflows: 1, unresolved: 1 },
      },
    ]);
  });

  it("is a package whose App's workflows, its workflows and its unresolved say one thing, as its schema refuses otherwise", async () => {
    const owner = await person("builder");
    const workflow = await published(owner, {});
    const fixture = await appWith(
      boundIn(files(), { followUp: workflow.id, remind: workflow.id }),
      "Requests",
      owner
    );
    await seal(fixture);
    await makeLive(env, owner, fixture.app, 1);
    const exported = await exportAppDefinition(env, owner, fixture.app);
    const key = `${workflowNamespace}/${workflow.name}/1.0.0`;
    expect({
      exported: issues(exported),
      // A key the package holds no version of.
      missing: issues({ ...exported, workflows: {} }),
      // A version no alias names.
      extra: issues({
        ...exported,
        app: {
          ...exported.app,
          workflows: {
            ...exported.app.workflows,
            followUp: null,
            remind: null,
          },
        },
        unresolved: [
          ...exported.unresolved,
          { alias: "followUp", reason: "unbound" },
          { alias: "remind", reason: "unbound" },
        ],
      }),
      // An alias that names none, and isn't listed as unresolved.
      unlisted: issues({ ...exported, unresolved: [] }),
      // The same unresolved alias listed twice.
      duplicateUnresolved: issues({
        ...exported,
        unresolved: [
          ...exported.unresolved,
          { alias: "later", reason: "missing" },
        ],
      }),
      // A key that isn't a workflow version's.
      key: issues({
        ...exported,
        workflows: { "not a key": exported.workflows[key] },
      }).includes("workflows/not a key"),
    }).toStrictEqual({
      exported: [],
      missing: ["app/workflows/followUp", "app/workflows/remind"],
      extra: [`workflows/${key}`],
      unlisted: ["app/workflows/later"],
      duplicateUnresolved: ["unresolved/1/alias"],
      key: true,
    });
  });

  it("lists a workflow its exporter doesn't build, without its code", async () => {
    const owner = await person("builder");
    const bob = await person("builder");
    const theirs = await published(bob, {});
    await shareWorkflowResource(env, bob, theirs.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const fixture = await appWith(
      boundIn(files(), { followUp: theirs.id }),
      "Requests",
      owner
    );
    const { app } = fixture;
    await seal(fixture);
    await makeLive(env, owner, app, 1);

    const exported = await exportAppDefinition(env, owner, app);
    expect({
      workflows: exported.app.workflows,
      packaged: exported.workflows,
      unresolved: exported.unresolved.toSorted((a, b) =>
        a.alias < b.alias ? -1 : 1
      ),
    }).toStrictEqual({
      workflows: { followUp: null, later: null, remind: null },
      packaged: {},
      unresolved: [
        { alias: "followUp", reason: "forbidden" },
        { alias: "later", reason: "unbound" },
        { alias: "remind", reason: "unbound" },
      ],
    });
    expect(JSON.stringify(exported)).not.toContain(theirs.name);
  });

  it("refuses a package past its byte budget, or one whose files hold a known secret format, naming the file and never the match", async () => {
    const budgeted = await appWith(files(), "Requests");
    await seal(budgeted);
    await makeLive(env, budgeted.owner, budgeted.app, 1);
    // Built here, so no file of the repository holds one.
    const token = ["ghp", "_", "Q".repeat(36)].join("");
    const leaky = await appWith(
      withFiles(files(), {
        "server/requests.ts": `// Deploy with ${token}\n${files().files["server/requests.ts"] ?? ""}`,
      }),
      "Requests"
    );
    await seal(leaky);
    await makeLive(env, leaky.owner, leaky.app, 1);

    const refused = await refusal(
      exportAppDefinition(env, leaky.owner, leaky.app)
    );
    expect({
      tooLarge: await outcome(
        exportAppDefinition(
          { ...env, DEFINITION_EXPORT_MAX_BYTES: "1000" },
          budgeted.owner,
          budgeted.app
        )
      ),
      withinBudget: await outcome(
        exportAppDefinition(env, budgeted.owner, budgeted.app)
      ),
      secret: refusedSchema.parse(refused),
      echoed: JSON.stringify(refused).includes(token),
    }).toStrictEqual({
      tooLarge: "version.export_too_large",
      withinBudget: "ok",
      secret: {
        code: "version.export_secret_found",
        details: { path: "app/server/requests.ts" },
      },
      echoed: false,
    });
  });

  it("is for the App's builders and its admins, never its users, and records no refusal", async () => {
    const fixture = await appWith(files(), "Requests");
    const { owner, app } = fixture;
    await seal(fixture);
    await makeLive(env, owner, app, 1);
    await publishedApp(app);
    const user = await person("user");
    await env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    )
      .bind(app, user.userId, owner.userId, Date.now())
      .run();
    const admin = await person("admin");

    const audited = await auditedDuring(async () => {
      expect({
        user: await outcome(exportAppDefinition(env, user, app)),
        stranger: await outcome(
          exportAppDefinition(env, await person("builder"), app)
        ),
      }).toStrictEqual({
        user: "role.forbidden",
        stranger: "app.not_found",
      });
      await exportAppDefinition(env, admin, app);
    });
    expect(
      audited
        .filter(({ target }) => target?.id === app)
        .map(({ actor }) => actor)
    ).toStrictEqual([{ type: "person", userId: admin.userId }]);
  });
});
