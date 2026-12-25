import {
  chatFileMaxBytes,
  chatFilesMax,
  chatFilesPerQuestionMax,
  chatPictureMaxBytes,
  chatPictureMaxPixels,
} from "@grasp-os/shared/chat";
import {
  connectorExistsSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import {
  internalErrors,
  requestIdOf,
  withReference,
} from "@grasp-os/shared/errors";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import {
  serviceOutputMaxUnits,
  serviceWordsOf,
} from "@grasp-os/shared/service-words";
import {
  appDataExportMaxRecords,
  cascadeJobMaxRecords,
} from "@grasp-os/shared/store-limits";
import { uploadMaxBytes } from "@grasp-os/shared/uploads";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What a person reads when core refuses with a code: the page's words for
// it, in every locale, keyed by the code. Core's own message stays
// English, for the API and the agent, and is what a code with no words
// here shows. Each says what happened and what the person can do. Only
// limits are imported, from modules every page loads anyway (the chat's
// is on every page), never the store or App data modules.

/** The most records one export of a table holds. */
const exportMax = appDataExportMaxRecords;
/** The largest file an App takes, in MB. */
const filesPerReply = attachmentLimits.files;
const replyMiB = attachmentLimits.totalBytes / 1024 / 1024;
const fileMax = platformLimits.appFileBytes / 1024 / 1024;
/** The most linked records one deletion takes with it. */
const linkedMax = cascadeJobMaxRecords;
/** The most AI requests one workflow run makes. */
const aiRequestsMax = platformLimits.lineageModelRequests;
/** The largest file a chat or an agent takes, in MB. */
const chatFileMax = chatFileMaxBytes / 1024 / 1024;
/** The largest picture a chat takes, in MB, and in pixels on a side. */
const pictureMax = chatPictureMaxBytes / 1024 / 1024;
const picturePixels = chatPictureMaxPixels;
/** The most files one message carries, and one chat keeps. */
const filesPerMessage = chatFilesPerQuestionMax;
const filesPerChat = chatFilesMax;
/** The largest file the Brain takes, in MB. */
const uploadMax = uploadMaxBytes / 1024 / 1024;

export const appUnreadable = msg`Grasp can’t verify access to this App’s data. Try again or ask the owner for help. Owners and admins can open Settings from the Apps list.`;

const words: Readonly<Record<string, MessageDescriptor>> = {
  "binding.invalid": msg`This can't be used here. Choose another option, and check that it has the access it needs.`,
  "binding.not_found": msg`This approval no longer exists. Reload the page.`,
  "binding.undeclared": msg`The version reviewed no longer asks for this. Reload the page.`,
  "binding.model_too_small": msg`This AI model can't write answers as long as this App needs. Choose another model.`,
  "binding.conflict": msg`Someone else changed this at the same time. Reload the page, then try again.`,
  "permission.brain_write_reach": msg`This App can't write to the Brain: it may hold data that not everyone in the company may see, or that came from people outside the company, and everyone in the company reads the Brain. To write to the Brain, use an App that holds neither.`,
  "app_data.no_table": msg`This table is no longer in the App. Reload the page.`,
  "app_data.export_too_large": msg`This table has too many records to export. One export holds up to ${exportMax} records.`,
  "app_data.access_changed": msg`Your access changed while this was running. Try again.`,
  "link.invalid": msg`This link can't be opened.`,
  "link.not_allowed": msg`This App isn't allowed to open links to this site.`,
  "link.asking_paused": msg`Another link is waiting for your answer, or you just turned one down. Try again in a moment.`,
  "link.confirmation_required": msg`Confirm the link to open it.`,
  "dependency.not_found": msg`This request no longer exists. Reload the page.`,
  "dependency.forbidden": msg`Only someone who builds this App can decide on this.`,
  "dependency.stale": msg`This request changed since you opened it. Reload the page, then decide.`,
  "dependency.approval_required": msg`This App uses code packages nobody has approved yet. Someone who builds the App can approve them in the chat.`,
  "dependency.malware": msg`One of these code packages is known to be harmful, so Grasp blocks it. Ask Grasp in the chat to build this without it.`,
  "dependency.revoked": msg`A code package this App uses was found to be harmful and is now blocked. Ask Grasp in the chat to replace it.`,
  "version.build_failed": msg`This App has errors, so it can't be published. Ask Grasp in the chat to fix them.`,
  "version.inspection_failed": msg`This App has errors, so it can't be published. Ask Grasp in the chat to fix them.`,
  "version.invalid_manifest": msg`This App has errors, so it can't be published. Ask Grasp in the chat to fix them.`,
  "version.store_unbound": msg`This App's data isn't set up, so it can't be published. Contact Grasp support.`,
  "version.seal_busy": msg`Publishing took too long and didn't finish. Publish again.`,
  "version.seal_slow": msg`Your changes are still being prepared. Publish again in a moment.`,
  "version.seal_conflict": msg`Someone else published at the same time. Reload the page, then publish again.`,
  "version.not_sealed": msg`This version of the App can't be opened. Someone who builds the App can publish it again.`,
  "version.unpublished": msg`This version of the App is no longer available. Someone who builds the App can publish it again.`,
  "version.export_too_large": msg`This App and its workflows are too large to export in one file.`,
  "version.export_secret_found": msg`This App holds what looks like a password or key, so it can't be exported. Ask Grasp in the chat to remove it, then publish and export again.`,
  "version.outdated": msg`This has to be published again after a Grasp update. Someone who builds it can do that.`,
  "version.manifest_corrupt": msg`This version of the App is damaged and can't be opened. Contact Grasp support.`,
  "version.artifact_corrupt": msg`This version of the App is damaged and can't be opened. Contact Grasp support.`,
  "version.revoked": msg`This version of the App was turned off. Someone who builds it can publish another version.`,
  "version.content_revoked": msg`This has the same changes as a version that was turned off, so it can't be published. Ask Grasp in the chat to change it.`,
  "version.functions_in_use": msg`This change would break workflows that use this App. Ask Grasp in the chat to keep what they need.`,
  "version.tests_failed": msg`The App's tests fail, so it wasn't published. Ask Grasp in the chat to fix them.`,
  "version.tests_unavailable": msg`Grasp can't run this App's tests yet, so it wasn't published. Contact Grasp support.`,
  "version.invalid_migration": msg`A change to the App's data has an error, so it wasn't published. Ask Grasp in the chat to fix it.`,
  "version.migration_fixtures_failed": msg`A change to the App's existing data failed its check, so it wasn't published. Ask Grasp in the chat to fix it.`,
  "permission.not_found": msg`This request no longer exists. Reload the page.`,
  "permission.not_requested": msg`Someone already answered this request.`,
  "permission.unavailable": msg`This app can't reach something it needs yet. Someone who builds it can fix this in its settings.`,
  "draft.conflict": msg`Someone else changed this at the same time. Check the changes, then try again.`,
  "draft.empty": msg`There are no changes to publish.`,
  "draft.checkpoint_not_found": msg`This earlier version is no longer available.`,
  "file.not_found": msg`This file no longer exists, or it isn't shared with you.`,
  "file.not_readable": msg`Try a smaller PDF with selectable text, or use a text, CSV, Markdown or JSON file.`,
  "file.read_busy": msg`Grasp couldn't read this file just now. Try again in a moment.`,
  "file.unavailable": msg`This App keeps no records, so it keeps no files.`,
  "file.operation_denied": msg`This App isn't allowed to do that with this file.`,
  "file.invalid": msg`This App can't take this file.`,
  "file.too_large": msg`This file is larger than ${fileMax} MB. Choose a smaller file.`,
  "file.content_mismatch": msg`This file seems damaged, or isn't the type its name says. Check it and upload it again.`,
  "file.incomplete": msg`This file hasn't finished uploading yet.`,
  "file.upload_active": msg`Another upload is still running. Wait for it to finish, or cancel it.`,
  "file.quota_exceeded": msg`There's no more room for files here. Delete files you no longer need.`,
  "file.referenced": msg`This file is still used in a record. Remove it from the record first.`,
  "file.gesture_required": msg`A file is downloaded only when you ask for it, with a click.`,
  "app.not_found": msg`This App no longer exists, or it isn't shared with you.`,
  "app.member_invalid": msg`This App can't be shared with this person.`,
  "app.responsible_invalid": msg`Choose someone in your company who can open this App.`,
  "app.audience_invalid": msg`An App can only be shared with a person or a team in your company.`,
  "app.integrations_full": msg`This App already has the most connectors it can have. Remove one to add another.`,
  "app.share_unreadable": msg`This App uses data this person isn't allowed to see, such as someone else's mailbox, so it can't be shared with them.`,
  "app.guest_sources": msg`This App reads company data, from a connection or the Brain, so it can't be shared with a guest.`,
  "app.guest_outside": msg`This App keeps what people outside the company send it, through an email address or a webhook, so it can't be shared with a guest. It can still be shared with people in the company.`,
  "app.unreadable": appUnreadable,
  "app.blueprint_not_found": msg`This blueprint no longer exists.`,
  "app.version_not_found": msg`This version of the App no longer exists.`,
  "app.too_large": msg`This App would be too large. Ask Grasp in the chat to make it smaller.`,
  "app.not_running": msg`This App hasn't been published yet.`,
  "app.link_taken": msg`Another App already uses this link. Choose another.`,
  "app.invalid_link": msg`This link can't be used. Use lowercase letters, digits and single dashes, up to 48 characters.`,
  "app.publish_unfinished": msg`Your changes were only partly published. Publish again to finish.`,
  "app.erase_name_mismatch": msg`Type the removed App's name exactly to erase its data.`,
  "app.remove_forbidden": msg`Only the App's owner or an admin can remove this App.`,
  "app.stops_pending": msg`This App is still shutting down after it was archived. Try restoring it again in a few minutes.`,
  "app.failed": msg`This App ran into a problem. Try again, and if it keeps happening, tell the person who built it.`,
  "app.answer_invalid": msg`This App ran into a problem. Tell the person who built it.`,
  "app.draft_failed": msg`The changes don't pass their checks yet. Ask Grasp in the chat to fix them, then publish.`,
  "app.archived": msg`This App is archived. Someone who builds it can restore it.`,
  "app.preview_outdated": msg`The App changed since this preview opened. Reload the page.`,
  "app.picture_invalid": msg`Choose a PNG, JPEG or WebP image of up to 2 MB and 4000 pixels on each side.`,
  "app.preview_side_effect": msg`Draft sends and changes nothing. This part only works on Live.`,
  "app.preview_no_sample": msg`This part only works on Live. Draft has no made-up data for it.`,
  "webhook.not_found": msg`This webhook no longer exists.`,
  "webhook.full": msg`This App already has the most webhooks it can have. Remove one to add another.`,
  "page.not_found": msg`This page doesn't exist in the App.`,
  "page.build_failed": msg`This App's pages have errors. Ask Grasp in the chat to fix them.`,
  "page.build_slow": msg`The App's pages are still being prepared. Try again in a moment.`,
  "page.too_many_subscriptions": msg`Too many Apps are open in this tab. Close some, then try again.`,
  "page.too_many_queries": msg`You have too many App pages open. Close some, then try again.`,
  "page.answer_too_large": msg`This App tried to show more data than fits on one page. Tell the person who built it.`,
  "page.unreviewed": msg`This version of the App isn't approved to use its data yet.`,
  "page.revoked": msg`This version of the App was turned off.`,
  "page.review_outdated": msg`This App changed since you opened it. Reload the page.`,
  "page.access_changed": msg`Your access to this App changed, so what it shows is being updated.`,
  "data.conflict": msg`This record was deleted, or you aren't allowed to change it. Reload the page.`,
  "data.access_denied": msg`You don't have access to this data.`,
  "data.write_denied": msg`You aren't allowed to change this data.`,
  "data.reads_changed": msg`Someone changed this data at the same time. Try again.`,
  "data.cursor_expired": msg`This list changed. Go back to the first page.`,
  "data.referenced": msg`This record is used by other records, so it can't be deleted. Remove those links first.`,
  "data.reference_invalid": msg`This links to a record that no longer exists or that you can't see. Choose another.`,
  "data.cascade_limit": msg`Deleting this would also delete more than ${linkedMax} linked records. Delete some of those first.`,
  "data.deleting": msg`This record is being deleted, so it can't be changed.`,
  "data.store_bound": msg`A saved App version still needs this data. Check whether the version is on hold or was revoked.`,
  "data.store_closing": msg`This data is already being deleted.`,
  "data.store_in_use": msg`This data can't be deleted yet. Try again later.`,
  "migration.required": msg`This change to the App's data needs existing records to be updated first. Ask Grasp in the chat to handle it, then publish.`,
  "migration.busy": msg`The App's data changed while it was being published. Publish again in a moment.`,
  "migration.invalid": msg`A change to the App's data has an error, so it wasn't published. Ask Grasp in the chat to fix it.`,
  "migration.failed": msg`Updating the App's existing data failed, so nothing was published. Ask Grasp in the chat to fix it, then publish again.`,
  "migration.not_current": msg`An earlier publish didn't finish. Publish your changes again to finish it.`,
  "query.concurrent_change": msg`The data changed while it was loading. Try again.`,
  "package.not_found": msg`This code package doesn't exist. Ask Grasp in the chat to use another.`,
  "package.registry_unavailable": msg`The code package library can't be reached right now. Try again in a minute.`,
  "package.too_large": msg`This code package is too large for Grasp.`,
  "package.malware_unchecked": msg`Grasp couldn't check these code packages for harmful code just now. Try again in a minute.`,
  "package.unresolvable": msg`No version of a code package fits and is at least three days old. Ask Grasp in the chat to use another, or try again later.`,
  "package.conflict": msg`These code packages need versions that can't work together. Ask Grasp in the chat to pick versions that do.`,
  "package.quota": msg`These code packages are too large together.`,
  "package.refused": msg`The code packages couldn't be set up. Ask Grasp in the chat to try another way.`,
  "package.scan_overdue": msg`Grasp's safety check for code packages is behind, so nothing can be added right now. Try again later.`,
  "function.deadline_exceeded": msg`This took too long and was stopped. Some changes may already be saved.`,
  "function.cancelled": msg`This was cancelled before it finished. Changes made before then are kept.`,
  "function.outcome_unknown": msg`This stopped before finishing, so Grasp can't tell whether it worked. Check before you try again.`,
  "function.stream_limit": msg`You have too many tasks running in this App. Wait for one to finish, or cancel one.`,
  "function.action_limit": msg`You have too many tasks running in this App. Wait for one to finish.`,
  "function.access_changed": msg`Your access to this App changed while this was running. Try again.`,
  "function.cpu_exceeded": msg`This App needed too much computing power and was stopped. Tell the person who built it.`,
  "function.memory_exceeded": msg`This App needed too much computing power and was stopped. Tell the person who built it.`,
  "function.sandbox_busy": msg`This App is busy. Try again in a moment.`,
  "function.sandbox_unavailable": msg`This App can't run right now. Try again in a few minutes.`,
  "function.sandbox_lost": msg`This App stopped responding, so Grasp can't tell whether the change was made. Check before you try again.`,
  "mutation.concurrent_change": msg`Someone changed this data at the same time. Try again.`,
  "workflow.app_version_binding_unavailable": msg`This App uses a workflow that was deleted or that you can't access. Ask Grasp in the chat to connect the App to a workflow again, then publish.`,
  "workflow.run_unavailable": msg`This run no longer exists.`,
  "workflow.run_details_removed": msg`This run ended too long ago, so its details are no longer kept.`,
  "workflow.control_conflict": msg`This run is already being paused, resumed or stopped. Wait a moment, then try again.`,
  "workflow.control_refused": msg`This run has already ended.`,
  "workflow.too_many_steps": msg`This run stopped because it reached the most steps one run may take. Ask Grasp in the chat to split the work into smaller runs.`,
  "workflow.too_many_attempts": msg`This step failed too many times, so the run stopped.`,
  "workflow.lineage_limit": msg`This run stopped because it reached one of Grasp's limits for a single run, such as how long it may run. Ask Grasp in the chat to split the work.`,
  "workflow.between_steps_limit": msg`This workflow has a problem in its code and was stopped. Ask Grasp in the chat to fix it.`,
  "workflow.lineage_busy": msg`This run is still busy with earlier steps. Try again when they finish.`,
  "workflow.queued": msg`Too many other workflow steps are running. This step runs as soon as one finishes.`,
  "workflow.queue_timeout": msg`This step waited too long because too many other workflow steps were running, so it stopped. Try again later.`,
  "workflow.step_failed": msg`A step of this workflow failed.`,
  "workflow.run_failed": msg`This run failed.`,
  "decision.not_found": msg`This decision no longer exists.`,
  "decision.forbidden": msg`You aren't one of the people asked to answer this.`,
  "decision.closed": msg`This no longer needs an answer: someone answered it, it expired, or the run ended.`,
  "decision.withheld": msg`Grasp can't show what this asks, so you can only reject it.`,
  "decision.asking_paused": msg`You can't confirm an answer right now. Reload the page to answer again.`,
  "workflow.name_taken": msg`Another workflow has this name, or a deleted workflow still holds it. Choose another name.`,
  "workflow.name_unreleasable": msg`Only a deleted workflow's name can be freed up.`,
  "workflow.name_pinned": msg`This name is still used by another workflow, a trigger, an App or a run that hasn't ended. You can free it up once nothing uses it.`,
  "workflow.name_busy": msg`Something kept changing while the name was being freed up. Try again in a moment.`,
  "workflow.definition_invalid": msg`This workflow has errors. Ask Grasp in the chat to fix them, then publish.`,
  "workflow.version_not_found": msg`This version of the workflow no longer exists.`,
  "workflow.version_not_live": msg`Only the published version of a workflow can be started.`,
  "workflow.resource_bound": msg`This workflow can't be deleted: another workflow or a trigger still uses it.`,
  "workflow.resource_limit": msg`You've created the most workflows one person can, deleted ones included.`,
  "workflow.version_corrupt": msg`This version of the workflow is damaged and can't be used. Contact Grasp support.`,
  "workflow.build_failed": msg`This workflow couldn't be prepared, so it wasn't published. Contact Grasp support.`,
  "workflow.build_slow": msg`Publishing took too long and didn't finish. Publish again in a moment.`,
  "workflow.output_invalid": msg`This run failed because the workflow gave a result in the wrong form. Ask Grasp in the chat to fix the workflow.`,
  "workflow.task_data_invalid": msg`This run failed because a step got or gave data in the wrong form. Ask Grasp in the chat to fix the workflow.`,
  "workflow.arguments_too_deep": msg`This run failed because a step's input is too complex. Ask Grasp in the chat to fix the workflow.`,
  "workflow.branch_cancelled": msg`Skipped: another path of the workflow finished first.`,
  "workflow.collection_invalid": msg`This run failed because a step got more than 1,000 items, or something that isn't a list. Ask Grasp in the chat to fix the workflow.`,
  "workflow.loop_limit": msg`This run visited too many items across its loops. Ask Grasp in the chat to split the work into smaller runs.`,
  "workflow.decision_unavailable": msg`This decision no longer exists, or you can't see it.`,
  "workflow.run_limit": msg`Too many runs of this workflow are already going for this person. Wait for one to finish, or stop one.`,
  "workflow.event_unconsented": msg`This run can't wait for events of a personal connection until its owner approves this workflow's use of it. Ask the connection's owner to approve it.`,
  "workflow.event_unheard": msg`This run can't wait for that event: Grasp already listens for as many events as it can. Ask an admin to remove triggers or approvals nobody uses, then run it again.`,
  "workflow.event_timeout": msg`This run stopped because what it was waiting for didn't arrive in time.`,
  "workflow.run_paused": msg`This run is paused. Resume it to continue.`,
  "workflow.run_format_unsupported": msg`This run was stopped by a Grasp update. Start the workflow again.`,
  "workflow.start_unconfirmed": msg`The workflow didn't start, so nothing was done. Start it again.`,
  "workflow.start_invalid": msg`The workflow can't start with this input. Check what you entered and try again.`,
  "workflow.start_held_gone": msg`This start is no longer waiting for you: it was confirmed, declined or expired.`,
  "workflow.start_held_changed": msg`What this would send has changed since you saw it. Look at it again, then confirm.`,
  "workflow.share_unreadable": msg`This workflow uses data some recipients can't access. Choose people with access to all its sources.`,
  "workflow.start_denied": msg`You can't start this workflow. Check your access to the workflow, its teams and its connected accounts.`,
  "workflow.trigger_unavailable": msg`This trigger no longer exists or is turned off.`,
  "workflow.trigger_limit": msg`You've reached the most active triggers you can have. Delete one first.`,
  "workflow.binding_unapproved": msg`This workflow can't start until an admin approves what it uses. Ask an admin to approve it under the workflow's Settings › What it may use.`,
  "workflow.params_invalid": msg`The workflow doesn't accept these settings. Check them and try again.`,
  "workflow.params_conflict": msg`Someone else changed these settings since you opened them. Reload the page, then try again.`,
  "workflow.state_too_large": msg`This run failed because the workflow keeps too much between runs. Reset what it keeps under the workflow's Settings › What it asks for, or ask Grasp in the chat to fix it.`,
  "workflow.state_unchecked": msg`The run didn't start because Grasp couldn't check what the workflow keeps between runs. Try again in a moment.`,
  "workflow.app_binding_contract_changed": msg`This change would break an App that uses this workflow. Ask Grasp in the chat to keep what the App needs.`,
  "workflow.call_denied": msg`This run stopped because it no longer has access to something it uses.`,
  "workflow.call_invalid": msg`This run failed because a step doesn't match the App or service it calls. Ask Grasp in the chat to fix the workflow.`,
  "workflow.action_unavailable": msg`This action can't be used in a workflow now. Check that its app is still connected, or choose another action.`,
  "workflow.app_function_unavailable": msg`This run couldn't use the App it calls: the App isn't published, no longer has what the workflow uses, or the person it runs for can't open it.`,
  "workflow.teammate_unavailable": msg`This run couldn't ask its Soul: it was deleted, or nobody checks its work now. Choose another Soul in the workflow.`,
  "workflow.teammate_no_person": msg`This run works for someone who can't give a Soul work. Have a colleague start the workflow, or set up what starts it again.`,
  "workflow.teammate_may_not_read": msg`The people who check this Soul's drafts may not see what this workflow read. Choose a Soul of somebody who may.`,
  "workflow.app_call_failed": msg`This run failed because the App it uses ran into a problem.`,
  "workflow.decision_timed_out": msg`Nobody answered in time, so the run stopped.`,
  "workflow.model_call_limit": msg`This run stopped because it reached the limit of ${aiRequestsMax} AI requests per run.`,
  "workflow.paused": msg`This workflow is paused, so it doesn't start new runs. Someone who builds it can resume it.`,
  "workflow.candidate_unfixtured": msg`This test run needs a sample answer for every App or service it calls. Add the missing ones, then start it again.`,
  "workflow.test_unfixtured": msg`This App test needs a sample answer for every AI call. Ask Grasp in the chat to add them.`,
  "workflow.candidate_unavailable": msg`This test run no longer exists, or you can't see it.`,
  "workflow.candidate_limit": msg`You have too many test runs of this workflow going. Wait for one to finish, or stop one.`,
  "workflow.candidate_time_limit": msg`This test run took too long, so it stopped. Shorten what it waits for, then test again.`,
  "workflow.candidate_wait_limit": msg`This test run would wait too long, so it stopped. Shorten the wait, then test again.`,
  "workflow.item_test_empty": msg`None of your recent runs of this workflow can be tested again: their details or input are no longer kept.`,
  "workflow.item_test_unavailable": msg`This test no longer exists, or you can't see it.`,
  "workflow.failed_after_effect": msg`The step did its work, then failed. What it already did stays done.`,
  "workflow.raised": msg`The workflow stopped with an error of its own.`,
  "agent.chat_not_found": msg`This chat no longer exists.`,
  "agent.held_call_not_found": msg`This is no longer waiting for you: it was already answered, or it expired.`,
  "agent.held_asked_before_update": msg`Grasp was updated after this was asked, so it can't be done. Ask for it again.`,
  "agent.held_call_failed": msg`The App ran into a problem with this change, so it may not have been made. Check the App.`,
  "agent.held_not_cancelled": msg`The change that was waiting couldn't be cancelled. Try again.`,
  "agent.change_waiting": msg`A change is waiting for your OK. Decide on it first, then send your message again.`,
  "agent.unknown": msg`This agent no longer exists.`,
  "agent.document_unknown": msg`This document is no longer there. Reload the page.`,
  "agent.busy": msg`Grasp is still answering in this chat. Wait for it to finish, or stop it.`,
  "agent.payer_changed": msg`Your AI settings changed since Grasp started this answer. Finish or stop it, then send your message again.`,
  "agent.nothing_to_continue": msg`The last answer in this chat wasn't cut off, so there's nothing to continue.`,
  "agent.conversation_answering": msg`Stephen is still answering one of your conversations. Try again in a moment.`,
  "agent.delete_under_way": msg`Your conversations are being deleted. If any remain, try again in a moment.`,
  "agent.invalid_question": msg`This message couldn't be sent. Reload the page and send it again.`,
  "agent.invalid_title": msg`Give the chat a name of 1 to 200 characters.`,
  "agent.too_many_watches": msg`Too much is open on this page at once. Reload the page.`,
  "agent.chat_full": msg`This chat has become too long. Start a new chat to continue.`,
  "agent.file_unsupported": msg`This file type isn't supported. Try a document, spreadsheet or image.`,
  "agent.file_too_large": msg`This file is too large. A file can be up to ${chatFileMax} MB with up to 1 MB of text, and an image up to ${pictureMax} MB and ${picturePixels} pixels on each side.`,
  "agent.search_unavailable": msg`Searching your chats isn't available right now. Your chats are all still here.`,
  "agent.too_many_files": msg`A message can carry up to ${filesPerMessage} files, and a chat up to ${filesPerChat}. Start a new chat to attach more.`,
  "agent.file_busy": msg`The file's text couldn't be read just now. Attach it again in a moment.`,
  "agent.secret_not_found": msg`This request has expired or was already answered.`,
  "agent.secret_key_invalid": msg`Enter an API key of up to 4,096 printable ASCII characters without spaces.`,
  "agent.secret_login_invalid": msg`Enter a value of up to 1,024 characters in each sign-in field.`,
  "agent.secret_failed": msg`Grasp could not save these details. Check the fields and try again.`,
  "connection.secret_invalid": msg`These credentials are unavailable. Request them again.`,
  "agent.plan_not_found": msg`This plan is no longer here, or it was already built.`,
  "agent.plan_needs_connection": msg`This plan needs a connection that isn't set up yet. Connect it, then choose Build it.`,
  "agent.plan_outdated": msg`This isn't the plan to approve any more. Check the latest plan in the chat.`,
  "agent.plan_draft_moved": msg`The app changed since this plan was written. Check what changed, then approve the plan again.`,
  "agent.chat_about_other": msg`This chat is about something else. Start a new chat to ask about this.`,
  "agent.file_not_found": msg`This file is no longer attached. Attach it again.`,
  "agent.history_revoked": msg`This answer stopped because it used something you no longer have access to.`,
  "agent.history_unchecked": msg`Grasp couldn't check your access just now, so the answer stopped.`,
  "agent.turn_unchecked": msg`Grasp couldn't check your access just now, so the answer stopped.`,
  "agent.erasure_unchecked": msg`Grasp couldn't check this chat just now. Try again in a moment.`,
  "agent.turn_overdue": msg`This answer took too long, so it was stopped.`,
  "agent.turn_spent": msg`This ran by itself and cost $5 so far, so it was stopped.`,
  "agent.turn_lost": msg`Grasp couldn't reach this chat for a while, so the answer stopped.`,
  "agent.held_unheard": msg`Something went wrong, so the answer stopped.`,
  "instructions.too_large": msg`These instructions are too long. Shorten them.`,
  "instructions.changed": msg`Someone else saved these instructions since you opened them. Reload the page to see their version, then make your change.`,
  "permission.denied": msg`Grasp doesn't have access to do this, so nothing was done.`,
  "model.invalid_call": msg`The AI model couldn't take this request. If it keeps happening, contact Grasp support.`,
  "model.unconfigured": msg`Grasp AI isn't set up here yet. Check Settings › AI & spend.`,
  "home.invalid_preferences": msg`Check your topics and save again.`,
  "home.connection_not_accessible": msg`An app is no longer yours. Turn it off and save.`,
  "home.preferences_changed": msg`Changed in another window. Open them again.`,
  "home.preferences_not_kept": msg`Your choices weren't kept. Save them again.`,
  "home.brief_running": msg`Your brief is already being made. Wait a moment, then open Home again.`,
  "home.brief_failed": msg`Home couldn't make your brief this time. Try again in a minute.`,
  "home.rules_limit_reached": msg`You already have 20 topics to leave out. Remove one in Home preferences first.`,
  "home.mute_not_supported": msg`Only mail items can leave out similar ones.`,
  "home.prepare_failed": msg`The reply couldn't be prepared this time. Try again, or answer it in your mailbox.`,
  "home.placeholder_left": msg`Fill in all the details in [brackets] before sending your reply.`,
  "home.attachment_missing": msg`An attachment is no longer available. Remove it and attach it again.`,
  "home.attachment_limit": msg`Attach up to ${filesPerReply} files totalling ${replyMiB} MiB or less.`,
  "home.invalid_attachment": msg`Check the file name and format, then try again.`,
  "home.invalid_rewrite": msg`Check your reply and rewrite instructions, then try again.`,
  "home.rewrite_failed": msg`Grasp couldn’t rewrite this text safely. Try a different instruction.`,
  "home.invalid_reply": msg`Write your reply first, then send it.`,
  "home.invalid_recipients": msg`Check who your reply goes to: at least one in To, each a full address, each once.`,
  "home.recipient_not_allowed": msg`Your reply can only go to people in this conversation. Remove anyone else, or write to them from your mailbox.`,
  "home.sender_required": msg`A reply with files also goes to whoever wrote to you. Add them to To, or remove the files.`,
  "home.files_in_mailbox": msg`Grasp can’t add files here, as you wrote the last message yourself. Remove the files, or send it from your mailbox.`,
  "home.mail_gone": msg`This message is no longer available. Check your mailbox.`,
  "home.thread_moved": msg`This conversation changed since the reply was written. Look again before you answer.`,
  "home.slot_taken": msg`A time in your reply is no longer free in your calendar. Change it, or send it anyway.`,
  "home.calendar_unread": msg`Your calendar couldn't be checked for the times in your reply. Try again, or send it anyway.`,
  "home.times_changed": msg`You changed the times in this reply, so they weren't checked in your calendar. Check them yourself, then send it anyway.`,
  "home.app_off": msg`Home doesn't use this app any more. Turn it on in Home preferences, or do it in the app itself.`,
  "home.sending_off": msg`Your company hasn't turned on sending mail from Grasp.`,
  "home.send_failed": msg`Your reply wasn't sent. Try again in a minute.`,
  "home.send_unknown": msg`Your reply may have been sent. Check your sent mail, and answer from your mailbox if it isn't there.`,
  "home.follow_up_failed": msg`That may not have worked. Check in the app itself, and do it there if it's missing.`,
  "model.no_provider": msg`AI isn't set up for your company yet. An admin can set it up in Settings › AI & spend.`,
  "model.personal_unavailable": msg`My AI is unavailable. Check your model or turn off My AI in Settings › My AI to use Workspace AI.`,
  "model.personal_key_failed": msg`Your provider refused your My AI key. Replace it in Settings › My AI. Your organization’s key was not used.`,
  "model.personal_out_of_credit": msg`Your My AI account is out of credit. Add credit with your provider. Your organization’s key was not used.`,
  "model.provider_key_failed": msg`Your AI provider is refusing your company's key. An admin can check or replace it in Settings › AI & spend.`,
  "model.provider_unavailable": msg`The AI model isn't responding, probably because of an outage. Try again later.`,
  "model.not_allowed": msg`This AI model isn't allowed for your company. Choose another one.`,
  "model.rate_limited": msg`The AI model is busy right now. Try again in a few minutes, or ask an admin to check the spending limit if it keeps happening.`,
  "model.provider_out_of_credit": msg`Your company's AI account has reached its limit. An admin can add credit or raise the limit at your AI provider.`,
  "model.answer_too_long": msg`This AI model can't write an answer that long. Ask for a shorter answer, or choose another model.`,
  "model.grasp_limit_reached": msg`This request could exceed your organization’s monthly Grasp AI limit. Try again later or check Settings › AI & spend.`,
  "model.failed": msg`Grasp couldn't get an answer from the AI model. Try again.`,
  "model.request_refused": msg`The AI model refused this request. Change what's asked, or tell an admin if it keeps happening.`,
  "model.invalid_output": msg`The AI model gave an answer Grasp couldn't use. Try again.`,
  "model.timeout": msg`The AI model took too long to answer. Try again.`,
  "model.declined": msg`The AI model declined to answer this. Try asking in a different way.`,
  "model.context_too_long": msg`This chat has become too long. Start a new chat to continue.`,
  "connection.audience_changed": msg`Someone else changed who can use this connection. Reload the page, then make your change.`,
  "connection.brain_erasing": msg`The Brain is still erasing what it kept from this connection. Choose who can use it once that's finished.`,
  "connection.provider_unavailable": msg`Grasp can't connect or change this service right now. If it keeps happening, contact Grasp support.`,
  "connection.flow_invalid": msg`This connection attempt can't be finished. Try connecting again.`,
  "connection.provider_refused": msg`This didn't finish at the service, so nothing changed. Try again.`,
  "connection.wrong_account": msg`This account isn't from your company. Connect your work account.`,
  "connection.refresh_failed": msg`The service didn't renew Grasp's access. Try again in a few minutes.`,
  "connection.directory_unreadable": msg`This account can't read your company directory, so nothing changed. Connect it again with an admin account.`,
  "connection.directory_unchecked": msg`Grasp couldn't check this account just now, so nothing changed. Try again in a moment.`,
  "connection.already_connected": msg`That account is already connected here. Disconnect it first to connect it again.`,
  "connection.not_own_account": msg`This isn't the account you sign in to Grasp with. Connect that one.`,
  "connection.not_offered": msg`Your company doesn't offer this connection. An admin can offer it.`,
  "connection.consent_partial": msg`The access given was less than Grasp needs, so it isn't connected yet. Connect again and allow all of it. If you can't, ask whoever manages that service at your company.`,
  "connection.scopes_refused": msg`The access given didn't match what Grasp asked for, so nothing was connected. Ask your company's admin for this service to approve it, then connect again.`,
  "connection.host_invalid": msg`Grasp can't use that address. Enter only the server's name, such as erp.example.com, without https://, a port or a path. An IP address can't be used.`,
  "connection.field_invalid": msg`Grasp can't use one of the values you entered. Check each for spaces before or after it, line breaks and accented letters.`,
  "connection.erase_pending": msg`Some of their connections are still being disconnected. Grasp finishes erasing their data by itself once that's done.`,
  "connection.tools_changed": msg`This connection changed while you were making your change, so nothing was saved. Reload the page to see how it is now, then try again.`,
  "connection.tool_not_read_only": msg`This tool can change something, so it can't be set to Read. Set it to Write, where the person in the chat confirms each use, or to Never.`,
  "connection.tool_paid": msg`Each use of this tool costs your company money, so it can't be set to Read. Set it to Write, where the person in the chat confirms each use, or to Never.`,
  "connection.tool_only_reads": msg`This tool only reads, so on your own connection it can be set to Read or Never.`,
  "connection.tool_class_off": msg`Your company hasn't turned on the permission this tool needs, so it can't be allowed yet. An admin can turn it on under Connectors, on Microsoft 365 or Google Workspace.`,
  "connection.server_refused": msg`Grasp can't find this address on the public internet. Check it for typos, and use a web address that starts with https://, not an IP address. For a server inside your company's network, choose Private company network under Advanced options.`,
  "connection.server_unreachable": msg`The server at this address didn't answer. Check the address, or try again in a few minutes.`,
  "connection.server_not_mcp": msg`There's no MCP server at this address. Look up the exact address in the service's documentation: it often ends in /mcp.`,
  "connection.sign_in_unsupported": msg`Grasp can't connect to this server safely: its sign-in doesn't meet the security standard Grasp needs. Only the server's vendor can change that.`,
  "connection.client_required": msg`That server takes only clients registered with it. Enter the client ID its vendor issued for Grasp.`,
  "connection.client_reentry_required": msg`This connection has to be set up again before it works. Someone who manages connections has to enter your company's client ID and secret again on the connector's page.`,
  "connection.client_changed": msg`Another admin entered the client for this connector at the same time, so yours wasn't saved. Reload the page to see how it is now.`,
  "connection.client_refused": msg`The service didn't accept the app your company registered for it. An admin can check that app at the service and enter its client ID and secret again on the connector's page.`,
  "connection.sign_in_changed": msg`This server now names a different sign-in service, so the client ID and secret weren't sent. Check the server again, and enter them only if you trust the service it names.`,
  "connection.connector_exists": msg`This MCP server is already added.`,
  "connection.connector_not_removable": msg`Only a connector your company added by its address can be removed. This one wasn't, so it's still here.`,
  "connection.connector_in_use": msg`Someone connected an account while this connector was being removed, so it's still here. Try removing it again.`,
  "connection.company_network_unavailable": msg`Grasp can't reach your company's network yet, so this can't be connected. Contact Grasp support.`,
  "connection.website_refused": msg`Grasp can't look for an app there. Enter only the domain of the app's website, such as acme.com. If you know the address of its MCP server, add it by address instead.`,
  "connect.connection_not_found": msg`This connection no longer exists, or it can't be used here.`,
  "connect.not_offered": msg`This connector is turned off for your company, so nothing was done. An admin can turn on Team access on its page under Connectors.`,
  "connect.connection_inactive": msg`This connection stopped working and needs to be connected again.`,
  "connect.outcome_not_kept": msg`What was sent is no longer kept, so you can only confirm that it happened.`,
  "connect.action_failed": msg`This action didn't work.`,
  "connect.outcome_unknown": msg`This change may or may not have been made. Check before you ask for it again.`,
  "connect.outcome_not_found": msg`This no longer needs your answer: it was already sorted out.`,
  "connect.pending_not_found": msg`This is no longer waiting for you: it was already confirmed or declined.`,
  "connect.pending_expired": msg`This action expired at the end of the day, so nothing was done. Ask for it again.`,
  "connect.pending_changed": msg`This action changed since you saw it, so nothing was done. Look at it again.`,
  "connect.files_changed": msg`The attached files changed since you saw them, so nothing was done. Look at it again.`,
  "connect.declined": msg`This action was declined or dropped, so it won't run.`,
  "connect.connection_changed": msg`This connection now uses a different account than when this was asked, so nothing was done. Ask for it again.`,
  "connect.server_unavailable": msg`The service couldn't take this, so nothing was done. Try again later, and contact Grasp support if it keeps happening.`,
  "connect.rate_limited": msg`This connection is paused for a while, so nothing was sent. Try again later, or connect it again if it keeps happening.`,
  "connect.server_changed": msg`The service changed how it talks to Grasp, so nothing was done. Try again.`,
  "connect.server_unsupported": msg`This service works in a way Grasp doesn't support yet, so nothing was done. Connecting it again won't help: contact Grasp support.`,
  "connect.catalog_entry_not_found": msg`This connector isn't available.`,
  "connect.class_off": msg`Your company hasn't turned on the permission this action needs, so it wasn't done. An admin can turn it on under Connectors, on Microsoft 365 or Google Workspace.`,
  "connect.class_unknown": msg`This action isn't allowed in Grasp, so it wasn't done. An admin can choose which actions are allowed on the service's page under Connectors.`,
  "connect.class_changed": msg`This action changed since Grasp checked it, so it wasn't done. Try again.`,
  "connect.tool_blocked": msg`This action is blocked for your company, so it wasn't done.`,
  "connect.tool_off": msg`This action isn't allowed on this connection yet, so it wasn't done. Whoever manages the connection can allow it on its page under Connectors: an admin for a shared connection, its owner for a personal one.`,
  "connect.tool_not_read_only": msg`This action is set to Read, but it can change something, so it wasn't done. Whoever manages the connection can set it to Write on its page under Connectors.`,
  "connect.tool_paid": msg`Each use of this action costs your company money, and it isn't set to ask first, so it wasn't done. Whoever manages the connection can set it to Write on its page under Connectors, so that it asks each time.`,
  "connect.never": msg`Grasp never deletes, shares, forwards, changes rules or settings, or makes payments, so this wasn't done.`,
  "connect.mailbox_not_pointed": msg`This isn't your mailbox and you haven't been given access to it through Grasp, so nothing was done. An admin can give you access.`,
  "sync.not_found": msg`This connection no longer exists, or can no longer be read this way.`,
  "sync.inactive": msg`This connection stopped working and needs to be connected again.`,
  "sync.service_off": msg`This service isn't switched on for Grasp yet, so it couldn't be read. Connecting again won't fix it. Contact Grasp support.`,
  "sync.org_blocked": msg`Your company's settings for this service don't allow Grasp to read it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp.`,
  "sync.place_refused": msg`This isn't one of the places chosen for this connection.`,
  "sync.picks_changed": msg`Someone else changed the chosen places. Look at them again.`,
  "sync.unacknowledged": msg`Confirm who will be able to read everything in these places before you save.`,
  "sync.not_shared": msg`You can choose places only on a connection shared with the company.`,
  "sync.throttled": msg`The service is limiting how often Grasp can read it, so it couldn't be read just now. Try again in a few minutes.`,
  "sync.provider_failed": msg`The service didn't respond, so it couldn't be read just now. Try again in a few minutes.`,
  "brain.gap_not_found": msg`This question is no longer open. Reload the page.`,
  "brain.gap_closed": msg`This question is already closed.`,
  "brain.gap_invalid": msg`This answer can't be saved. Check that it isn't empty or too long.`,
  "brain.gap_no_owner": msg`Nobody in this role can sign in to Grasp yet, so there's no one to ask. Add someone to this role on the staff list, or make sure they can sign in.`,
  "upload.too_large": msg`This file is larger than ${uploadMax} MB. Upload a smaller file.`,
  "upload.unsupported": msg`Grasp can't read this kind of file. Upload a PDF, a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file, a web page, or a text file such as .txt, .csv or .md.`,
  "upload.unreadable": msg`The file's text couldn't be read. Check that it opens, then upload it again.`,
  "upload.text_too_large": msg`This file has too much text to save. Split it into smaller files.`,
  "upload.too_complex": msg`Grasp can't read this file: it may be damaged or too complex. Check that it opens, save it again, then upload it.`,
  "upload.no_text": msg`This file has no text Grasp can read. If it's a scan, save it with text recognition (OCR) first.`,
  "brain.export_refused": msg`The Brain is being restored from an export. Try again once that's finished.`,
  "brain.restore_unprepared": msg`The restore didn't start because Grasp couldn't prepare the Brain. Try again in a few minutes.`,
  "brain.restoring": msg`The Brain is being restored and can't take anything new right now. Try again in a few minutes.`,
  "brain.restore_refused": msg`This export can't be restored here. A restore needs an empty Brain, an export of this company, and no other restore under way.`,
  "brain.correction_reused": msg`This correction was already saved in a different form. Make the correction again.`,
  "brain.memory_reused": msg`This memory was already saved in a different form. Write it again.`,
  "brain.audience_not_yours": msg`You can share only with a team you're in, or with everyone, and with at least three people.`,
  "brain.share_reused": msg`This was already shared with different people. Share it again.`,
  "brain.share_taken_back": msg`This share was withdrawn or replaced. Share it again if you still want to.`,
  "brain.forget_missing": msg`This is no longer in the Brain.`,
  "brain.work_not_found": msg`This work is no longer in the Brain.`,
  "brain.spaces_changed": msg`The spaces changed since you opened them. Reload them, then make your change again.`,
  "brain.opportunity_changed": msg`The opportunity or workflow changed. Reload the page and try again.`,
  "brain.outcome_changed": msg`The workflow, its runs or an assessment changed. Look at them again, then try again.`,
  "skills.not_found": msg`This skill or version no longer exists.`,
  "skills.name_erased": msg`You deleted a skill with this name before, so the name can't be used again. Choose another name.`,
  "skills.not_in_team": msg`You can share a skill only with a team you're in.`,
  "skills.name_taken": msg`You already have a skill with this name. Choose another name.`,
  "skills.lookup_unfit": msg`This skill can't look things up with this workflow. It has to be live in the version the skill names, only read from your apps, take an address and answer with records.`,
  "skills.lookup_loose": msg`This skill's workflow found something for an address that nobody has. It may only answer with what belongs to exactly the address it is given.`,
  "waiting.invalid_item": msg`That isn't an item of what waits.`,
  "waiting.invalid_snooze": msg`Snooze time must be between one minute and thirty days from now.`,
  "waiting.not_dismissible": msg`This item requires a decision and cannot be dismissed.`,
  "brain.source_erased": msg`This was erased from the Brain and can't be added again.`,
  "brain.source_removed": msg`This was removed from the Brain, so it can't be added again.`,
  "brain.source_change_taken": msg`This change was already made with different content, so nothing changed.`,
  "brain.source_no_text": msg`There's no text in this to save.`,
  "brain.source_too_large": msg`This text is too long for the Brain. Split it into smaller parts.`,
  "brain.upload_not_found": msg`This upload no longer exists, or you can't see it.`,
  "brain.upload_not_allowed": msg`Only the person who uploaded this file can do that. An admin can delete it if it's shared.`,
  "brain.upload_readers": msg`You can share an upload only with yourself, a team you're in, or everyone.`,
  "brain.upload_deleted": msg`This file was deleted, so you can't add a new version.`,
  "brain.upload_text_too_long": msg`This file's text is too long to keep. Split it into smaller files and upload those.`,
  "brain.upload_other_file": msg`This upload was started with a different file. Choose the file again to upload it separately, or add it as a new version.`,
  "brain.upload_retry_refused": msg`This upload can't go on. Choose the file again to upload it.`,
  "brain.upload_busy": msg`Files are being read for many people at the moment. Upload it again in a minute.`,
  "request.forbidden": msg`You don't have access to this.`,
  "request.not_found": msg`This page or item doesn't exist.`,
  "auth.principal_changed": msg`Someone else signed in on this browser. Reload the page to continue as them.`,
  "auth.unauthenticated": msg`Sign in to continue.`,
  "role.forbidden": msg`You don't have permission to do this.`,
  "permission.person_inactive": msg`The person this runs for no longer has access to Grasp.`,
  "interview.not_found": msg`No interview is waiting for this account. Sign in with the work account your invitation was sent to.`,
  "interview.not_yet": msg`Your interview isn't open yet. Come back once it is.`,
  "interview.paused": msg`The interviews are paused for now. Try again a little later.`,
  "interview.closed": msg`The interviews are over. Thank you for your time.`,
  "interview.sign_in": msg`Sign in with your work account to open your interview.`,
  "interview.deleted": msg`You deleted this interview. Start again to talk with Stephen.`,
  "interview.limited": msg`You're going a bit fast. Wait a minute, then continue.`,
  "interview.invalid": msg`That isn't something an interview takes.`,
  "interview.not_participating": msg`Read what this interview is for and agree to take part first.`,
  "interview.notice_changed": msg`What this interview is for has changed. Read it again before you go on.`,
  "interview.withdrawn": msg`You withdrew from this interview. Nothing more is taken from it.`,
  "interview.finished": msg`You talked with Stephen already. There is nothing to remind you of.`,
  "interview.ended": msg`This interview can no longer continue: its details were deleted after 30 days. You can still read it, withdraw or delete it.`,
  "interview.no_address": msg`We have no email address to remind you at. Your interview stays open: come back when it suits you.`,
  "interview.no_mail": msg`Grasp sends no email here, so it can't remind you. Your interview stays open: come back when it suits you.`,
  "interview.voice_elsewhere": msg`Your interview is already open in another window. Close it there, then try again.`,
  "interview.voice_busy": msg`Too many interviews are running right now. Try again in a few minutes.`,
  "interview.voice_closing": msg`Your last conversation is still closing. Try again in a minute.`,
  "interview.voice_spent": msg`That is as long as the interview can run today. Come back tomorrow to go on.`,
  "interview.voice_not_started": msg`The interview could not start. Try again.`,
  "member.not_found": msg`Grasp can't find this person. Reload the page.`,
  "member.self": msg`You can't remove yourself or end your own sessions here. Ask another admin, or sign out.`,
  "member.connections_pending": msg`They're removed, but some of their personal connections aren't disconnected yet. Grasp keeps trying by itself.`,
  "member.name_invalid": msg`Enter a name of up to 100 characters on one line, with at least one letter or digit.`,
  "member.role_changed": msg`Another admin changed their role at the same time. Check it, and try again.`,
  "member.last_admin": msg`Your company needs at least one admin. Make someone else an admin first.`,
  "member.invite_email": msg`Use an email address at one of the domains your company signs in with.`,
  "member.invite_member": msg`They're a member already.`,
  "member.invite_removed": msg`Removed people can't be invited again. If they were erased and their address is now someone else's, an admin can release it in Settings › Members and roles.`,
  "member.invite_pending": msg`They're invited already.`,
  "member.guest_email": msg`Enter a valid email address.`,
  "member.guest_refused": msg`This address belongs to someone in your company or at Grasp, so it can't be a guest's.`,
  "member.guest_no_mail": msg`Guests sign in with a code sent by email, and Grasp sends no email here, so nobody can be invited as a guest.`,
  "member.invitation_not_found": msg`This invitation is no longer open: it was accepted or withdrawn.`,
  "member.erase_not_removed": msg`Remove them from your company first: only someone removed can be erased.`,
  "member.erase_name_mismatch": msg`That isn't their name as it stands now. Check who you're erasing, and type their name exactly.`,
  "member.release_erasing": msg`Their data is still being erased. Try again in a minute.`,
  "directory.not_found": msg`This directory connection no longer exists. Reload the page.`,
  "directory.not_connected": msg`No company directory is connected yet.`,
  "directory.inactive": msg`Grasp can no longer read your company directory. An admin needs to connect it again.`,
  "directory.throttled": msg`Your company directory is limiting how often Grasp can read it. Try again in a few minutes.`,
  "directory.provider_failed": msg`Your company directory didn't respond. Try again in a few minutes.`,
  "directory.other_tenant": msg`This isn't the directory your company signs in to Grasp with. Connect that one instead.`,
  "directory.too_large": msg`Your company directory has more people than Grasp can read at once. Contact Grasp support.`,
  "directory.not_admin": msg`The account used to connect the directory isn't allowed to read it. Connect it again with a Google Workspace admin account.`,
  "teammate.credential_found": msg`This looks like it contains a password or key. Remove it before sharing.`,
  "teammate.mailbox_unavailable": msg`You can’t send from this mailbox now. Choose another, or copy the reply.`,
  "teammate.send_refused": msg`This reply wasn’t sent. Check your mailbox and send it again.`,
  "teammate.send_unknown": msg`It isn’t clear whether this reply was sent. Check your sent mail first.`,
  "teammate.copied_by_other": msg`This reply was copied again. Check which copy to send before continuing.`,
  "teammate.not_copied": msg`Copy this version before marking it done.`,
  "teammate.file_limit": msg`These files are too long together. Use fewer or shorter ones.`,
  "teammate.excluded": msg`This customer’s data was removed here. Ask another Soul.`,
  "teammate.invalid": msg`Something in this isn’t right. Check it and try again.`,
  "teammate.address_refused": msg`A Soul can’t write to this address. Use another one.`,
  "teammate.not_found": msg`This isn’t here any more. Go back to Souls.`,
  "teammate.forbidden": msg`You can’t do that with this Soul.`,
  "teammate.conflict": msg`This changed in the meantime. Load the page again.`,
  "teammate.paused": msg`This Soul is paused. Its owner can wake it up.`,
  "teammate.member_contact": msg`This address belongs to a Grasp user. Only outside contacts can be erased here.`,
  "teammate.no_owner": msg`This Soul has no owner. Choose one first.`,
  "teammate.outside_off": msg`This Soul may not write to people outside the company.`,
  "teammate.fact_limit": msg`This Soul keeps enough about this person already. Forget something first.`,
  "teammate.routine_limit": msg`You’ve reached the most routines you can have on. Switch one off first.`,
  "teammate.routine_changed": msg`This routine changed in the meantime. Decline this, and ask again.`,
  "teammate.changed": msg`Something changed since this was written. Redraft it first.`,
  "teammate.unavailable": msg`This didn’t work just now. Try again.`,
  "org_settings.member_teammates_invalid": msg`Check the highlighted details and try again.`,
  "org_settings.billing_invalid": msg`Check the billing details: a valid email, the company name on one line, an address of up to 500 characters and an EU VAT number.`,
  "organization.name_invalid": msg`Enter a company name of up to 80 characters, on one line.`,
  "organization.time_zone_invalid": msg`That isn't a time zone Grasp knows.`,
  "organization.logo_invalid": msg`Choose a PNG, JPEG or WebP image.`,
  "organization.logo_too_large": msg`Choose an image of at most 512 KB.`,
  "organization.logo_too_wide": msg`Choose an image of at most 4096 by 4096 pixels.`,
  "ai_provider.key_refused": msg`That key didn't work. Paste another one.`,
  "ai_provider.check_unavailable": msg`Couldn't check the key just now. Try again.`,
  "ai_provider.key_other_provider": msg`That key is for another provider. Check which one you picked.`,
  "ai_provider.key_changed": msg`This key changed while it was checked, so nothing was saved. Try again.`,
  "ai_provider.model_setup_failed": msg`The key was saved. Choose a model in Settings.`,
  "ai_provider.endpoint_refused": msg`This address can't be used. Use a public address that starts with https://.`,
  "ai_provider.not_connected": msg`That AI provider isn't connected.`,
  "ai_provider.model_unavailable": msg`None of your connected AI providers offers this model.`,
  "ai_provider.grasp_unavailable": msg`Grasp's own AI isn't available for your company. Connect your company's own AI provider, or contact Grasp support.`,
  "ai_provider.vault_unavailable": msg`Grasp can't store keys safely right now, so the key wasn't saved. Contact Grasp support.`,
  "ai_provider.failed": msg`This change couldn't be saved. Try again, and contact Grasp support if it keeps happening.`,
  "audit.export_too_large": msg`Too many events for one export. Narrow the time range or the filter.`,
  "audit.export_interrupted": msg`Older events were archived while exporting. Export again.`,
  "audit.archive_unreadable": msg`Part of the archived audit trail can't be read. Choose Check now under Integrity and archive to see where.`,
  "audit.outbox_full": msg`Grasp couldn't record this change just now, so nothing changed. Try again in a moment.`,
  "webhook.source_invalid": msg`This webhook can't be added. Check its name and try again.`,
  "webhook.source_unavailable": msg`This webhook no longer exists.`,
  "webhook.delivery_unavailable": msg`This delivery is no longer kept.`,
  "webhook.test_invalid": msg`A test event has a "type" and "data", of at most 64 KiB together.`,
  "document.old_format": msg`This is an old Office file. Save it as .docx, .xlsx or PDF and add it again.`,
  "document.slides": msg`Grasp can't read slides yet. Save them as a PDF and add that instead.`,
  "document.unsupported": msg`Grasp can't read this kind of file. Add a PDF, a Word, Excel or PowerPoint file, a web page or a text file.`,
  "document.too_large": msg`This file is larger than 10 MB. Choose a smaller file.`,
  "document.empty": msg`This file has no text Grasp can read. If it's a scan, save it with text recognition (OCR) first.`,
  "document.too_complex": msg`Grasp can't read this file: it's too large or complex. Try a smaller or simpler file.`,
  "document.not_read": msg`The document couldn't be read just now. Try again in a moment.`,
  "document.not_found": msg`This document is no longer there. Reload the page.`,
  "place.not_found": msg`This connection no longer exists. Reload the page.`,
  "place.not_connected": msg`Nothing to pick documents from is connected yet.`,
  "place.inactive": msg`This connection stopped working and needs to be connected again.`,
  "place.no_item": msg`This folder or file is no longer there.`,
  "place.not_a_file": msg`This isn't a file Grasp can read.`,
  "place.too_large": msg`This file is larger than 10 MB. Choose a smaller file.`,
  "place.throttled": msg`The service is limiting how often Grasp can read it. Try again in a few minutes.`,
  "place.provider_failed": msg`The service didn't respond. Try again in a few minutes.`,
  "place.other_tenant": msg`These files aren't in the account your company signs in to Grasp with.`,
  "onboarding.no_roster": msg`Add your teams and people first.`,
  "onboarding.past": msg`Choose today or a later start date.`,
  "onboarding.not_found": msg`This person is no longer on the list.`,
  "onboarding.no_team": msg`This team is no longer on the list.`,
  "onboarding.not_now": msg`Interviews aren't running now: they aren't planned yet, they're paused, the agreements aren't in yet, or the interview period has ended.`,
  "onboarding.no_failed_mail": msg`No email to this person failed.`,
  "onboarding.nudged_today": msg`This team got your reminder today already. You can remind it again tomorrow.`,
  "onboarding.nobody_to_nudge": msg`Nobody in this team is waiting for a reminder: nobody was asked yet, or everyone has finished.`,
  "onboarding.no_mail": msg`Grasp sends no email here, so it can't send this reminder.`,
  "onboarding.no_difference": msg`Nothing about this task needs settling.`,
  "speech.limited": msg`Spoken answers are used up for today. Keep reading; the voice is back tomorrow.`,
  "speech.busy": msg`The voice is busy. Try again in a moment.`,
  "speech.unavailable": msg`Spoken answers aren't set up for your company yet.`,
  "speech.failed": msg`The voice couldn't say that. Try again.`,
  "transcription.limited": msg`Voice input is used up for today. Type your answers; voice is back tomorrow.`,
  "transcription.busy": msg`Listening is busy right now. Type your answer, or try again in a moment.`,
  "transcription.expired": msg`Voice input stopped after its time limit. Start it again to continue.`,
  "transcription.unavailable": msg`Voice input isn't set up for your company yet. Type your answers.`,
  "transcription.failed": msg`Voice input stopped. Try again, or type your answer.`,
  "hear.limited": msg`Voice input is used up for today. Type your answer; voice is back tomorrow.`,
  "hear.busy": msg`Listening is busy right now. Type your answer, or try again in a moment.`,
  "hear.unavailable": msg`Voice input isn't set up for your company yet. Type your answer.`,
  "hear.failed": msg`That couldn't be written down. Say it once more, or type it.`,
  "request.timeout": msg`This took too long to reach Grasp. Check your internet connection and try again.`,
  "internal.unexpected": msg`Something went wrong. Try again, and contact Grasp support if it keeps happening.`,
};

/**
 * Who reads a refusal: anyone it reaches (`any`: a run's page, an App, an
 * admin's screen), or the person it speaks of (`own`: their own chat,
 * which nobody else reads), for whom a code's words may say "you".
 */
export type Reader = "any" | "own";

/**
 * The words for a code where the reader is the person it speaks of
 * (`own`); any other code, and any other reader, read `words`.
 */
const ownWords: Readonly<Record<string, MessageDescriptor>> = {
  "agent.chat_full": msg`This chat is full. Start a new one to continue.`,
  "model.provider_key_failed": msg`Your company's AI key was refused. Ask your IT team to replace it in Settings.`,
  "model.provider_unavailable": msg`The AI model isn't responding. Try again in a moment.`,
  "model.not_allowed": msg`Your company doesn't allow this AI model. Choose another.`,
  "model.rate_limited": msg`The AI model is busy. Try again in a few minutes.`,
  "model.provider_out_of_credit": msg`Your company's AI account is at its limit. Ask your IT team to raise it.`,
  "model.answer_too_long": msg`That answer is too long for this AI model. Ask for a shorter one.`,
  "model.grasp_limit_reached": msg`This request could exceed your organization’s monthly Grasp AI limit. Try again later.`,
  "model.declined": msg`The AI model won't answer this. Try asking it differently.`,
  "model.context_too_long": msg`This chat is full. Start a new one to continue.`,
  "connect.invalid": msg`Grasp couldn't use that input. Check your changes and try again.`,
  "connect.input_too_large": msg`That text is too long to send. Shorten it and try again.`,
  "permission.person_inactive": msg`You no longer have access to Grasp.`,
};

/** What `error` holds under `key`, if it is an object that holds it. */
const fieldOf = (error: unknown, key: string): unknown =>
  typeof error === "object" && error !== null
    ? Reflect.get(error, key)
    : undefined;

/** The code a refusal carries, if it has one. */
export const codeOf = (error: unknown): string | undefined => {
  const code = fieldOf(error, "code");
  return typeof code === "string" ? code : undefined;
};

/**
 * What the page says for a refusal of code `code`, in the reader's
 * language; `fallback`, core's own message, for a code it has no words for.
 */
export const codeText = (
  code: string | null | undefined,
  fallback: string,
  reader: Reader = "any"
): string => {
  const table = reader === "own" ? ownWords : undefined;
  let known: MessageDescriptor | undefined;
  if (
    typeof code === "string" &&
    table !== undefined &&
    Object.hasOwn(table, code)
  ) {
    known = table[code];
  } else if (typeof code === "string" && Object.hasOwn(words, code)) {
    known = words[code];
  }
  return known === undefined ? fallback : i18n._(known);
};

/**
 * Whether `sentence` is what a failure nobody planned for says
 * (`internal.unexpected`), in the page's words or core's English: it says
 * only that something failed, which a failed page's or part's title and
 * its reference say already.
 */
export const isUnplannedText = (sentence: string): boolean =>
  sentence === codeText("internal.unexpected", "") ||
  sentence === internalErrors.create("internal.unexpected").message;

/**
 * What the service itself said when its tool failed
 * (`connect.action_failed`'s `details.output`), as plain text, cut
 * (`serviceWordsOf`); none when it said nothing. Core sends it cut
 * already; a longer one is read no further than that.
 */
const serviceWordsIn = (error: unknown): string | undefined => {
  if (codeOf(error) !== "connect.action_failed") {
    return undefined;
  }
  const output = fieldOf(fieldOf(error, "details"), "output");
  if (typeof output !== "string") {
    return undefined;
  }
  return serviceWordsOf(output.slice(0, serviceOutputMaxUnits));
};

/**
 * What a person reads of `error`, an `Error` or a refusal as data
 * (`{ code, message }`): the page's words for its code, or its message;
 * for a tool that failed, then what its service said.
 */
export const errorMessage = (
  error: unknown,
  reader: Reader = "any"
): string => {
  const code = codeOf(error);
  if (code === "teammate.file_limit") {
    const name = fieldOf(fieldOf(error, "details"), "name");
    if (typeof name === "string") {
      return i18n._(
        msg`With ${name} these files are too long together. Leave it out or use a shorter one.`
      );
    }
  }
  if (code === "teammate.paused") {
    const details = fieldOf(error, "details");
    if (fieldOf(details, "canWake") === true) {
      return i18n._(msg`This Soul is paused. Wake it up first.`);
    }
    const ownerName = fieldOf(details, "ownerName");
    if (typeof ownerName === "string" && ownerName !== "") {
      return i18n._(msg`This Soul is paused. ${ownerName} can wake it up.`);
    }
  }
  if (code === "data.store_bound") {
    const details = fieldOf(error, "details");
    const version = fieldOf(details, "version");
    if (typeof version === "number" && Number.isSafeInteger(version)) {
      return fieldOf(details, "revoked") === true
        ? i18n._(
            msg`Grasp keeps revoked App version ${version} for audit. Its data can’t be erased.`
          )
        : i18n._(
            msg`App version ${version} still needs this data. Check for a hold before trying again.`
          );
    }
  }
  if (code === "connection.connector_exists") {
    const details = connectorExistsSchema.safeParse(fieldOf(error, "details"));
    if (
      details.success &&
      details.data.name !== undefined &&
      !urlConnectorIdSchema.safeParse(details.data.connector).success
    ) {
      const { name } = details.data;
      return i18n._(
        msg`Use the built-in ${name} connector to connect a new account.`
      );
    }
  }
  const message = fieldOf(error, "message");
  const text = codeText(
    code,
    typeof message === "string" ? message : String(error),
    reader
  );
  const said = serviceWordsIn(error);
  return said === undefined
    ? text
    : `${text} ${i18n._(msg`The service said: ${said}`)}`;
};

/**
 * What a person reads of a failure: `errorMessage`, as `reader` reads it,
 * and the request ID core gave it, if any, to quote.
 */
export const failureText = (error: unknown, reader: Reader = "any"): string =>
  withReference(errorMessage(error, reader), requestIdOf(error));

/**
 * `refusal` as a frame is handed it, its message in the page's words for
 * its code: an `Error` changed in place, a refusal as data copied, and
 * anything else as it is. Its code, and so what App code branches on,
 * stays.
 */
export const inWords = <T>(refusal: T): T => {
  if (refusal instanceof Error) {
    refusal.message = errorMessage(refusal);
    return refusal;
  }
  if (typeof fieldOf(refusal, "message") === "string") {
    return { ...refusal, message: errorMessage(refusal) };
  }
  return refusal;
};

/**
 * An answer core sent a frame, its failure in the page's words for its
 * code, its shape and code as they were: a call's or a live query's
 * `{ result: { ok: false, error } }`, or a stream's `refused` frame's
 * `error`. Anything else as it is.
 */
export const answerInWords = (answer: unknown): unknown => {
  if (typeof answer !== "object" || answer === null) {
    return answer;
  }
  const error = fieldOf(answer, "error");
  if (fieldOf(answer, "type") === "refused" && error !== undefined) {
    return { ...answer, error: inWords(error) };
  }
  const result = fieldOf(answer, "result");
  if (
    typeof result !== "object" ||
    result === null ||
    fieldOf(result, "ok") !== false
  ) {
    return answer;
  }
  return {
    ...answer,
    result: { ...result, error: inWords(fieldOf(result, "error")) },
  };
};
