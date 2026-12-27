import { brainOf } from "@grasp-os/brain/contract";
import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { eraseSource } from "../src/brain/index.ts";
import type { SourceRef } from "../src/brain/index.ts";
import { resolveUnknownOutcome } from "../src/connections/held-actions/unknown-outcomes.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { endLiveResourceRuns } from "./json-workflow-apps.ts";
import { person } from "./sealed-apps.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";
import {
  chooseModel,
  ended,
  granted,
  identityOf,
  mailingWorkflow,
  settledCode,
  started,
} from "./workflow-calls.ts";

// A workflow run's call whose answer was lost
// (connections/held-actions/unknown-outcomes.ts), once the run may no longer
// read what it read (run-evidence.ts, GRA-1999): what it sent is withheld from
// its person, and it may only be said to have happened, so nothing they can no
// longer read goes out again. Runs for real, through the dispatcher, the
// engine, connect and the App's own code; only the mail server and the model
// provider behind connect are faked.

const idp = mockIdp();

/** The company's Brain store. */
const brainStore = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** A grant of the Brain to workflow `workflowId`, asked by `by`, given by `admin`: its ID. */
const brainGrant = async (
  by: Identity,
  admin: Identity,
  workflowId: string
): Promise<string> =>
  await granted(by, admin, {
    subject: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(workflowId),
    },
    object: { type: "platform" },
    actions: ["brain"],
    binding: `BRAIN_${unique().toUpperCase().replaceAll("-", "_")}`,
  });

/** A source everyone in the company may read, at version 1. */
const companySource = async (): Promise<SourceRef> => {
  const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
  await brainStore().addSource({
    source: `${source.producer}:${source.id}`,
    change: crypto.randomUUID(),
    text: `Invoice ${unique()} is due.`,
    access: { kind: "audience", group: "company" },
  });
  return source;
};

/**
 * Keeps that run `runId` read `read` through grant `permissionId`: version
 * 1 of a source its recall handed it, or a memory its entity read rested
 * on, as the run keeps them (run-evidence.ts).
 */
const hasRead = async (
  runId: string,
  permissionId: string,
  read: { source: SourceRef } | { memory: string }
): Promise<void> => {
  await (
    "source" in read
      ? env.DB.prepare(
          "INSERT INTO run_brain_versions (run_id, producer, source_id, version, permission_id, recorded_at) VALUES (?, ?, ?, 1, ?, ?)"
        ).bind(
          runId,
          read.source.producer,
          read.source.id,
          permissionId,
          Date.now()
        )
      : env.DB.prepare(
          "INSERT INTO run_brain_memories (run_id, memory_id, permission_id, recorded_at) VALUES (?, ?, ?, ?)"
        ).bind(runId, read.memory, permissionId, Date.now())
  ).run();
};

describe("what a run's lost call sent, once the run may no longer read what it read", () => {
  beforeAll(chooseModel);
  afterEach(async () => {
    vi.restoreAllMocks();
    await endLiveResourceRuns();
  });

  it("is withheld from its person once lost, and only said to have happened", async () => {
    const admin = await person("admin");
    const signedIn = await signedInApi(idp, "builder");
    const ada = identityOf(signedIn.userId, "builder");
    const marker = `to-${unique()}`;
    // The server sends the mail, and its answer is lost on the way back.
    const { workflow, serving } = await mailingWorkflow(ada, admin, {
      plan: ["lost"],
      to: marker,
      subject: "Hello",
    });
    const grant = await brainGrant(ada, admin, workflow.id);
    const source = await companySource();
    const runId = await started(ada, workflow.id, serving);
    await ended(ada, workflow.id, runId);
    await hasRead(runId, grant, { source });
    const ours = (key: { subject: { type: string } } & object) =>
      JSON.stringify(key).includes(workflow.id);

    /** What the lists show of the run's lost call. */
    const shown = async () => {
      const listed = await signedIn.api.unknownOutcomes.list();
      const feed = await signedIn.api.waiting.list();
      const outcome = listed.find(({ key }) => ours(key));
      const item = feed.items.find(
        (each) => each.kind === "unknownOutcome" && ours(each.outcome.key)
      );
      return {
        withheld: outcome?.withheld,
        input: outcome?.input === null ? "none" : "shown",
        verdicts: item?.verdicts,
        carries: JSON.stringify([outcome, item]).includes(marker),
        outcome,
      };
    };
    const { outcome: _before, ...before } = await shown();

    await eraseSource(env, {
      source,
      readers: { kind: "none" },
      reason: "deleted",
    });
    const { outcome, ...after } = await shown();
    if (outcome === undefined) {
      throw new Error("Nothing lost");
    }
    const notHappened = await settledCode(
      resolveUnknownOutcome(
        env,
        ada,
        outcome.key,
        "not_happened",
        outcome.claim
      )
    );
    const events = await allEvents();
    const refusals = events.filter(
      ({ action, detail }) =>
        action.startsWith("connection.call.resolve") &&
        detail?.subjectId === workflow.id
    );
    // Where it came from no longer read: the run its key names decides.
    const call = connectDb().prepare(
      "SELECT origin FROM idempotent_calls WHERE idempotency_key = ?"
    );
    const origin = await call
      .bind(outcome.key.idempotencyKey)
      .first<string>("origin");
    const setOrigin = connectDb().prepare(
      "UPDATE idempotent_calls SET origin = ? WHERE idempotency_key = ?"
    );
    await setOrigin.bind("not JSON", outcome.key.idempotencyKey).run();
    const { outcome: _unread, ...unread } = await shown();
    await setOrigin.bind(origin, outcome.key.idempotencyKey).run();
    const happened = await settledCode(
      resolveUnknownOutcome(env, ada, outcome.key, "happened", outcome.claim)
    );
    const { outcome: left } = await shown();

    expect({
      before,
      after,
      notHappened,
      refusals: refusals.map(({ action, detail }) => [action, detail?.reason]),
      unread,
      happened,
      left,
    }).toStrictEqual({
      before: {
        withheld: undefined,
        input: "shown",
        verdicts: ["happened", "notHappened"],
        carries: true,
      },
      after: {
        withheld: "revoked",
        input: "none",
        verdicts: ["happened"],
        carries: false,
      },
      notHappened: "brain.revoked",
      refusals: [["connection.call.resolve_refused", "brain.revoked"]],
      unread: {
        withheld: "revoked",
        input: "none",
        verdicts: ["happened"],
        carries: false,
      },
      happened: undefined,
      left: undefined,
    });
  });
});
