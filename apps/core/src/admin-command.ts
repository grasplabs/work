import {
  adminCommandEnvelopeSchema,
  adminCommandErrors,
  graspAiErrors,
  adminCommandMaxBytes,
  adminCommandMaxSkewMs,
  adminCommandPurpose,
} from "@grasp-os/shared/admin-command";
import type {
  AdminCommandAnswer,
  AdminCommandEnvelope,
} from "@grasp-os/shared/admin-command";
import type { AuditActor } from "@grasp-os/shared/audit";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import {
  orgSettingsErrors,
  staffAccessOffCode,
} from "@grasp-os/shared/org-settings";
import { and, eq, isNull, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appendAuditEvent } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { signInConfig } from "./auth/config.ts";
import { adminSigned } from "./console-signed.ts";
import { adminCommands } from "./db/core/schema.ts";
import { errorResponse } from "./errors.ts";
import {
  releaseGraspAiHold,
  setAiAccess,
  setGraspAiLimit,
  setGraspAiModel,
  settleGraspAiHold,
} from "./grasp-ai.ts";
import { eraseOwedOfPersonQuietly } from "./onboarding/brain-bridge.ts";
import { closeGate, openGate, setGateThreshold } from "./onboarding/gate.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";
import { staffAccessOn } from "./staff-access.ts";

// Commands from Grasp's admin (`@grasp-os/shared/admin-command`, which
// lists what can go wrong): every change staff make to this company's
// onboarding, and to its Grasp's AI (grasp-ai.ts), applied here and
// nowhere else, each as the staff member the
// admin names. Every command is in the audit log as given before it
// applies (`admin.command`), and every change it makes in its own entry.
//
// - Only the admin's envelope, signed for this purpose with this
//   company's key, reaches a command (console-signed.ts); anything else
//   is 401 or 403, and nothing applies.
// - Grasp's staff steer only while the company lets them in
//   (staff-access.ts), as for the kickoff (admin-kickoff.ts).
// - A command applies once by its id, however often it is delivered: it
//   is claimed before it applies (`adminCommands`) and marked once it
//   did. One that fails is let go, so delivering it again tries again;
//   one claimed by a run that died is taken again after `claimStaleMs`.
//
// Today the admin delivers each command here directly. An on-prem core,
// which only connects out to Grasp, will fetch its pending commands and
// hand each to `applyCommand` the same way. So a command answers with no
// data: the admin sees what changed in the next snapshot.
//
// The kickoff stays its own route (admin-kickoff.ts) for now: bringing a
// transcript in reads it with the model for minutes and answers with what
// it brought, which a delivered command can't. It becomes a command once
// an on-prem delivery exists, its reading shown in the snapshot.

/**
 * How long a claim holds before another delivery may take the command
 * again: longer than a command stays fresh both ways
 * (`adminCommandMaxSkewMs`), so a command whose run died after its change
 * but before its mark can't be delivered again once its claim lapses.
 */
const claimStaleMs = 2 * adminCommandMaxSkewMs + 60 * 1000;

/** Why a command wasn't applied, as its answer says it. */
type Refusal =
  | { status: 403; code: typeof staffAccessOffCode }
  | { status: 409; code: "admin.command_pending" };

/** Throws `code` unless the change was `done`. */
const refuseUnless = (
  done: boolean,
  code: Parameters<typeof onboardingErrors.create>[0]
): void => {
  if (!done) {
    throw onboardingErrors.create(code);
  }
};

/** A command that steers the onboarding. */
type OnboardingCommand = Exclude<
  AdminCommandEnvelope,
  { type: `grasp_ai.${string}` }
>;

/** Applies one onboarding command's change, as `by`; throws an onboarding error when it can't. */
const applyOnboardingChange = async (
  env: Env,
  command: OnboardingCommand,
  by: AuditActor
): Promise<void> => {
  const store = onboardingStore(env);
  switch (command.type) {
    case "onboarding.agreements": {
      // Once the team is told, what was agreed stays as it was agreed
      // (the store checks it in the same transaction as the save).
      refuseUnless(
        await store.setAgreements(command.payload.agreements, by),
        "onboarding.agreements_kept"
      );
      // The links that are due go out now, not at the store's next alarm.
      await store.releaseDue();
      return;
    }
    case "onboarding.remind": {
      await store.remind(command.payload.people, by);
      return;
    }
    case "onboarding.ask_in": {
      refuseUnless(
        await store.askIn(command.payload.team, by),
        "onboarding.no_team"
      );
      await store.releaseDue();
      return;
    }
    case "onboarding.send_mail_again": {
      const sent = await store.sendAgain(command.payload.person, by);
      // A send-again to a second address ended their link to an account:
      // the interview it read leaves the new Brain now, or on the clock.
      await eraseOwedOfPersonQuietly(env, command.payload.person);
      refuseUnless(sent !== "none_failed", "onboarding.no_failed_mail");
      refuseUnless(sent !== "no_address", "onboarding.no_address");
      refuseUnless(sent !== "not_owed", "onboarding.reminder_not_owed");
      return;
    }
    case "onboarding.deliver_mail": {
      await store.deliverHeldMail();
      return;
    }
    case "onboarding.new_start": {
      const backed = await store.claimTeamsOf(command.payload.person);
      refuseUnless(
        await store.newStart(command.payload.person, by),
        "onboarding.no_link"
      );
      // What they said leaves the new Brain now, or on the clock.
      await eraseOwedOfPersonQuietly(env, command.payload.person, backed);
      return;
    }
    case "onboarding.gate.open": {
      await openGate(env, by);
      return;
    }
    case "onboarding.gate.close": {
      const config = signInConfig(env);
      refuseUnless(config !== undefined, "onboarding.invalid");
      if (config !== undefined) {
        await closeGate(env, config, by);
      }
      return;
    }
    case "onboarding.gate.threshold": {
      await setGateThreshold(env, command.payload.threshold, by);
      return;
    }
    case "onboarding.pause": {
      await store.setPaused(true, by);
      return;
    }
    case "onboarding.resume": {
      await store.setPaused(false, by);
      // Links that came due while paused go out now, not at the next alarm.
      await store.releaseDue();
      return;
    }
    case "onboarding.rules": {
      await store.setRules(command.payload.rules, by);
      return;
    }
    case "onboarding.count_as_known": {
      const { work, counted } = command.payload;
      refuseUnless(
        await store.countAsKnown(work, counted, by),
        "onboarding.no_work"
      );
      return;
    }
    case "onboarding.draw_again": {
      const drawing = await store.drawWorkAgain(command.payload.work, by);
      refuseUnless(drawing !== "no_work", "onboarding.no_work");
      refuseUnless(drawing !== "nothing", "onboarding.nothing_to_draw");
      return;
    }
    case "onboarding.stephen": {
      await store.saveStephen(command.payload.setup, by);
      return;
    }
    case "onboarding.flow": {
      // Once the team is told, the interviews stay part of it (the store
      // checks it in the same transaction as the save, and says there
      // whether the new flow opens the company's Grasp).
      const { saved, opens } = await store.setFlow(command.payload.flow, by);
      refuseUnless(saved, "onboarding.interviews_kept");
      // Links that only waited for an agreement no longer asked go out now.
      await store.releaseDue();
      // A flow that opens by itself opens the company's Grasp now: no
      // onboarding at all, or one its admin already finished.
      if (opens !== null) {
        await openGate(env, by, opens);
      }
      return;
    }
    default: {
      command satisfies never;
    }
  }
};

/** Applies one command's change, as `by`; throws an onboarding or Grasp's AI error when it can't. */
const applyChange = async (
  env: Env,
  command: AdminCommandEnvelope,
  by: AuditActor
): Promise<void> => {
  if (command.type === "grasp_ai.model") {
    await setGraspAiModel(env, by, command);
  } else if (command.type === "grasp_ai.limit") {
    await setGraspAiLimit(env, by, command);
  } else if (command.type === "grasp_ai.access") {
    await setAiAccess(env, by, command);
  } else if (command.type === "grasp_ai.release") {
    await releaseGraspAiHold(env, by, command);
  } else if (command.type === "grasp_ai.settle") {
    await settleGraspAiHold(env, by, command);
  } else {
    await applyOnboardingChange(env, command, by);
  }
};

/**
 * Puts `command` on record as given, and what came of its delivery: shut
 * out, being applied by another delivery, applied before, or about to
 * apply, whatever the change then does (it changes something, is refused
 * or changes nothing). By its type alone, never what it carries, which
 * can name people. Throws when the audit log can't take it, which fails
 * the delivery before anything applies.
 */
const given = async (
  env: Env,
  command: AdminCommandEnvelope,
  by: AuditActor,
  outcome: "shut_out" | "pending" | "before" | "applies"
): Promise<void> => {
  await appendAuditEvent(env, {
    actor: by,
    action: "admin.command",
    target: { type: "organization", id: organizationId },
    requestId: command.id,
    detail: { type: command.type, outcome },
  });
};

/**
 * Applies `command` once, whichever delivery brought it: what it did
 * (`now`, or `before` under the same id), or why it didn't. Throws an
 * onboarding or Grasp's AI error the change itself refused, having let the command go
 * so it can be delivered again.
 */
export const applyCommand = async (
  env: Env,
  command: AdminCommandEnvelope
): Promise<AdminCommandAnswer | Refusal> => {
  const by: AuditActor = {
    type: "staff",
    userId: command.staff.email,
    via: "console",
  };
  if (!(await staffAccessOn(env))) {
    await given(env, command, by, "shut_out");
    return { status: 403, code: staffAccessOffCode };
  }
  const db = drizzle(env.DB);
  const now = new Date();
  const [claimed] = await db
    .insert(adminCommands)
    .values({ id: command.id, type: command.type, claimedAt: now })
    .onConflictDoUpdate({
      target: adminCommands.id,
      set: { claimedAt: now },
      setWhere: and(
        isNull(adminCommands.appliedAt),
        lt(adminCommands.claimedAt, new Date(now.getTime() - claimStaleMs))
      ),
    })
    .returning({ id: adminCommands.id });
  if (claimed === undefined) {
    const [held] = await db
      .select({ appliedAt: adminCommands.appliedAt })
      .from(adminCommands)
      .where(eq(adminCommands.id, command.id));
    if ((held?.appliedAt ?? null) === null) {
      await given(env, command, by, "pending");
      return { status: 409, code: "admin.command_pending" };
    }
    await given(env, command, by, "before");
    return { id: command.id, applied: "before" };
  }
  try {
    await given(env, command, by, "applies");
    await applyChange(env, command, by);
  } catch (error) {
    // Let go, so the same command delivered again tries again: but not one
    // whose change marked it applied, only its answer lost (grasp-ai.ts).
    await db
      .delete(adminCommands)
      .where(
        and(eq(adminCommands.id, command.id), isNull(adminCommands.appliedAt))
      );
    throw error;
  }
  await db
    .update(adminCommands)
    .set({ appliedAt: new Date() })
    .where(eq(adminCommands.id, command.id));
  return { id: command.id, applied: "now" };
};

/** The status a change's own refusal answers with: 400 for what isn't valid, 409 for the state it found. */
const refusedStatus = (code: string): number =>
  code === "onboarding.invalid" ? 400 : 409;

/**
 * The admin's command, delivered directly: 200 with what it did once the
 * envelope is signed, fresh and well formed and the company lets Grasp's
 * staff in. An unsigned envelope, or one signed otherwise, is 401; one
 * too large, stale or malformed, or delivered while the company keeps
 * Grasp out, 403; one being applied right now 409, as is a change the
 * onboarding refused for how it stands; anything but a `POST` a path core
 * doesn't serve.
 */
export const adminCommandResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const command = await adminSigned(request, env, {
    purpose: adminCommandPurpose,
    schema: adminCommandEnvelopeSchema,
    maxBytes: adminCommandMaxBytes,
    maxSkewMs: adminCommandMaxSkewMs,
  });
  if (typeof command === "string") {
    log.info("admin.command.refused", { reason: command });
    return command === "unsigned" || command === "bad_signature"
      ? errorResponse(401, authErrors.create("auth.unauthenticated"), requestId)
      : errorResponse(
          403,
          requestErrors.create("request.forbidden"),
          requestId
        );
  }
  try {
    const answer = await applyCommand(env, command);
    if ("status" in answer) {
      log.info("admin.command.refused", {
        type: command.type,
        reason: answer.code,
      });
      return errorResponse(
        answer.status,
        answer.code === staffAccessOffCode
          ? orgSettingsErrors.create(answer.code)
          : adminCommandErrors.create(answer.code),
        requestId
      );
    }
    log.info("admin.command.applied", {
      type: command.type,
      applied: answer.applied,
    });
    return Response.json(answer, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const grasp = graspAiErrors.codeOf(error);
    if (grasp !== undefined) {
      log.info("admin.command.refused", { type: command.type, reason: grasp });
      // A model it doesn't offer is no valid command; the rest is how this deployment stands.
      return errorResponse(
        grasp === "grasp_ai.model_not_offered" ? 400 : 409,
        graspAiErrors.create(grasp),
        requestId
      );
    }
    const code = onboardingErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    log.info("admin.command.refused", { type: command.type, reason: code });
    return errorResponse(
      refusedStatus(code),
      onboardingErrors.create(code),
      requestId
    );
  }
};
