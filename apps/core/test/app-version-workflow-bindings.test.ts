import { releaseFormatVersion } from "@grasp-os/shared/app-releases";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { loadRelease } from "../src/app-releases.ts";
import { readStored } from "../src/versions.ts";
import { boundIn, publishApp } from "./app-definitions.ts";
import { rewrite } from "./app-releases-harness.ts";
import { storedVersionRow } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import {
  jobEventsContract,
  jobEventsDeclared,
  jobWaitingOf,
  jsonWorkflowAppsOf,
  requestsApp,
} from "./json-workflow-apps.ts";
import { failure } from "./sealed-apps.ts";
import { outcome, refusalCode, unique } from "./sign-in.ts";
import { publishAs } from "./workflow-publishing.ts";

// A workflow bound from an App's draft (`bindWorkflow`) is recorded with
// the App version the draft becomes, and bound as that version is made
// current, in the same switch, never before (app-workflow-bindings.ts);
// like any binding, its starts run the workflow's live version. These
// tests start from the ways that can fail: an older version restored and
// published by someone with no role in a workflow it binds; the
// version's declaration and the workflow's live version no longer
// agreeing; and an older version restored leaving the App's pages and its
// starts on different workflows.

const idp = mockIdp();
const { signedIn } = jsonWorkflowAppsOf(idp);

type Person = Awaited<ReturnType<typeof signedIn>>;

/**
 * A workflow of `owner`'s, live at a version of the events contract
 * `events` as the App declares it (`jobEventsDeclared`), shared with
 * `builders` as users.
 */
const declaredWorkflow = async (
  owner: Person,
  events: string,
  builders: readonly Person[] = []
): Promise<string> => {
  const api = owner.api.workflowResources;
  const flow = await api.create(`bound-${unique()}`);
  await publishAs(owner, flow.id, jobWaitingOf(events));
  for (const builder of builders) {
    // oxlint-disable-next-line no-await-in-loop -- one share at a time
    await api.members.add(flow.id, {
      type: "person",
      id: builder.userId,
      role: "user",
    });
  }
  return flow.id;
};

/**
 * Binds workflow `workflow` under `review` in App `app`'s draft, as `by`,
 * and publishes it: the version it went live as.
 */
const rebound = async (
  by: Person,
  app: string,
  workflow: string
): Promise<number> => {
  const read = await by.api.drafts.get({ kind: "app", id: app });
  await by.api.apps.define(app, read.revision, {
    op: "bindWorkflow",
    alias: "review",
    workflow,
  });
  const { version } = await by.api.drafts.publish(
    { kind: "app", id: app },
    read.revision + 1
  );
  return version;
};

/** What App `app` binds, by alias, as its builder `person` reads it. */
const boundOf = async (person: Person, app: string) => {
  const listed = await person.api.workflowResources.appBindings(app);
  return Object.fromEntries(
    listed.map(({ alias, workflowId }) => [alias, workflowId])
  );
};

/** Which workflow version `version` of App `app`'s release seals, by alias. */
const sealedOf = async (app: string, version: number) => {
  const sealed = await loadRelease(env, appIdSchema.parse(app), version);
  return Object.fromEntries(
    sealed.workflows.map(({ alias, workflowId }) => [alias, workflowId])
  );
};

/**
 * Rewrites the stored definition of `version` of App `app` as a version
 * stored before bindings named only their workflow held it, each binding
 * pinning the workflow's version: its new hash.
 */
const pinnedEarlier = async (app: AppId, version: number): Promise<string> => {
  const { definition } = await storedVersionRow(app, version);
  const stored = z
    .looseObject({
      bindings: z.looseObject({
        workflows: z.record(
          z.string(),
          z.looseObject({ workflow: z.string() })
        ),
      }),
    })
    .parse(JSON.parse(definition));
  const text = JSON.stringify({
    ...stored,
    workflowBindings: Object.entries(stored.bindings.workflows).map(
      ([alias, binding]) => ({
        alias,
        workflowId: binding.workflow,
        version: 1,
      })
    ),
  });
  const hash = await sha256Hex(text);
  // Written once and never changed (migration 0228's trigger): as storage
  // could, the trigger set aside for the rewrite.
  const trigger = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'app_versions_definition_immutable'"
  ).first<{ sql: string }>();
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER app_versions_definition_immutable"),
    env.DB.prepare(
      "UPDATE app_versions SET definition = ?, definition_hash = ? WHERE app_id = ? AND version = ?"
    ).bind(text, hash, app, version),
    env.DB.prepare(trigger?.sql ?? ""),
  ]);
  return hash;
};

/**
 * Version `version` of App `app` restored from History as its draft, and
 * published, by `person`: going back to it, as a builder does.
 */
const restoredAndPublished = async (
  person: Person,
  app: string,
  version: number
) => {
  const subject = { kind: "app", id: app } as const;
  const { revision } = await person.api.drafts.get(subject);
  const restored = await person.api.versions.restore(
    subject,
    version,
    revision
  );
  return await person.api.drafts.publish(subject, restored.revision);
};

describe(
  "a workflow binding recorded with an App version",
  { timeout: 180_000 },
  () => {
    it("binds as its version goes live, its release sealing the same workflow for its pages, audited with the App version, and an older version restored and published binds what it sealed again", async () => {
      const [admin, builder] = await Promise.all([
        signedIn("admin"),
        signedIn("builder"),
      ]);
      const events = await jobEventsContract(admin);
      const first = await declaredWorkflow(builder, events);
      const then = await declaredWorkflow(builder, events);
      const { id: app } = await builder.api.apps.create({ name: "Requests" });
      const { version: current } = await publishApp(
        builder.api,
        app,
        boundIn(requestsApp("review", jobEventsDeclared), { review: first })
      );
      const before = await boundOf(builder, app);

      const proposed = await rebound(builder, app, then);
      const after = await boundOf(builder, app);
      const recorded = await allEvents();
      const audited = recorded
        .filter(
          ({ action, target, detail }) =>
            action === "workflow.app_binding.bound" &&
            target?.id === app &&
            detail.appVersion === proposed
        )
        .map(({ detail }) => ({
          workflowId: detail.workflowId,
          replacedWorkflowId: detail.replacedWorkflowId,
        }));
      await restoredAndPublished(builder, app, current);

      expect({
        before,
        after,
        sealed: await sealedOf(app, proposed),
        audited,
        restored: await boundOf(builder, app),
      }).toStrictEqual({
        before: { review: first },
        after: { review: then },
        sealed: { review: then },
        audited: [{ workflowId: then, replacedWorkflowId: first }],
        restored: { review: first },
      });
    });

    it("refuses a version from before bindings named only their workflow as one to publish again, and publishes the App again from a draft that starts its definition anew", async () => {
      const [admin, builder] = await Promise.all([
        signedIn("admin"),
        signedIn("builder"),
      ]);
      const events = await jobEventsContract(admin);
      const first = await declaredWorkflow(builder, events);
      const { id } = await builder.api.apps.create({ name: "Requests" });
      const app = appIdSchema.parse(id);
      const source = boundIn(requestsApp("review", jobEventsDeclared), {
        review: first,
      });
      await publishApp(builder.api, app, source);
      // As version 1 was stored and sealed before: its definition pinning
      // the workflow's version, its release of the format before.
      const pinned = await pinnedEarlier(app, 1);
      await rewrite(app, await loadRelease(env, app, 1), {
        contracts: (contracts) => {
          contracts.formatVersion = 6;
          contracts.workflows = {
            review: {
              alias: "review",
              pinned: { workflowId: first, version: 1 },
            },
          };
        },
        manifest: (manifest) => {
          manifest.formatVersion = releaseFormatVersion - 1;
          manifest.definitionHash = pinned;
        },
      });
      const refused = {
        release: await failure(async () => await loadRelease(env, app, 1)),
        definition: await failure(
          async () => await readStored(await storedVersionRow(app, 1))
        ),
      };

      // Its draft reads, and starts its definition anew: the builder
      // writes the App again and publishes it.
      const draft = await builder.api.drafts.get({ kind: "app", id: app });
      const { version } = await publishApp(builder.api, app, source);

      expect({
        refused,
        draftBase: draft.base,
        version,
        sealed: await sealedOf(app, version),
        bound: await boundOf(builder, app),
      }).toStrictEqual({
        refused: {
          release: "version.outdated",
          definition: "version.outdated",
        },
        draftBase: 1,
        version: 2,
        sealed: { review: first },
        bound: { review: first },
      });
    });

    it("refuses an older version restored and published by someone with no role in a workflow it binds, naming nothing of the workflow even where the version declares more of it than it has live, and leaves the version live and its binding", async () => {
      const [admin, owner, author] = await Promise.all([
        signedIn("admin"),
        signedIn("builder"),
        signedIn("builder"),
      ]);
      const events = await jobEventsContract(admin);
      const first = await declaredWorkflow(owner, events);
      const then = await declaredWorkflow(owner, events, [author]);
      const { id: app } = await owner.api.apps.create({ name: "Requests" });
      await owner.api.apps.members.add(app, {
        type: "person",
        id: author.userId,
        role: "builder",
      });
      const { version: older } = await publishApp(
        owner.api,
        app,
        boundIn(requestsApp("review", jobEventsDeclared), { review: first })
      );
      const live = await rebound(author, app, then);
      // Bound by no App now, the first workflow goes live waiting for
      // another event in place of the one version 1 declares.
      await publishAs(owner, first, jobWaitingOf(events, { task: "awaitJob" }));
      const { name } = await owner.api.workflowResources.get(first);

      const refusal: unknown = await restoredAndPublished(
        author,
        app,
        older
      ).catch((error: unknown) => error);
      const { currentVersion } = await owner.api.apps.get(app);

      expect({
        refused: refusalCode(refusal),
        named: `${String(refusal)} ${JSON.stringify(refusal)}`.includes(name),
        currentVersion,
        bound: await boundOf(owner, app),
      }).toStrictEqual({
        refused: "workflow.app_version_binding_unavailable",
        named: false,
        currentVersion: live,
        bound: { review: then },
      });
    });

    it("refuses a builder with no role in a kept workflow who changes its declared contract in the draft, naming nothing of the workflow", async () => {
      const [admin, owner, author] = await Promise.all([
        signedIn("admin"),
        signedIn("builder"),
        signedIn("builder"),
      ]);
      const events = await jobEventsContract(admin);
      const first = await declaredWorkflow(owner, events);
      const { id: app } = await owner.api.apps.create({ name: "Requests" });
      await owner.api.apps.members.add(app, {
        type: "person",
        id: author.userId,
        role: "builder",
      });
      const { version: live } = await publishApp(
        owner.api,
        app,
        boundIn(requestsApp("review", jobEventsDeclared), { review: first })
      );
      const { name } = await owner.api.workflowResources.get(first);

      const refusal: unknown = await publishApp(
        author.api,
        app,
        boundIn(
          requestsApp("review", {
            ...jobEventsDeclared,
            listens: { ...jobEventsDeclared.listens, probed: ["jobEvents"] },
          }),
          { review: first }
        )
      ).catch((error: unknown) => error);
      const { currentVersion } = await owner.api.apps.get(app);

      expect({
        refused: refusalCode(refusal),
        named: `${String(refusal)} ${JSON.stringify(refusal)}`.includes(name),
        currentVersion,
      }).toStrictEqual({
        refused: "workflow.app_version_binding_unavailable",
        named: false,
        currentVersion: live,
      });
    });

    it("refuses an older version restored and published that declares what the workflow it binds no longer has live", async () => {
      const [admin, builder] = await Promise.all([
        signedIn("admin"),
        signedIn("builder"),
      ]);
      const events = await jobEventsContract(admin);
      const first = await declaredWorkflow(builder, events);
      const then = await declaredWorkflow(builder, events);
      const { id: app } = await builder.api.apps.create({ name: "Requests" });
      const { version: older } = await publishApp(
        builder.api,
        app,
        boundIn(requestsApp("review", jobEventsDeclared), { review: first })
      );
      const live = await rebound(builder, app, then);
      // Bound by no App now, the first workflow goes live waiting for
      // another event in place of the one version 1 declares.
      await publishAs(
        builder,
        first,
        jobWaitingOf(events, { task: "awaitJob" })
      );

      const refused = await outcome(restoredAndPublished(builder, app, older));
      const { currentVersion } = await builder.api.apps.get(app);

      expect({
        refused,
        currentVersion,
        bound: await boundOf(builder, app),
      }).toStrictEqual({
        refused: "workflow.app_binding_contract_changed",
        currentVersion: live,
        bound: { review: then },
      });
    });
  }
);
