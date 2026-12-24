import { describe, expect, it } from "vite-plus/test";

import { classByRules } from "../../src/connector/tool-rules.ts";
import type { RuledTool, ToolHints } from "../../src/connector/tool-rules.ts";

// How a server's tool is classed by its name, its input and its hints,
// never by what it says of itself: a write taken for a read runs without
// anyone's approval, and one that reaches others goes out unseen. Connect
// classes every tool a server lists so (mcp-connectors-tools.test.ts).

type Schema = RuledTool["inputSchema"];

/** A tool: its name, the class the rules give it, its input and its hints. */
type Row = readonly [
  name: string,
  toolClass: ReturnType<typeof classByRules>,
  input?: Schema,
  hints?: ToolHints,
];

const noInput = { type: "object", properties: {} };

/** An input of `properties`. */
const takes = (properties: Record<string, Schema>) => ({
  type: "object",
  properties,
});

const text = { type: "string" };

/** What a tool that says something takes. */
const said = takes({ id: text, body: text });

/** The class of a tool on a person's own connection. */
const classOf = (
  name: string,
  input: Schema = noInput,
  hints: ToolHints = {}
) => classByRules({ name, inputSchema: input, annotations: hints }, "personal");

describe(classByRules, () => {
  describe("reads only when everything agrees", () => {
    const tools: Row[] = [
      ["get_or_create_issue", "change-own"],
      ["getAndUpdateIssue", "change-own"],
      ["list_and_archive", "change-own"],
      [
        "search",
        "reach-others",
        { type: "object", properties: { to: { type: "string" } } },
      ],
      [
        "search_notes",
        "reach-others",
        {
          type: "object",
          anyOf: [{ type: "object", properties: { to: { type: "string" } } }],
        },
      ],
      [
        "create_event",
        "reach-others",
        {
          type: "object",
          properties: { event: { $ref: "#/$defs/Event" } },
          $defs: {
            Event: {
              type: "object",
              properties: { attendees: { type: "array" } },
            },
          },
        },
      ],
      [
        "search_by",
        "reach-others",
        {
          $ref: "#/definitions/Query",
          definitions: {
            Query: { type: "object", properties: { to: { type: "string" } } },
          },
        },
      ],
      [
        "list_rooms",
        "reach-others",
        {
          type: "object",
          properties: {
            slots: {
              type: "array",
              items: [
                { type: "object", properties: { cc: { type: "string" } } },
              ],
            },
          },
        },
      ],
      ["find_and_send", "reach-others"],
      ["read_messages", "read-others"],
      ["list_sharepoint_sites", "read-own"],
      ["get_payload", "read-own"],
      ["dropbox_list_files", "read-own"],
      // No server's name: a verb for saying, sending to a list.
      [
        "chat_list",
        "reach-others",
        takes({ list_id: { type: "string" }, body: { type: "string" } }),
      ],
      ["email_list", "reach-others"],
      // A server's name, or what is read, before a verb that reads, a
      // `list` of something too.
      ["conversations_search_messages", "read-others"],
      ["messages_list", "read-others"],
      ["chat_search", "read-others"],
      ["mail_get_message", "read-others"],
      ["comments_list", "read-own"],
      ["notifications_get", "read-own"],
      ["mail_list_messages", "read-others"],
      ["email_list_messages", "read-others"],
      ["chat_list_channels", "read-others"],
      ["mail_list_folders", "read-others"],
      ["message_list_attachments", "read-others"],
      ["dm_list_conversations", "read-others"],
      ["chat-list-dms", "read-others"],
      ["delete_issue", "never"],
      ["share_document", "never"],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });

  describe("reaches others where a change accepts or declines, as it answers the one who asked, a draft named so too, but not where it cancels", () => {
    const tools: Row[] = [
      ["accept_event", "reach-others", takes({ event_id: text })],
      ["tentativelyAcceptEvent", "reach-others", takes({ eventId: text })],
      ["decline_meeting", "reach-others", takes({ meeting_id: text })],
      ["cancel_job", "change-own", takes({ job_id: text })],
      ["update_draft_accept", "reach-others", takes({ id: text, email: text })],
      ["accept_draft_update", "reach-others", takes({ id: text, email: text })],
      [
        "create_decline_draft",
        "reach-others",
        takes({ id: text, attendees: text }),
      ],
      ["save_draft_decline", "reach-others", takes({ id: text, to: text })],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });

  describe("changes when a verb that reads is joined by one that changes, or by none the rules know", () => {
    const tools: Row[] = [
      ["search_replace", "change-own"],
      ["findReplace", "change-own"],
      ["list_mark_read", "change-own"],
      ["get_lock", "change-own"],
      ["get_set_x", "change-own"],
      ["find_merge", "change-own"],
      ["get_overwrite", "change-own"],
      ["list_unhide", "change-own"],
      ["get_deregister", "change-own"],
      ["post_to_list", "reach-others"],
      ["whoami", "reach-others", noInput, { readOnlyHint: true }],
      ["query_database", "reach-others"],
      ["list_flagged", "reach-others", noInput, { destructiveHint: true }],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });

  describe("reaches others where a change delivers or names the people or places it acts on, and where a name can't be read", () => {
    const tools: Row[] = [
      ["post_to_channel", "reach-others", takes({ channel: text, text })],
      ["save_note", "reach-others", takes({ sendTo: text, body: text })],
      [
        "create_message",
        "reach-others",
        takes({ toAddress: text, body: text }),
      ],
      ["update_issue", "reach-others", takes({ assignee: text })],
      [
        "add_link",
        "reach-others",
        takes({
          links: { type: "array", items: takes({ url: text }) },
        }),
      ],
      ["register_endpoint", "reach-others", takes({ webhook_url: text })],
      ["set_reminder", "reach-others", takes({ phone: text, user: text })],
      ["get_status", "reach-others", takes({ "r\u0435cipients": text })],
      [
        "assign_issue",
        "reach-others",
        takes({ assignee_id: { type: "integer" } }),
      ],
      [
        "reply_to_thread",
        "reach-others",
        takes({ thread_id: text, body: text }),
      ],
      ["send", "reach-others", takes({ id: text })],
      ["resend_notification", "reach-others", takes({ id: text })],
      ["post_list", "reach-others", takes({ list: text, text })],
      ["add_watchers", "reach-others", takes({ watchers: text })],
      ["save_task", "reach-others", takes({ username: text })],
      ["create_meeting", "reach-others", takes({ title: text, people: text })],
      ["start_call", "reach-others", takes({ callee: text })],
      [
        "create_campaign",
        "reach-others",
        takes({ audience_id: text, body: text }),
      ],
      ["list_deals", "read-own", takes({ owner_id: text, person_id: text })],
      ["update_person", "change-own", takes({ person_id: text, name: text })],
      ["create_ticket", "reach-others", takes({ notice: takes({ to: text }) })],
      [
        "get_weather",
        "reach-others",
        takes({ city: text, callback_url: text }),
      ],
      ["create_draft", "change-own", takes({ to: text, cc: text, body: text })],
      // A draft whose enum offers to send it is no draft.
      [
        "put_draft",
        "reach-others",
        takes({ to: text, body: text, mode: { enum: ["draft", "send"] } }),
      ],
      [
        "upsert_draft",
        "reach-others",
        takes({ to: text, body: text, action: { enum: ["save", "send"] } }),
      ],
      [
        "update_draft_mode",
        "change-own",
        takes({ to: text, body: text, mode: { enum: ["draft", "scheduled"] } }),
      ],
      // An enum deeper down says what a part of the draft is.
      [
        "add_draft",
        "change-own",
        takes({
          to: text,
          body: text,
          attachments: {
            type: "array",
            items: takes({ kind: { enum: ["inline", "post"] } }),
          },
        }),
      ],
      // An offer to send, however a generator writes it, is one all the
      // same; a $ref loop ends.
      [
        "save_draft_const",
        "reach-others",
        takes({ to: text, body: text, mode: { const: "send" } }),
      ],
      [
        "save_draft_any",
        "reach-others",
        takes({
          to: text,
          body: text,
          mode: { anyOf: [{ const: "draft" }, { const: "send" }] },
        }),
      ],
      [
        "save_draft_one",
        "reach-others",
        takes({
          to: text,
          body: text,
          mode: { oneOf: [{ const: "draft" }, { const: "send" }] },
        }),
      ],
      [
        "save_draft_null",
        "reach-others",
        takes({
          to: text,
          body: text,
          mode: { anyOf: [{ enum: ["draft", "send"] }, { type: "null" }] },
        }),
      ],
      [
        "save_draft_all",
        "reach-others",
        takes({
          to: text,
          body: text,
          mode: { allOf: [{ enum: ["draft", "send"] }] },
        }),
      ],
      [
        "save_draft_ref",
        "reach-others",
        {
          type: "object",
          properties: { to: text, body: text, mode: { $ref: "#/$defs/Mode" } },
          $defs: { Mode: { enum: ["draft", "send"] } },
        },
      ],
      [
        "save_draft_items",
        "reach-others",
        takes({
          to: text,
          body: text,
          modes: { type: "array", items: { enum: ["draft", "send"] } },
        }),
      ],
      [
        "save_draft_root_ref",
        "reach-others",
        {
          type: "object",
          $ref: "#/$defs/Input",
          $defs: {
            Input: takes({
              to: text,
              body: text,
              mode: { enum: ["draft", "send"] },
            }),
          },
        },
      ],
      [
        "save_draft_root_all",
        "reach-others",
        {
          type: "object",
          allOf: [
            takes({ to: text, body: text, mode: { enum: ["draft", "send"] } }),
          ],
        },
      ],
      // Or offers it under a pattern, in a tuple, or in the past or any
      // case.
      [
        "save_draft_pattern",
        "reach-others",
        {
          type: "object",
          properties: { to: text, body: text },
          patternProperties: { "^mode$": { enum: ["draft", "send"] } },
        },
      ],
      [
        "save_draft_tuple",
        "reach-others",
        takes({
          to: text,
          body: text,
          modes: { type: "array", prefixItems: [{ enum: ["draft", "send"] }] },
        }),
      ],
      [
        "save_draft_published",
        "reach-others",
        takes({ to: text, body: text, mode: { enum: ["draft", "published"] } }),
      ],
      [
        "save_draft_caps",
        "reach-others",
        takes({ to: text, body: text, mode: { enum: ["DRAFT", "SENT"] } }),
      ],
      [
        "save_draft_mixed",
        "reach-others",
        takes({ to: text, body: text, mode: { enum: ["draft", "sEnd"] } }),
      ],
      [
        "save_draft_loop",
        "change-own",
        {
          type: "object",
          $ref: "#/$defs/Input",
          $defs: {
            Input: {
              allOf: [
                { $ref: "#/$defs/Input" },
                takes({ to: text, body: text }),
              ],
            },
          },
        },
      ],
      ["send_draft", "reach-others", takes({ draftId: text })],
      ["submit_draft", "reach-others", takes({ to: text })],
      ["approve_draft", "reach-others", takes({ recipients: text })],
      ["save_draft", "reach-others", takes({ to: text, callback_url: text })],
      [
        "list_events",
        "read-own",
        takes({
          from: { type: "string", format: "date-time" },
          to: { type: "string", format: "date-time" },
        }),
      ],
      ["list_issues_by", "read-own", takes({ assignee: text, channel: text })],
      ["get_report", "reach-others", takes({ from: text, to: text })],
      [
        "get_summary",
        "reach-others",
        takes({ recipient: { type: "integer", format: "date" } }),
      ],
      [
        "update_event",
        "reach-others",
        takes({ event_id: text, notify_attendees: { type: "boolean" } }),
      ],
      [
        "edit_draft",
        "reach-others",
        takes({ to: text, send: { type: "boolean" } }),
      ],
      [
        "update_draft",
        "reach-others",
        takes({
          draft_id: text,
          scheduledSendTime: { type: "string", format: "date-time" },
        }),
      ],
      [
        "create_issue_from_draft",
        "reach-others",
        takes({ draft_id: text, assignee: text }),
      ],
      ["reply_draft", "reach-others", takes({ draft_id: text })],
      [
        "write_draft",
        "reach-others",
        takes({ to: text, autosend: { type: "boolean" } }),
      ],
      [
        "save_draft_for",
        "reach-others",
        takes({
          to: text,
          schedule_date: { type: "string", format: "date-time" },
        }),
      ],
      [
        "update_ticket",
        "reach-others",
        takes({ id: text, shouldnotify: { type: "boolean" } }),
      ],
      [
        "fetch_report",
        "reach-others",
        takes({ id: text, sendNow: { type: "boolean" } }),
      ],
      [
        "get_digest",
        "reach-others",
        takes({
          id: text,
          send_now: { anyOf: [{ type: "boolean" }, { type: "null" }] },
          notify: { type: ["boolean", "null"] },
        }),
      ],
      [
        "read_summary",
        "reach-others",
        takes({
          id: text,
          autosend: { type: "string", enum: ["true", "false"] },
        }),
      ],
      ["list_deliveries", "read-own", takes({ delivery_status: text })],
      [
        "get_agenda",
        "reach-others",
        takes({
          id: text,
          sendUpdates: { enum: ["all", "externalOnly", "none"] },
        }),
      ],
      // An enum that switches sending, by its words run together or not.
      [
        "get_slots",
        "reach-others",
        takes({ id: text, sendupdates: { enum: ["all", "none"] } }),
      ],
      [
        "get_hours",
        "reach-others",
        takes({ id: text, should_send_updates: { enum: ["all", "never"] } }),
      ],
      // What a read filters by: a state, a time, a kind, and a `none` or
      // `never` of what is published, scheduled or submitted.
      [
        "list_meetings",
        "read-own",
        takes({ schedule_type: { enum: ["none", "recurring", "single"] } }),
      ],
      [
        "list_posts",
        "read-own",
        takes({ publish_state: { enum: ["none", "draft", "live"] } }),
      ],
      [
        "get_form",
        "read-own",
        takes({ id: text, submit_mode: { enum: ["never", "auto"] } }),
      ],
      // Who sent it is a filter; when to notify is a switch.
      [
        "list_tickets",
        "read-own",
        takes({ sender_type: { enum: ["none", "user", "bot"] } }),
      ],
      [
        "list_alerts",
        "reach-others",
        takes({ notifyPolicy: { enum: ["always", "never"] } }),
      ],
      [
        "list_alarms",
        "reach-others",
        takes({ nOtifyPolicy: { enum: ["always", "never"] } }),
      ],
      [
        "list_pings",
        "reach-others",
        takes({ sEndUpdates: { enum: ["all", "none"] } }),
      ],
      [
        "get_sends",
        "read-own",
        takes({
          send_status: { enum: ["sent", "failed"] },
          send_time_after: { type: "string", format: "date-time" },
          notify_type: text,
        }),
      ],
      [
        "get_rollup",
        "reach-others",
        {
          type: "object",
          patternProperties: { "^recipients?$": text },
        },
      ],
      [
        "update_rollup",
        "reach-others",
        {
          type: "object",
          patternProperties: { "^recipients?$": text },
        },
      ],
      [
        "list_notifications",
        "read-own",
        {
          type: "object",
          properties: {
            notification_type: { $ref: "#/$defs/Kind" },
            delivery_status: { allOf: [{ $ref: "#/$defs/Kind" }] },
          },
          $defs: { Kind: { type: "string", enum: ["sent", "failed"] } },
        },
      ],
      // Each definition names the next twice: read once each, not 2^40 times.
      [
        "get_fanout",
        "reach-others",
        {
          type: "object",
          properties: { send_now: { $ref: "#/$defs/A0" } },
          $defs: Object.fromEntries(
            Array.from({ length: 40 }, (_, index) => [
              `A${index}`,
              index === 39
                ? { type: "boolean" }
                : {
                    anyOf: [
                      { $ref: `#/$defs/A${index + 1}` },
                      { $ref: `#/$defs/A${index + 1}` },
                    ],
                  },
            ])
          ),
        },
      ],
      // A chain of $refs deeper than any schema nests: no stack overflow.
      [
        "get_chained",
        "reach-others",
        {
          type: "object",
          properties: { send_now: { $ref: "#/hops/0" } },
          hops: Array.from({ length: 2000 }, (_, index) => ({
            $ref: `#/hops/${index + 1}`,
          })),
        },
      ],
      [
        "get_anchored",
        "reach-others",
        {
          type: "object",
          properties: { send_now: { $ref: "#Flag" } },
          $defs: { Flag: { $anchor: "Flag", type: "boolean" } },
        },
      ],
      [
        "get_mixed",
        "reach-others",
        {
          type: "object",
          properties: { send_now: { type: "boolean", $ref: "#/$defs/Text" } },
          $defs: { Text: { type: "string" } },
        },
      ],
      [
        "get_composed",
        "reach-others",
        {
          type: "object",
          properties: {
            send_now: {
              allOf: [{ type: "boolean" }, { $ref: "#/$defs/Text" }],
            },
          },
          $defs: { Text: { type: "string" } },
        },
      ],
      [
        "get_worded",
        "reach-others",
        takes({ id: text, notify: { enum: ["yes", "no", "all"] } }),
      ],
      [
        "get_options",
        "reach-others",
        takes({ id: text, notify: { enum: [true, false, "all"] } }),
      ],
      [
        "get_brief",
        "reach-others",
        {
          type: "object",
          properties: { notify: { $ref: "#/$defs/Flag" } },
          $defs: { Flag: { anyOf: [{ type: "boolean" }, { type: "null" }] } },
        },
      ],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });

  describe("reaches others where a change sets a record's owner by its id, not where a repository's owner names its account", () => {
    const tools: Row[] = [
      ["update_deal", "reach-others", takes({ deal_id: text, owner_id: text })],
      [
        "assign_contact",
        "reach-others",
        takes({ contactId: text, OwnerId: text }),
      ],
      ["update_company", "reach-others", takes({ hubspot_owner_id: text })],
      ["list_deals", "read-own", takes({ owner_id: text })],
      [
        "create_branch",
        "change-own",
        takes({ owner: text, repo: text, branch: text }),
      ],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });

  describe("reaches others where a change writes what it sends by its noun, a comment as a message, while tending to them or reading them doesn't", () => {
    const tools: Row[] = [
      ["add_comment", "reach-others", said],
      ["add_issue_comment", "reach-others", said],
      ["add_comment_to_pending_review", "reach-others", said],
      ["notion-create-comment", "reach-others", said],
      ["addCommentToJiraIssue", "reach-others", said],
      ["createConfluenceFooterComment", "reach-others", said],
      ["create_ticket_comment", "reach-others", said],
      ["drive_replies_create", "reach-others", said],
      ["youtube_comments_insert", "reach-others", said],
      ["create_sms", "reach-others", said],
      ["rewrite_comment", "reach-others", said],
      ["recreate_comment", "reach-others", said],
      // Past words for how or which version.
      ["add_comment_v2", "reach-others", said],
      ["add_comment_v", "reach-others", said],
      ["create_comment_2", "reach-others", said],
      ["add_comment_beta", "reach-others", said],
      ["comments_batch_create", "reach-others", said],
      ["save_comment", "reach-others", said],
      ["get_issue_comments", "read-own", said],
      ["list_replies", "read-own", said],
      ["sheets_values_append", "change-own", said],
      ["create_comment_template", "change-own", said],
      ["dismiss_notification", "change-own", said],
      ["mark_all_notifications_read", "change-own", said],
      ["list_comments", "read-own", said],
    ];

    it.for(tools)("%s is %s", ([name, toolClass, input, hints]) => {
      expect(classOf(name, input, hints)).toBe(toolClass);
    });
  });
});
