import { aiKeyErrors, aiProviderErrors } from "@grasp-os/shared/ai-providers";
import { auditErrors as auditOutboxErrors } from "@grasp-os/shared/audit";
import { auditErrors } from "@grasp-os/shared/audit-log";
import { brainErrors } from "@grasp-os/shared/brain";
import { brainExportErrors } from "@grasp-os/shared/brain-exports";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import {
  brainSourceErrors,
  brainUploadErrors,
} from "@grasp-os/shared/brain-sources";
import { connectErrors, connectionErrors } from "@grasp-os/shared/connect";
import { directoryErrors } from "@grasp-os/shared/directory";
import { placeErrors } from "@grasp-os/shared/document-places";
import {
  authErrors,
  internalErrors,
  requestErrors,
} from "@grasp-os/shared/errors";
import { eventSourceErrors } from "@grasp-os/shared/event-sources";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { hrErrors } from "@grasp-os/shared/hr";
import { hearErrors } from "@grasp-os/shared/interview-hear";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import { memberErrors } from "@grasp-os/shared/members";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import { documentErrors } from "@grasp-os/shared/onboarding-documents";
import { orgSettingsErrors } from "@grasp-os/shared/org-settings";
import { organizationErrors } from "@grasp-os/shared/organization";
import { packageErrors } from "@grasp-os/shared/packages";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";
import {
  serviceOutputMaxUnits,
  serviceWordsMaxUnits,
} from "@grasp-os/shared/service-words";
import { skillErrors } from "@grasp-os/shared/skills";
import { syncErrors } from "@grasp-os/shared/sync";
import { teammateErrors } from "@grasp-os/shared/teammates";
import { uploadErrors } from "@grasp-os/shared/uploads";
import { speechErrors, transcriptionErrors } from "@grasp-os/shared/voice";
import { waitingErrors } from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { codeText, failureText, inWords } from "./error-words.ts";
import { messages as englishCatalog } from "./locales/en/messages.po";
import { messages as dutch } from "./locales/nl/messages.po";

/** Each of the model gateway's error codes, which the type keeps complete. */
const modelCodes: Readonly<Record<ModelErrorCode, true>> = {
  "model.invalid_call": true,
  "model.unconfigured": true,
  "model.no_provider": true,
  "model.provider_key_failed": true,
  "model.personal_unavailable": true,
  "model.personal_key_failed": true,
  "model.personal_out_of_credit": true,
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
    "connection.secret_invalid": true,
    "connection.audience_changed": true,
    "connection.brain_erasing": true,
    "connection.provider_unavailable": true,
    "connection.flow_invalid": true,
    "connection.host_invalid": true,
    "connection.field_invalid": true,
    "connection.provider_refused": true,
    "connection.wrong_account": true,
    "connection.refresh_failed": true,
    "connection.directory_unreadable": true,
    "connection.directory_unchecked": true,
    "connection.already_connected": true,
    "connection.not_own_account": true,
    "connection.not_offered": true,
    "connection.consent_partial": true,
    "connection.scopes_refused": true,
    "connection.erase_pending": true,
    "connection.tools_changed": true,
    "connection.tool_not_read_only": true,
    "connection.tool_paid": true,
    "connection.tool_only_reads": true,
    "connection.tool_class_off": true,
    "connection.server_refused": true,
    "connection.server_unreachable": true,
    "connection.server_not_mcp": true,
    "connection.sign_in_unsupported": true,
    "connection.client_required": true,
    "connection.client_reentry_required": true,
    "connection.client_changed": true,
    "connection.client_refused": true,
    "connection.sign_in_changed": true,
    "connection.connector_exists": true,
    "connection.connector_not_removable": true,
    "connection.connector_in_use": true,
    "connection.company_network_unavailable": true,
    "connection.website_refused": true,
    // Only core's calls of a client connector's versions get these, and
    // no page shows those yet (GRA-1378's later issues give them words).
    "connection.connector_version_exists": false,
    "connection.connector_version_stale": false,
    "connection.client_connectors_unavailable": false,
    // No page suggests a server to Grasp's catalog yet: GRA-2641's web
    // pull request gives these words.
    "connection.suggestion_refused": false,
    "connection.suggestion_in_catalog": false,
    "connection.suggestions_unavailable": false,
  }),
  ...personCodes(connectErrors, {
    "connect.invalid": false,
    "connect.mailbox_not_address": false,
    "connect.connection_not_found": true,
    "connect.not_offered": true,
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
    "connect.server_changed": true,
    "connect.server_unsupported": true,
    "connect.catalog_entry_not_found": true,
    "connect.class_off": true,
    "connect.class_unknown": true,
    "connect.class_changed": true,
    "connect.tool_blocked": true,
    "connect.tool_off": true,
    "connect.tool_not_read_only": true,
    "connect.tool_paid": true,
    "connect.never": true,
    "connect.mailbox_not_pointed": true,
  }),
  ...personCodes(syncErrors, {
    "sync.invalid": false,
    "sync.not_found": true,
    "sync.inactive": true,
    "sync.service_off": true,
    "sync.org_blocked": true,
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
    "brain.memory_reused": true,
    "brain.audience_not_yours": true,
    "brain.share_reused": true,
    "brain.share_taken_back": true,
  }),
  ...personCodes(brainErrors, {
    "brain.invalid": false,
    "brain.forget_missing": true,
    "brain.work_not_found": true,
    "brain.spaces_changed": true,
    "brain.opportunity_changed": true,
    "brain.outcome_changed": true,
  }),
  ...personCodes(skillErrors, {
    "skills.invalid": false,
    "skills.not_found": true,
    "skills.name_erased": true,
    "skills.not_in_team": true,
    "skills.name_taken": true,
    "skills.lookup_unfit": true,
    "skills.lookup_loose": true,
  }),
  ...personCodes(waitingErrors, {
    "waiting.invalid_verdict": false,
    "waiting.invalid_item": true,
    "waiting.invalid_snooze": true,
    "waiting.not_dismissible": true,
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
    "request.timeout": true,
    // The rest are said where they show (guest sign-in), or never reach a person.
    "request.rate_limited": false,
    "request.too_deep": false,
    "request.too_large": false,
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
    "interview.not_found": true,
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
    "interview.ended": true,
    "interview.no_address": true,
    "interview.no_mail": true,
    "interview.voice_elsewhere": true,
    "interview.voice_busy": true,
    "interview.voice_closing": true,
    "interview.voice_spent": true,
    "interview.voice_not_started": true,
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
    "package.unsupported_source": false,
    "package.unresolvable": true,
    "package.conflict": true,
    "package.quota": true,
    "package.refused": true,
    "package.scan_overdue": true,
  }),
];

/** The codes of company settings, the setup and the interview that a person or an admin reads. */
const settingsCodes: [string, string][] = [
  ...personCodes(memberErrors, {
    "member.not_found": true,
    "member.self": true,
    "member.connections_pending": true,
    "member.role_invalid": false,
    "member.name_invalid": true,
    // The page sends only the backgrounds it offers.
    "member.backdrop_invalid": false,
    "member.role_changed": true,
    "member.last_admin": true,
    "member.invite_email": true,
    "member.invite_member": true,
    "member.invite_removed": true,
    "member.invite_pending": true,
    "member.guest_email": true,
    "member.guest_refused": true,
    "member.guest_no_mail": true,
    "member.invitation_not_found": true,
    "member.erase_not_removed": true,
    "member.invalid": false,
    "member.erase_name_mismatch": true,
    "member.release_erasing": true,
  }),
  ...personCodes(directoryErrors, {
    "directory.not_found": true,
    "directory.not_connected": true,
    "directory.inactive": true,
    "directory.cursor_invalid": false,
    "directory.throttled": true,
    "directory.provider_failed": true,
    "directory.other_tenant": true,
    "directory.too_large": true,
    "directory.invalid": false,
    // A daily read's outcome: Settings › Members and roles says it in
    // words of its own (directory-reads.tsx).
    "directory.read_too_long": false,
    "directory.read_failed": false,
    "directory.not_admin": true,
    "directory.deleted_refused": false,
    "directory.deleted_unsupported": false,
    // The directory's groups have no screen yet; the domain lookup is
    // Grasp's staff's, in the admin.
    "directory.group_gone": false,
    "directory.group_refused": false,
    "directory.groups_not_granted": false,
    "directory.group_not_mappable": false,
    "directory.team_not_found": false,
    "directory.unknown_domain": false,
  }),
  ...personCodes(teammateErrors, {
    "teammate.credential_found": true,
    "teammate.mailbox_unavailable": true,
    "teammate.send_refused": true,
    "teammate.send_unknown": true,
    "teammate.copied_by_other": true,
    "teammate.not_copied": true,
    "teammate.file_limit": true,
    "teammate.excluded": true,
    "teammate.invalid": true,
    "teammate.address_refused": true,
    "teammate.member_contact": true,
    "teammate.no_owner": true,
    "teammate.not_found": true,
    "teammate.forbidden": true,
    "teammate.conflict": true,
    "teammate.paused": true,
    "teammate.outside_off": true,
    "teammate.fact_limit": true,
    "teammate.routine_limit": true,
    "teammate.routine_changed": true,
    "teammate.changed": true,
    "teammate.unavailable": true,
  }),
  ...personCodes(orgSettingsErrors, {
    "org_settings.member_teammates_invalid": true,
    "org_settings.staff_access_invalid": false,
    // Only Grasp's admin is told it, which says it in a line of its own.
    "org_settings.staff_access_off": false,
    "org_settings.billing_invalid": true,
  }),
  ...personCodes(organizationErrors, {
    "organization.name_invalid": true,
    "organization.time_zone_invalid": true,
    "organization.logo_invalid": true,
    "organization.logo_too_large": true,
    "organization.logo_too_wide": true,
    "organization.changes_invalid": false,
  }),
  ...personCodes(aiProviderErrors, {
    "ai_provider.invalid": false,
    "ai_provider.endpoint_refused": true,
    "ai_provider.not_connected": true,
    "ai_provider.model_unavailable": true,
    "ai_provider.grasp_unavailable": true,
    "ai_provider.vault_unavailable": true,
    "ai_provider.failed": true,
    "ai_provider.key_refused": true,
    "ai_provider.check_unavailable": true,
    "ai_provider.key_other_provider": true,
    "ai_provider.key_changed": true,
    "ai_provider.model_setup_failed": true,
  }),
  // Connect's answers to core, which core says as `ai_provider.*`.
  ...personCodes(aiKeyErrors, {
    "ai_key.invalid": false,
    "ai_key.endpoint_refused": false,
    "ai_key.vault_unavailable": false,
    "ai_key.failed": false,
    "ai_key.refused": false,
    "ai_key.check_unavailable": false,
    "ai_key.other_provider": false,
    "ai_key.changed": false,
  }),
  ...personCodes(auditErrors, {
    "audit.invalid": false,
    "audit.export_too_large": true,
    "audit.export_interrupted": true,
    "audit.archive_unreadable": true,
  }),
  ...personCodes(auditOutboxErrors, { "audit.outbox_full": true }),
  // The rest are the sending system's, in its delivery's answer.
  ...personCodes(eventSourceErrors, {
    "webhook.signature_invalid": false,
    "webhook.body_invalid": false,
    "webhook.delivery_conflict": false,
    "webhook.busy": false,
    "webhook.source_invalid": true,
    "webhook.source_unavailable": true,
    "webhook.delivery_unavailable": true,
    "webhook.page_invalid": false,
    "webhook.test_invalid": true,
  }),
  ...personCodes(documentErrors, {
    "document.old_format": true,
    "document.slides": true,
    "document.unsupported": true,
    "document.too_large": true,
    "document.empty": true,
    "document.too_complex": true,
    "document.not_read": true,
    "document.not_found": true,
    "document.invalid": false,
  }),
  // No screen reads an HR platform any more.
  ...personCodes(hrErrors, {
    "hr.not_found": false,
    "hr.not_connected": false,
    "hr.refused": false,
    "hr.inactive": false,
    "hr.throttled": false,
    "hr.provider_failed": false,
    "hr.too_large": false,
    "hr.invalid": false,
  }),
  ...personCodes(placeErrors, {
    "place.not_found": true,
    "place.not_connected": true,
    "place.inactive": true,
    "place.no_item": true,
    "place.not_a_file": true,
    "place.too_large": true,
    "place.cursor_invalid": false,
    "place.throttled": true,
    "place.provider_failed": true,
    "place.other_tenant": true,
    "place.invalid": false,
  }),
  ...personCodes(onboardingErrors, {
    "onboarding.invalid": false,
    "onboarding.no_link": false,
    "onboarding.no_work": false,
    "onboarding.no_address": false,
    "onboarding.reminder_not_owed": false,
    "onboarding.nothing_to_draw": false,
    "onboarding.agreements_kept": false,
    "onboarding.interviews_kept": false,
    "onboarding.flow_unreadable": false,
    // The setup says these in words of its own (forget-kickoff.tsx,
    // forget-teams.tsx).
    "onboarding.kickoff_unfinished": false,
    "onboarding.teams_unfinished": false,
    "onboarding.no_roster": true,
    "onboarding.past": true,
    "onboarding.not_found": true,
    "onboarding.no_team": true,
    "onboarding.not_now": true,
    "onboarding.no_failed_mail": true,
    "onboarding.nudged_today": true,
    "onboarding.nobody_to_nudge": true,
    "onboarding.no_mail": true,
    "onboarding.no_difference": true,
  }),
  ...personCodes(speechErrors, {
    "speech.invalid": false,
    "speech.limited": true,
    "speech.busy": true,
    "speech.unavailable": true,
    "speech.failed": true,
  }),
  ...personCodes(transcriptionErrors, {
    "transcription.invalid": false,
    "transcription.limited": true,
    "transcription.busy": true,
    "transcription.expired": true,
    "transcription.unavailable": true,
    "transcription.failed": true,
  }),
  ...personCodes(hearErrors, {
    "hear.invalid": false,
    "hear.limited": true,
    "hear.busy": true,
    "hear.unavailable": true,
    "hear.failed": true,
  }),
  ...personCodes(homePreferencesErrors, {
    "home.invalid_preferences": true,
    "home.connection_not_accessible": true,
    "home.preferences_changed": true,
    "home.preferences_not_kept": true,
    // Home's preferences open empty on it, and say so in their own line.
    "home.preferences_unreadable": false,
    "home.brief_running": true,
    "home.brief_failed": true,
    "home.rules_limit_reached": true,
    "home.mute_not_supported": true,
    "home.prepare_failed": true,
    "home.placeholder_left": true,
    "home.attachment_missing": true,
    "home.attachment_limit": true,
    "home.invalid_attachment": true,
    "home.invalid_rewrite": true,
    "home.rewrite_failed": true,
    "home.invalid_reply": true,
    "home.invalid_recipients": true,
    "home.recipient_not_allowed": true,
    "home.sender_required": true,
    "home.files_in_mailbox": true,
    "home.mail_gone": true,
    "home.thread_moved": true,
    "home.slot_taken": true,
    "home.calendar_unread": true,
    "home.times_changed": true,
    "home.app_off": true,
    "home.sending_off": true,
    "home.send_failed": true,
    "home.send_unknown": true,
    "home.follow_up_failed": true,
  }),
  ...personCodes(internalErrors, { "internal.unexpected": true }),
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

  it("names the built-in that takes new accounts for a superseded connector", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    expect(
      failureText(
        connectionErrors.create("connection.connector_exists", {
          connector: "lemlist",
          name: "Lemlist",
        })
      )
    ).toBe(
      "Gebruik de ingebouwde connector voor Lemlist om een nieuw account te koppelen."
    );
  });

  it("says who can wake a paused teammate: the reader, its owner by name, or its owner where core names nobody", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    expect(
      [
        teammateErrors.create("teammate.paused", { canWake: true }),
        teammateErrors.create("teammate.paused", { ownerName: "Ann" }),
        teammateErrors.create("teammate.paused"),
      ].map((error) => failureText(error))
    ).toStrictEqual([
      "Deze Soul staat op pauze. Maak die eerst wakker.",
      "Deze Soul staat op pauze. Ann kan die wakker maken.",
      "Deze Soul staat op pauze. De eigenaar kan die wakker maken.",
    ]);
  });

  it("names the version that prevents erasure and explains permanent retention", () => {
    const blocked = [true, false].map((revoked) =>
      failureText({
        code: "data.store_bound",
        details: { version: 3, revoked },
      })
    );
    expect(blocked).toStrictEqual([
      "Grasp keeps revoked App version 3 for audit. Its data can’t be erased.",
      "App version 3 still needs this data. Check for a hold before trying again.",
    ]);
  });

  it("tells the person how to fix an edit refused in their chat", () => {
    expect([
      codeText("connect.invalid", "", "own"),
      codeText("connect.input_too_large", "", "own"),
    ]).toStrictEqual([
      "Grasp couldn't use that input. Check your changes and try again.",
      "That text is too long to send. Shorten it and try again.",
    ]);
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

  it('says a person no longer a member to them as "you", and to anyone else as the person it runs for', () => {
    const gone = refusal(
      "permission.person_inactive",
      "The person this runs for no longer has access to Grasp."
    );

    expect([failureText(gone, "own"), failureText(gone)]).toStrictEqual([
      "You no longer have access to Grasp. Reference: r-1",
      "The person this runs for no longer has access to Grasp. Reference: r-1",
    ]);
  });

  it("says in English exactly what core says, for every code of these areas a person reads", () => {
    i18n.loadAndActivate({ locale: "en", messages: englishCatalog });
    const models = Object.keys(modelCodes).flatMap(
      (code): [string, string][] => {
        const known = modelErrors.codeOf({ code });
        return known === undefined
          ? []
          : [[known, modelErrors.create(known).message]];
      }
    );
    // A limit both sides take from one constant (`upload.too_large`'s
    // `uploadMaxBytes`) is compared as each says it, filled in.
    const drifted = [...models, ...areaCodes, ...settingsCodes].flatMap(
      ([code, core]) => {
        const said = codeText(code, "");
        return said === core ? [] : [{ code, said, core }];
      }
    );

    expect(drifted).toStrictEqual([]);
  });

  it("translates permission.unavailable into plain generic words explaining how to fix it", () => {
    i18n.loadAndActivate({ locale: "en", messages: englishCatalog });
    const en = codeText("permission.unavailable", "");
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const nl = codeText("permission.unavailable", "");

    expect({
      en,
      translated: nl !== "" && nl !== en,
    }).toStrictEqual({
      en: "This app can't reach something it needs yet. Someone who builds it can fix this in its settings.",
      translated: true,
    });
  });

  it("has words of its own, translated, for every code of company settings, the setup and the interview that a person or an admin reads", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const untranslated = settingsCodes.flatMap(([code, english]) => {
      const said = codeText(code, "");
      return said === "" || said === english ? [code] : [];
    });

    expect(untranslated).toStrictEqual([]);
  });
});
