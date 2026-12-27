import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { findApp } from "../src/apps/apps.ts";
import { resetAppData } from "../src/apps/versions/schema.ts";
import { forget } from "../src/brain/forget.ts";
import { answerGap, closeGap, redactGapAnswer } from "../src/brain/gaps.ts";
import { addBrainRecords } from "../src/brain/records.ts";
import { saveTeamGroups, teamGroupsOf } from "../src/brain/team-groups.ts";
import {
  setStephenPlace,
  setStephenReach,
} from "../src/channels/stephen-reach.ts";
import { setConnectionAudience } from "../src/connections/audiences.ts";
import { eraseBrainReads } from "../src/connections/captures/shared-reads.ts";
import {
  createClientConnector,
  deleteClientConnector,
  writeConnectorDraft,
} from "../src/connections/client-connectors.ts";
import { ConnectionsRpc } from "../src/connections/connections.ts";
import { pointSharedMailbox } from "../src/connections/shared-mailboxes.ts";
import { setToolClass } from "../src/connections/tool-classes.ts";
import {
  brainGapStates,
  brainRecords,
  brainTeamGroups,
  brainTeamGroupSaves,
  clientConnectors,
  connectionAudiences,
  connectionBrainErasures,
  eventSourceDeliveries,
  eventSources,
  hiddenConnectors,
  sharedMailboxPointers,
  stephenPlaces,
  stephenReach,
  toolClassSettings,
  workflowResources,
} from "../src/db/core/schema.ts";
import {
  deleteWorkflowResource,
  releaseWorkflowName,
} from "../src/workflows/deletion.ts";
import {
  createEventSource,
  deleteEventSource,
  revokeSourceSecret,
  rotateSourceSecret,
} from "../src/workflows/event-sources.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { sendTestEvent } from "../src/workflows/source-events.ts";
import { testApp } from "./app-definitions.ts";
import { appConnection } from "./mail-connection.ts";
import { appWith, failure, person } from "./sealed-apps.ts";
import { auditedDuring, unique } from "./sign-in.ts";

// Every change only the organization's admins make, asked by one demoted
// after their session was read: each write holds the role itself, so none
// lands or is recorded, whatever the session still says, and it is refused
// as any call of theirs would be. A company connector, its builders' to
// change, holds theirs the same way. What connect or an App's store writes
// reads the role again right before. Asking about a gap, which takes the
// onboarding's staff list, is in brain-gaps.test.ts.

/** Nothing of the onboarding, for records that name none of it. */
const noOnboarding = async () =>
  await Promise.resolve({
    sources: new Set<string>(),
    teams: new Set<string>(),
  });

/** One of each thing the changes below change, made by admin `by`. */
const things = async (by: Identity) => {
  const tag = unique();
  const gap = (name: string) => ({
    type: "gap" as const,
    id: `gap-${name}-${tag}`,
    question: "How many invoices come in a month?",
    owner: "Head of finance",
    sourceId: `src-${tag}`,
    about: [],
  });
  await addBrainRecords(
    env,
    by,
    [
      {
        type: "source",
        id: `src-${tag}`,
        kind: "interview",
        title: "Finance interview",
        date: "2026-10-20",
      },
      gap("open"),
      gap("answered"),
    ],
    noOnboarding
  );
  await answerGap(env, by, `gap-answered-${tag}`, "About ninety.");
  const [{ source }, { id: connection }, connector, workflow] =
    await Promise.all([
      createEventSource(env, by, { name: `Orders ${tag}` }),
      appConnection([], [], { name: "HubSpot" }),
      createClientConnector(env, by, `Stock ${tag}`),
      createWorkflowResource(env, by, `w-${tag}`),
    ]);
  await setConnectionAudience(
    env,
    by,
    connection,
    { kind: "everyone" },
    { kind: "nobody" },
    { kind: "everyone" }
  );
  await deleteWorkflowResource(env, by, workflow.id);
  return { tag, source: source.id, connection, connector, workflow };
};

/** Every row the changes below write. */
const stored = async (): Promise<unknown> => {
  const db = drizzle(env.DB);
  return await Promise.all(
    [
      brainGapStates,
      brainRecords,
      brainTeamGroups,
      brainTeamGroupSaves,
      clientConnectors,
      connectionAudiences,
      connectionBrainErasures,
      eventSourceDeliveries,
      eventSources,
      hiddenConnectors,
      sharedMailboxPointers,
      stephenPlaces,
      stephenReach,
      toolClassSettings,
      workflowResources,
    ].map(async (table) => await db.select().from(table))
  );
};

describe("an admin's change by one demoted since their session was read", () => {
  it("lands nowhere, leaves no trace, and is refused", async () => {
    // A second one stays: the organization keeps an admin.
    const [by] = await Promise.all([person("admin"), person("admin")]);
    const on = await things(by);
    const { revision } = await teamGroupsOf(env);
    const connections = new ConnectionsRpc(
      env,
      async () => await Promise.resolve(by)
    );
    const everyone = { who: "everyone" };
    const changes: Record<string, () => Promise<unknown>> = {
      connectionAudience: async () => {
        await setConnectionAudience(
          env,
          by,
          on.connection,
          { kind: "nobody" },
          { kind: "everyone" }
        );
      },
      eraseBrainReads: async () => {
        await eraseBrainReads(env, by, on.connection);
      },
      sharedMailbox: async () => {
        await pointSharedMailbox(env, by, `${on.tag}@acme.test`, everyone);
      },
      toolClass: async () => {
        await setToolClass(env, by, "reach-others", everyone);
      },
      stephenReach: async () => {
        await setStephenReach(env, by, false, undefined);
      },
      stephenPlace: async () => {
        await setStephenPlace(env, by, "slack", undefined, false);
      },
      offerConnector: async () => {
        await connections.setOffered("native", "microsoft", false);
      },
      forget: async () => await forget(env, by, { source: `src-${on.tag}` }),
      closeGap: async () => await closeGap(env, by, `gap-open-${on.tag}`),
      redactGapAnswer: async () =>
        await redactGapAnswer(env, by, `gap-answered-${on.tag}`),
      addRecords: async () =>
        await addBrainRecords(
          env,
          by,
          [{ type: "candidate", id: `cand-${on.tag}`, name: "Invoices" }],
          noOnboarding
        ),
      saveSpaces: async () =>
        await saveTeamGroups(
          env,
          by,
          revision,
          [{ name: "Finance", teamIds: [] }],
          async () => await Promise.resolve([])
        ),
      createEventSource: async () =>
        await createEventSource(env, by, { name: `More ${on.tag}` }),
      rotateSecret: async () => await rotateSourceSecret(env, by, on.source),
      revokeSecret: async () => await revokeSourceSecret(env, by, on.source),
      sendTestEvent: async () =>
        await sendTestEvent(env, by, on.source, {
          type: "order.created",
          data: {},
        }),
      deleteEventSource: async () => {
        await deleteEventSource(env, by, on.source);
      },
      writeConnector: async () =>
        await writeConnectorDraft(env, by, on.connector.id, 0, {
          "index.ts": "export {};",
        }),
      deleteConnector: async () => {
        await deleteClientConnector(env, by, on.connector.id);
      },
    };
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(by.userId)
      .run();
    const before = await stored();
    const refused: Record<string, string> = {};
    const audited = await auditedDuring(async () => {
      for (const [name, change] of Object.entries(changes)) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        refused[name] = await failure(change);
      }
    });
    expect({
      refused,
      audited,
      changed: JSON.stringify(await stored()) !== JSON.stringify(before),
    }).toStrictEqual({
      refused: Object.fromEntries(
        Object.keys(changes).map((name) => [name, "role.forbidden"])
      ),
      audited: [],
      changed: false,
    });
    // Two are refused as well, and record that they were.
    const recorded = await auditedDuring(async () => {
      await expect(
        failure(
          async () =>
            await connections.addConnector({
              name: `Late ${on.tag}`,
              url: "https://mcp.late.test/mcp",
              auth: { kind: "oauth" },
            })
        )
      ).resolves.toBe("role.forbidden");
      await expect(
        failure(async () => {
          await releaseWorkflowName(env, by, on.workflow.name);
        })
      ).resolves.toBe("role.forbidden");
    });
    expect(recorded).toMatchObject([
      {
        action: "connector.added",
        detail: { outcome: "refused", reason: "role.forbidden" },
      },
      {
        action: "workflow.name_release_refused",
        detail: { reason: "role.forbidden" },
      },
    ]);
    await expect(stored()).resolves.toStrictEqual(before);
  });

  it("takes no answer to a gap from someone who left meanwhile", async () => {
    const [by, left] = await Promise.all([person("admin"), person("user")]);
    const { tag } = await things(by);
    const gap = `gap-open-${tag}`;
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(left.userId)
      .run();
    let refused: unknown;
    const audited = await auditedDuring(async () => {
      refused = await failure(
        async () => await answerGap(env, left, gap, "About ninety.")
      );
    });
    // Still open: a member's answer closes it.
    const closed = await failure(
      async () => await answerGap(env, by, gap, "About ninety.")
    );
    expect({ refused, audited, closed }).toStrictEqual({
      refused: "role.forbidden",
      audited: [],
      closed: "ok",
    });
  });

  it("erases no App's data", async () => {
    const [by] = await Promise.all([person("admin"), person("admin")]);
    const { app } = await appWith(testApp({ tables: {} }));
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(by.userId)
      .run();
    const { name } = await findApp(env, app);
    let refused: unknown;
    const audited = await auditedDuring(async () => {
      refused = await failure(async () => {
        await resetAppData(env, by, app, name);
      });
    });
    expect({ refused, audited }).toStrictEqual({
      refused: "role.forbidden",
      audited: [],
    });
  });
});
