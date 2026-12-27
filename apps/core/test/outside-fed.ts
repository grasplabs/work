import { v } from "@grasp-os/runtime/app";
import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";

import { approveBinding } from "../src/bindings/approvals.ts";
import {
  emailReplyContract,
  emailReplyType,
  releaseContracts,
} from "../src/builtins/release-contracts.ts";
import {
  ensureReleaseContract,
  publishCatalogContract,
} from "../src/workflows/catalog.ts";
import { createEventSource } from "../src/workflows/event-sources.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { createTriggerResource } from "../src/workflows/trigger-resources.ts";
import {
  definitionOf as messageDefinition,
  mapping as messageMapping,
} from "./email-triggers.ts";
import { unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { definitionOf, granted } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Workflows that what anyone outside the company writes reaches, each
// made as an admin makes it: through a trigger an email address or a
// webhook starts it by, or through an event binding approved to take
// events from outside (a webhook source's, replies to its runs' mail).
// And one whose events only an App's page sends, which nobody outside
// can write. What an App fed by one holds, as the provenance walk counts
// it (apps/provenance.ts `outsideIn`), is for the tests that hold Apps to
// it.

/** A workflow of `admin`'s, published from `definition`: its ID. */
const workflowOf = async (
  admin: Identity,
  definition: string
): Promise<string> => {
  const workflow = await createWorkflowResource(env, admin, `fed-${unique()}`);
  await publishDefinition(env, admin, workflow.id, definition);
  return workflow.id;
};

/**
 * A workflow of `admin`'s that a trigger of `kind` starts, granted
 * `start`: mail to an email trigger's address, or a webhook's body.
 */
export const triggerFed = async (
  admin: Identity,
  kind: "email" | "webhook"
): Promise<{ workflow: string; trigger: string }> => {
  const workflow = await workflowOf(
    admin,
    kind === "email" ? messageDefinition() : definitionOf({ steps: [idleStep] })
  );
  const trigger = await createTriggerResource(
    env,
    admin,
    kind === "email"
      ? { kind, workflowId: workflow, config: { input: messageMapping } }
      : { kind, workflowId: workflow, config: await webhookConfig() }
  );
  await granted(admin, admin, {
    subject: { type: "trigger", triggerId: triggerIdSchema.parse(trigger.id) },
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(workflow),
    },
    actions: ["start"],
    binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
  });
  return { workflow, trigger: trigger.id };
};

/** What one event type's data is: a note. */
const noteData = JSON.stringify(v.object({ note: v.string() }).descriptor);

/**
 * A workflow whose runs wait for one event of `type` through `binding`:
 * a source's, by the `match` it waits on.
 */
const listening = (
  binding: string,
  contract: string,
  type: string,
  match?: { field: string; equals: string }
) =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: {} },
    returns: { kind: "object", fields: {} },
    result: {},
    bindings: { events: { [binding]: { contract } } },
    steps: [
      {
        id: "listen",
        type: "waitForEvent",
        events: binding,
        eventType: type,
        timeout: "5 minutes",
        ...(match === undefined ? {} : { match }),
      },
    ],
  });

/** A webhook source of `admin`'s: its ID. */
const sourceOf = async (admin: Identity): Promise<string> => {
  const { source } = await createEventSource(env, admin, {
    name: `Events ${unique()}`,
  });
  return source.id;
};

/** The approval an admin gives a binding of a workflow's first version. */
interface Approval {
  alias: string;
  target: { kind: "event"; source?: string };
  reviewed: { version: number };
}

/**
 * A workflow of `admin`'s whose runs wait for events through a binding
 * no admin approved yet, and the approval that lets them take events: from
 * a webhook source (`source`), as replies to its runs' mail (`reply`), or
 * as only an App's page sends them (`app`).
 */
export const eventsWaiting = async (
  admin: Identity,
  from: "source" | "reply" | "app"
): Promise<{ workflow: string; approval: Approval }> => {
  if (from === "reply") {
    for (const contract of releaseContracts) {
      if (contract.key === emailReplyContract) {
        // oxlint-disable-next-line no-await-in-loop -- one
        await ensureReleaseContract(env, contract, { builtin: "release" });
      }
    }
    const workflow = await workflowOf(
      admin,
      listening("replies", emailReplyContract, emailReplyType)
    );
    return {
      workflow,
      approval: {
        alias: "replies",
        target: { kind: "event" },
        reviewed: { version: 1 },
      },
    };
  }
  const contract = `fed-events-${unique()}`;
  const type = "grasp.test.happened";
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "event",
    events: {
      [type]:
        from === "source"
          ? { data: noteData, browser: false, ingress: "webhook" }
          : { data: noteData, browser: true },
    },
  });
  const workflow = await workflowOf(
    admin,
    listening(
      "events",
      contract,
      type,
      from === "source" ? { field: "/note", equals: "fed" } : undefined
    )
  );
  return {
    workflow,
    approval: {
      alias: "events",
      target:
        from === "source"
          ? { kind: "event", source: await sourceOf(admin) }
          : { kind: "event" },
      reviewed: { version: 1 },
    },
  };
};

/**
 * A workflow of `admin`'s whose runs take events through a binding
 * `admin` approved (`eventsWaiting`).
 */
export const eventsFed = async (
  admin: Identity,
  from: "source" | "reply" | "app"
): Promise<{ workflow: string }> => {
  const { workflow, approval } = await eventsWaiting(admin, from);
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow },
    approval
  );
  return { workflow };
};
