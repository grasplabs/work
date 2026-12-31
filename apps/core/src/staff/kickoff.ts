import {
  adminKickoffMaxBytes,
  adminKickoffMaxSkewMs,
  adminKickoffPurpose,
  adminKickoffRequestSchema,
  adminKickoffViewOf,
  bytesOfBase64,
} from "@grasp-os/shared/admin-kickoff";
import type { AuditActor } from "@grasp-os/shared/audit";
import {
  kickoffErrors,
  transcriptFileMaxBytes,
} from "@grasp-os/shared/kickoff";
import type { KickoffInput, KickoffView } from "@grasp-os/shared/kickoff";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { z } from "zod";

import { appendAuditEvent } from "../audit/outbox.ts";
import { organizationId } from "../auth/membership-sql.ts";
import { staffAccessOn } from "../auth/staff-access.ts";
import { adminAsked, staffShutOut } from "../http/console-signed.ts";
import { errorResponse } from "../http/errors.ts";
import { readKickoff, transcriptOf } from "../onboarding/kickoff.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";

// The kickoff brought in from Grasp's admin (GRA-1099,
// `@grasp-os/shared/admin-kickoff`, which lists what can go wrong): the
// transcript is read and kept in the onboarding's store, so what it
// brought seeds Stephen's context, by the staff member the admin names.
//
// - Only the admin's request signed for this purpose with this company's
//   key reaches it (http/console-signed.ts); anything else is 401 or 403.
// - Grasp's staff act here only while the company lets them in
//   (auth/staff-access.ts), and once more after the reading, which takes a
//   while, before anything of it is kept but what the reading took.
// - The admin gets what it brought and the questions it left, never the
//   words it rests on (`adminKickoffViewOf`).

type AdminAsk = z.output<typeof adminKickoffRequestSchema>["ask"];

/** The status a refused kickoff answers with: 503 for a reading to try again. */
const kickoffStatus = (code: string): number =>
  code === "kickoff.not_read" ? 503 : 400;

/** The transcript as core's kickoff takes it, a file decoded and bounded first. */
const transcriptInput = (
  transcript: Extract<AdminAsk, { kind: "save" }>["transcript"]
): KickoffInput["transcript"] => {
  if ("text" in transcript) {
    return { text: transcript.text };
  }
  const bytes = bytesOfBase64(transcript.file.base64);
  if (bytes === undefined || bytes.byteLength > transcriptFileMaxBytes) {
    throw kickoffErrors.create("kickoff.invalid");
  }
  return { file: { name: transcript.file.name, bytes } };
};

/** Brings `ask`'s transcript in and reads it; nothing of it is kept when the company shut Grasp out meanwhile. */
const save = async (
  env: Env,
  ask: Extract<AdminAsk, { kind: "save" }>,
  by: AuditActor
): Promise<KickoffView | "shut_out"> => {
  const store = onboardingStore(env);
  // As the reading begins: a purge of the kickoff since refuses it.
  const mark = await store.purgeMark();
  const { text, fileName } = await transcriptOf(
    env,
    transcriptInput(ask.transcript)
  );
  const { reading, took } = await readKickoff(env, text, ask.locale, by);
  await store.meter(took);
  // The reading takes a while: the company may have ended Grasp's
  // access meanwhile. Nothing of it is kept unless they are still in, only
  // what the reading took.
  if (!(await staffAccessOn(env))) {
    return "shut_out";
  }
  return await store.saveKickoff(
    { transcript: text, fileName, reading },
    by,
    mark
  );
};

/** What `ask` comes to: the kickoff after it, or why staff can't. */
const answerOf = async (
  env: Env,
  ask: AdminAsk,
  by: AuditActor,
  requestId: string
): Promise<KickoffView | "shut_out"> => {
  const store = onboardingStore(env);
  if (ask.kind === "save") {
    return await save(env, ask, by);
  }
  if (ask.kind === "answer") {
    if (!(await store.answerKickoff(ask.field, ask.text, by))) {
      throw kickoffErrors.create("kickoff.invalid");
    }
    return await store.kickoff();
  }
  // On record before it is read; a log that can't take it fails the read.
  await appendAuditEvent(env, {
    actor: by,
    action: "admin.kickoff.read",
    target: { type: "organization", id: organizationId },
    requestId,
    detail: {},
  });
  return await store.kickoff();
};

/**
 * The admin's request about the kickoff: 200 with the kickoff as the admin
 * shows it, once the request is signed, fresh and well formed and the
 * company lets Grasp's staff in. An unsigned request, or one signed
 * otherwise, is 401; one too large, stale or malformed, or made while the
 * company keeps Grasp out, 403; a transcript that can't be taken 400, or
 * 503 when it couldn't be read just now; anything but a `POST` a path core
 * doesn't serve.
 */
export const adminKickoffResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  const asked = await adminAsked(request, env, requestId, {
    purpose: adminKickoffPurpose,
    schema: adminKickoffRequestSchema,
    maxBytes: adminKickoffMaxBytes,
    maxSkewMs: adminKickoffMaxSkewMs,
    needsStaffAccess: true,
    refusedAs: "admin.kickoff.refused",
  });
  if (asked instanceof Response) {
    return asked;
  }
  const by: AuditActor = {
    type: "staff",
    userId: asked.staff.email,
    via: "console",
  };
  try {
    const kickoff = await answerOf(env, asked.ask, by, requestId);
    if (kickoff === "shut_out") {
      return staffShutOut(requestId, "admin.kickoff.refused");
    }
    return Response.json(adminKickoffViewOf(kickoff), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    // No AI provider connected yet: the kickoff can't be read until one is.
    if (modelErrors.codeOf(error) === "model.no_provider") {
      log.info("admin.kickoff.refused", { reason: "model.no_provider" });
      return errorResponse(
        503,
        modelErrors.create("model.no_provider"),
        requestId
      );
    }
    const code = kickoffErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    log.info("admin.kickoff.refused", { reason: code });
    return errorResponse(
      kickoffStatus(code),
      kickoffErrors.create(code),
      requestId
    );
  }
};
