import canvaBrandCheck from "../skills/canva-brand-check/SKILL.md";
import canvaBrandedPresentation from "../skills/canva-branded-presentation/SKILL.md";
import canvaBulkCreate from "../skills/canva-bulk-create/SKILL.md";
import canvaDesignFeedback from "../skills/canva-design-feedback/SKILL.md";
import canvaEditDesign from "../skills/canva-edit-design/SKILL.md";
import canvaImplementFeedback from "../skills/canva-implement-feedback/SKILL.md";
import canvaResizeForSocialMedia from "../skills/canva-resize-for-social-media/SKILL.md";
import canvaTranslateDesign from "../skills/canva-translate-design/SKILL.md";
import chatMeeting from "../skills/chat-meeting/SKILL.md";
import chatMessages from "../skills/chat-messages/SKILL.md";
import chatResearch from "../skills/chat-research/SKILL.md";
import circleciFailedBuilds from "../skills/circleci-failed-builds/SKILL.md";
import googleDrive from "../skills/google-drive/SKILL.md";
import googleSheets from "../skills/google-sheets/SKILL.md";
import homeAttio from "../skills/home-attio/SKILL.md";
import homeDraft from "../skills/home-draft/SKILL.md";
import homeTriage from "../skills/home-triage/SKILL.md";
import mixpanelAnalysis from "../skills/mixpanel-analysis/SKILL.md";
import mixpanelDashboards from "../skills/mixpanel-dashboards/SKILL.md";
import notionKnowledgeCapture from "../skills/notion-knowledge-capture/SKILL.md";
import notionMeetingIntelligence from "../skills/notion-meeting-intelligence/SKILL.md";
import notionResearchDocumentation from "../skills/notion-research-documentation/SKILL.md";
import notionSpecToImplementation from "../skills/notion-spec-to-implementation/SKILL.md";
import sentryIssues from "../skills/sentry-issues/SKILL.md";
import supabasePostgresBestPractices from "../skills/supabase-postgres-best-practices/SKILL.md";
import supabase from "../skills/supabase/SKILL.md";
import type { ShippedSkill } from "./shipped-skills.ts";

/**
 * Grasp's own skills this release ships (`#shipped-skills`). Each is a
 * `SKILL.md` in apps/core/skills/<name>/, imported here and listed by its
 * folder's name, which its frontmatter gives too; a name listed whose file
 * isn't there fails the build. Core's tests ship their own instead
 * (test/fixtures/skills/skills.ts); release-skills.test.ts checks these.
 *
 * Home's suite (home-skills.ts): `home-triage` and `home-draft`, the hub,
 * and `home-attio`, a spoke for whoever has Attio connected.
 * The `chat-*` and `google-*` skills are for attended chats and excluded
 * from Home.
 *
 * The Notion ones are adapted from Notion's own skills (MIT, Copyright
 * 2025 Notion Labs, Inc.; the notice is in each one's LICENSE.txt), and
 * need Notion's search and fetch: nobody without them is given them.
 * `circleci-failed-builds` is adapted from CircleCI's own (MIT, its notice
 * beside it) and needs a CircleCI connection the same way. The Mixpanel
 * ones are adapted from skills for its Python library (MIT too, each with
 * its LICENSE.txt) to the tools of Mixpanel's own MCP server, and need its
 * queries the same way. The `canva-*` ones are adapted from Canva's own,
 * which state no licence: none is claimed for them. `sentry-issues` is
 * adapted from a skill under the Apache License 2.0 (its licence and what
 * Grasp changed are in its LICENSE.txt), rewritten for Sentry's own MCP
 * server. The `supabase*` ones are adapted from Supabase's own (MIT, each
 * with its LICENSE.txt) to its read-only server: they read a project and
 * advise, and write out a change for the person to apply rather than
 * run it. Each needs its connection and the tools it can't work without.
 * The Google ones are adapted from skills for Google Drive (MIT too, each
 * with its LICENSE.txt) to what the native Google Workspace connector
 * reads, and need its connection and those reads. It has no tool that
 * edits a document, spreadsheet or presentation, so no skill says how to.
 */
const skills: readonly ShippedSkill[] = [
  { name: "canva-brand-check", text: canvaBrandCheck },
  { name: "canva-branded-presentation", text: canvaBrandedPresentation },
  { name: "canva-bulk-create", text: canvaBulkCreate },
  { name: "canva-design-feedback", text: canvaDesignFeedback },
  { name: "canva-edit-design", text: canvaEditDesign },
  { name: "canva-implement-feedback", text: canvaImplementFeedback },
  { name: "canva-resize-for-social-media", text: canvaResizeForSocialMedia },
  { name: "canva-translate-design", text: canvaTranslateDesign },
  { name: "chat-meeting", text: chatMeeting },
  { name: "chat-messages", text: chatMessages },
  { name: "chat-research", text: chatResearch },
  { name: "circleci-failed-builds", text: circleciFailedBuilds },
  { name: "google-drive", text: googleDrive },
  { name: "google-sheets", text: googleSheets },
  { name: "home-attio", text: homeAttio },
  { name: "home-draft", text: homeDraft },
  { name: "home-triage", text: homeTriage },
  { name: "mixpanel-analysis", text: mixpanelAnalysis },
  { name: "mixpanel-dashboards", text: mixpanelDashboards },
  { name: "notion-knowledge-capture", text: notionKnowledgeCapture },
  { name: "notion-meeting-intelligence", text: notionMeetingIntelligence },
  { name: "notion-research-documentation", text: notionResearchDocumentation },
  { name: "notion-spec-to-implementation", text: notionSpecToImplementation },
  { name: "sentry-issues", text: sentryIssues },
  { name: "supabase", text: supabase },
  {
    name: "supabase-postgres-best-practices",
    text: supabasePostgresBestPractices,
  },
];
export default skills;
