import { brainErrors } from "@grasp-os/shared/brain";
import { brainExportErrors } from "@grasp-os/shared/brain-exports";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import {
  brainSourceErrors,
  brainUploadErrors,
} from "@grasp-os/shared/brain-sources";
import { connectErrors, connectionErrors } from "@grasp-os/shared/connect";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { packageErrors } from "@grasp-os/shared/packages";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";
import {
  serviceOutputMaxUnits,
  serviceWordsMaxUnits,
} from "@grasp-os/shared/service-words";
import { skillErrors } from "@grasp-os/shared/skills";
import { syncErrors } from "@grasp-os/shared/sync";
import { uploadErrors } from "@grasp-os/shared/uploads";
import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codeText, failureText, inWords } from "./error-words.ts";
import { messages as dutch } from "./locales/nl/messages.po";

/** Each of the model gateway's error codes, which the type keeps complete. */
const modelCodes: Readonly<Record<ModelErrorCode, true>> = {
  "model.invalid_call": true,
  "model.unconfigured": true,
  "model.no_provider": true,
  "model.provider_key_failed": true,
  "model.provider_unavailable": true,
  "model.not_allowed": true,
  "model.rate_limited": true,
  "model.provider_out_of_credit": true,
  "model.answer_too_long": true,
  "model.grasp_limit_reached": true,
  "model.failed": true,
  "model.request_refused": true,
  "model.invalid_output": true,
  "model.timeout": true,
  "model.declined": true,
  "model.context_too_long": true,
};

/** One family of coded errors, as `defineErrorFamily` makes it. */
interface Family<Code extends string> {
  codeOf: (error: unknown) => Code | undefined;
  create: (code: Code) => Error;
}

/**
 * Each code of a family, which the type keeps complete: `true` for one a
 * person reads, `false` for one only the agent, App code or developers
 * read, or whose own message carries what the person needs.
 */
type Readers<Code extends string> = Readonly<Record<Code, boolean>>;

/** A family's codes a person reads, as `[code, core's English]`. */
const personCodes = <Code extends string>(
  family: Family<Code>,
  readers: Readers<Code>
): [string, string][] =>
  Object.keys(readers).flatMap((key): [string, string][] => {
    const code = family.codeOf({ code: key });
    return code !== undefined && readers[code]
      ? [[code, family.create(code).message]]
      : [];
  });

/** The codes of connections, the Brain and signing in that a person reads. */
const areaCodes: [string, string][] = [
  ...personCodes(connectionErrors, {
    "connection.invalid": false,
    "connection.audience_changed": true,
    "connection.brain_erasing": true,
    "connection.provider_unavailable": true,
    "connection.flow_invalid": true,
    "connection.provider_refused": true,
    "connection.provider_forbidden": true,
    "connection.provider_pending": true,
    "connection.provider_not_answering": true,
    "connection.wrong_account": true,
    "connection.refresh_failed": true,
    "connection.directory_unreadable": true,
    "connection.directory_unchecked": true,
    "connection.already_connected": true,
    "connection.not_own_account": true,
    // Grasp's staff read it, in English, as they read the admin.
    "connection.staff_not_allowed": false,
    "connection.not_offered": true,
    "connection.scopes_refused": true,
    "connection.own_auth_required": true,
    "connection.key_rejected": true,
    "connection.erase_pending": true,
    "connection.http_origin_refused": true,
    "connection.tools_changed": true,
    "connection.no_tools": true,
    "connection.server_refused": true,
    "connection.sign_in_unsupported": true,
    "connection.client_required": true,
    "connection.connector_exists": true,
    "connection.company_network_unavailable": true,
    "connection.connector_built_in": true,
  }),
  ...personCodes(connectErrors, {
    "connect.invalid": false,
    "connect.connection_not_found": true,
    "connect.connection_inactive": true,
    "connect.not_owner": false,
    "connect.action_not_found": false,
    "connect.contract_not_found": false,
    "connect.input_too_large": false,
    "connect.answer_too_large": false,
    "connect.resource_out_of_scope": false,
    "connect.idempotency_key_required": false,
    "connect.read_only": false,
    "connect.idempotency_conflict": false,
    "connect.answer_not_kept": false,
    "connect.call_in_progress": false,
    "connect.outcome_unknown": false,
    "connect.resolved_done": false,
    "connect.resolved_not_done": false,
    "connect.outcome_not_kept": true,
    "connect.outcome_not_found": true,
    "connect.action_failed": true,
    "connect.pending_not_found": true,
    "connect.pending_expired": true,
    "connect.pending_changed": true,
    "connect.files_changed": true,
    "connect.declined": true,
    "connect.connection_changed": true,
    "connect.server_unavailable": true,
    "connect.rate_limited": true,
    "connect.catalog_entry_not_found": true,
    "connect.catalog_unavailable": true,
    "connect.class_off": true,
    "connect.class_unknown": true,
    "connect.class_changed": true,
    "connect.tool_blocked": true,
    "connect.never": true,
    "connect.app_not_pointed": true,
    "connect.app_reads_limited": true,
    "connect.resource_not_pointed": true,
    "connect.http_refused": true,
    "connect.mailbox_not_pointed": true,
  }),
  ...personCodes(syncErrors, {
    "sync.invalid": false,
    "sync.not_found": true,
    "sync.inactive": true,
    "sync.place_refused": true,
    "sync.picks_changed": true,
    "sync.unacknowledged": true,
    "sync.not_shared": true,
    "sync.restart": false,
    "sync.throttled": true,
    "sync.provider_failed": true,
  }),
  ...personCodes(brainGapErrors, {
    "brain.gap_not_found": true,
    "brain.gap_closed": true,
    "brain.gap_invalid": true,
    "brain.gap_no_owner": true,
  }),
  ...personCodes(uploadErrors, {
    "upload.invalid": false,
    "upload.too_large": true,
    "upload.unsupported": true,
    "upload.unreadable": true,
    "upload.text_too_large": true,
    "upload.too_complex": true,
    "upload.no_text": true,
  }),
  ...personCodes(brainExportErrors, {
    "brain.export_refused": true,
    "brain.restore_unprepared": true,
    "brain.restoring": true,
    "brain.restore_refused": true,
  }),
  ...personCodes(brainMemoryErrors, {
    "brain.correction_reused": true,
    "brain.audience_not_yours": true,
    "brain.share_reused": true,
    "brain.share_taken_back": true,
  }),
  ...personCodes(brainErrors, {
    "brain.invalid": false,
    "brain.forget_missing": true,
    "brain.work_not_found": true,
  }),
  ...personCodes(skillErrors, {
    "skills.invalid": false,
    "skills.not_found": true,
    "skills.name_erased": true,
    "skills.not_in_team": true,
    "skills.name_taken": true,
  }),
  ...personCodes(brainSourceErrors, {
    "brain.source_erased": true,
    "brain.source_removed": true,
    "brain.request_invalid": false,
    "brain.source_change_taken": true,
    "brain.source_no_text": true,
    "brain.source_too_large": true,
  }),
  ...personCodes(brainUploadErrors, {
    "brain.upload_not_found": true,
    "brain.upload_not_allowed": true,
    "brain.upload_readers": true,
    "brain.upload_deleted": true,
    "brain.upload_text_too_long": true,
    "brain.upload_other_file": true,
    "brain.upload_retry_refused": true,
    "brain.upload_busy": true,
  }),
  ...personCodes(requestErrors, {
    "request.forbidden": true,
    "request.not_found": true,
    "request.upgrade_required": false,
    // The rest are said where they show (guest sign-in, a slow request).
    "request.rate_limited": false,
    "request.too_deep": false,
    "request.too_large": false,
    "request.timeout": false,
    "request.unsupported_value": false,
    "request.too_expensive": false,
  }),
  ...personCodes(authErrors, {
    "auth.principal_changed": true,
    "auth.unauthenticated": true,
  }),
  ...personCodes(roleErrors, { "role.forbidden": true }),
  // The one permission code a person reads where they sign in and work.
  [
    "permission.person_inactive",
    permissionErrors.create("permission.person_inactive").message,
  ],
  ...personCodes(interviewErrors, {
    "interview.link_invalid": true,
    "interview.not_yet": true,
    "interview.paused": true,
    "interview.closed": true,
    "interview.sign_in": true,
    "interview.deleted": true,
    "interview.limited": true,
    "interview.invalid": true,
    "interview.not_participating": true,
    "interview.notice_changed": true,
    "interview.withdrawn": true,
    "interview.finished": true,
    "interview.no_address": true,
  }),
  ...personCodes(packageErrors, {
    "package.invalid": false,
    "package.not_found": true,
    "package.registry_unavailable": true,
    "package.registry_busy": false,
    "package.redirect_refused": false,
    "package.too_large": true,
    "package.malware_unchecked": true,
    "package.advisories_unchecked": false,
    "package.integrity_mismatch": false,
    "package.unsupported_source": false,
    "package.unresolvable": true,
    "package.conflict": true,
    "package.quota": true,
    "package.refused": true,
    "package.scan_overdue": true,
  }),
];

/** A tool's failure as connect sends it, with what its service said. */
const failed = (output: string): Error =>
  Object.assign(new Error("This action didn't work."), {
    code: "connect.action_failed",
    details: { output },
  });

/** A refusal as core sends it: its code, its English, its reference. */
const refusal = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code, details: { requestId: "r-1" } });

// What a person reads when core refuses with a code: the page's words for
// it in their language, with core's reference; core's English for a code
// the page has no words for.
describe("a refusal's text", () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("is the page's words for its code, in the reader's language, with the reference", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });

    expect(
      failureText(
        refusal(
          "workflow.run_format_unsupported",
          "This run was stopped by a Grasp update. Start the workflow again."
        )
      )
    ).toBe(
      "Deze run is gestopt door een Grasp-update. Start de workflow opnieuw. Reference: r-1"
    );
  });

  it("is core's own message for a code the page has no words for, or none", () => {
    expect([
      failureText(refusal("connect.invalid", "Core's words.")),
      failureText(refusal("constructor", "Core's words.")),
      failureText(new Error("Core's words.")),
    ]).toStrictEqual([
      "Core's words. Reference: r-1",
      "Core's words. Reference: r-1",
      "Core's words.",
    ]);
  });

  it("says, after a failed tool's words, what its service said, cut", () => {
    expect([
      failureText(failed(JSON.stringify("Recipient unknown"))),
      failureText(failed(JSON.stringify({ error: "quota" }))),
      failureText(failed("  ")),
      failureText(failed("x".repeat(900))).length,
    ]).toStrictEqual([
      "This action didn't work. The service said: Recipient unknown",
      'This action didn\'t work. The service said: {"error":"quota"}',
      "This action didn't work.",
      "This action didn't work. The service said: ".length + 801,
    ]);
  });

  it("reads no more of a service's reply of megabytes than the cut keeps", () => {
    const parsed = vi.spyOn(JSON, "parse");
    const segmented = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const reply = JSON.stringify(`Bad team: ${"x".repeat(4 * 1024 * 1024)}`);
    const said = failureText(failed(reply));
    const read = {
      parsed: Math.max(...parsed.mock.calls.map(([text]) => text.length)),
      segmented: Math.max(...segmented.mock.calls.map(([text]) => text.length)),
    };
    parsed.mockRestore();
    segmented.mockRestore();

    expect({
      said: said.length,
      parsedWithin: read.parsed <= serviceOutputMaxUnits,
      segmentedWithin: read.segmented <= serviceWordsMaxUnits + 1,
    }).toStrictEqual({
      said: "This action didn't work. The service said: ".length + 801,
      parsedWithin: true,
      segmentedWithin: true,
    });
  });

  it("is what a frame is handed, its code kept: an error's in place, a refusal as data copied", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const thrown = inWords(refusal("data.access_denied", "English."));
    const pushed = { code: "data.access_denied", message: "English." };
    const code: unknown = Reflect.get(thrown, "code");

    expect([
      { code, message: thrown.message },
      inWords(pushed),
      pushed.message,
      inWords("not a refusal"),
    ]).toStrictEqual([
      {
        code: "data.access_denied",
        message: "Je hebt geen toegang tot deze gegevens.",
      },
      {
        code: "data.access_denied",
        message: "Je hebt geen toegang tot deze gegevens.",
      },
      "English.",
      "not a refusal",
    ]);
  });

  it("has words of its own, translated, for every code the model gateway sends", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const codes = Object.keys(modelCodes).flatMap((code) => {
      const known = modelErrors.codeOf({ code });
      return known === undefined ? [] : [known];
    });
    const untranslated = codes.filter((code) => {
      const said = codeText(code, "");
      return said === "" || said === modelErrors.create(code).message;
    });

    expect({ codes: codes.length, untranslated }).toStrictEqual({
      codes: Object.keys(modelCodes).length,
      untranslated: [],
    });
  });

  it("has words of its own, translated, for every code of connections, the Brain and signing in that a person reads", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const untranslated = areaCodes.flatMap(([code, english]) => {
      const said = codeText(code, "");
      return said === "" || said === english ? [code] : [];
    });

    expect(untranslated).toStrictEqual([]);
  });
});
