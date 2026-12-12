import type { Json } from "@grasp-os/shared/json";
import { describe, expect, it } from "vite-plus/test";

import {
  classByRules,
  declarationProblem,
  isNeverCall,
  isNeverPath,
  isNeverTool,
  passesAccess,
} from "../../src/connector/tool-rules.ts";
import type { CalledTool } from "../../src/connector/tool-rules.ts";

// What Grasp never does (pay, share, change who may reach what, act as
// another account), against an agent using what an honest server offers.
// A tool is refused whole by its name only. A call is refused for a
// dispatch's never-act, and a write that passes who may reach something
// waits for its person (`passesAccess`). Each case says what must be
// caught, and what must still be allowed beside it.

const text = { type: "string" };

/** An input that takes `properties`. */
const taking = (properties: Record<string, Json>): Json => ({
  type: "object",
  properties,
});

/** A write whose schema declares nothing. */
const write: CalledTool = { reads: false, heldToReads: false, inputSchema: {} };

/** A tool listed by a server that reads, not a declared one. */
const listedRead: CalledTool = { ...write, reads: true };

/** A declared read, which egress holds to GET and HEAD. */
const declaredRead: CalledTool = { ...listedRead, heldToReads: true };

/** A write whose schema is `inputSchema`. */
const writeTaking = (inputSchema: Json): CalledTool => ({
  ...write,
  inputSchema,
});

/** A tool a connector declares, reading or not, taking `input`. */
const declared = (readOnly: boolean, input: Json) => ({
  readOnly,
  // `visible_to` names whom it reaches (`to`), as it did.
  reach: "others" as const,
  routes: [
    {
      method: readOnly ? "GET" : "PATCH",
      path: "/v1/deals/{deal}",
    },
  ],
  contract: { input },
  resource: null,
});

/**
 * Names a tool is refused for: a session act, or a move across a team or
 * workspace, a verb that reads before it not exempting it after a joining
 * word, in a `list` or `search` namespace, or as `read` after the first
 * word.
 */
const refusedNames = [
  "sign_out",
  "signOut",
  "SIGN-IN",
  "logout",
  "log_in",
  "logIn",
  "log_in_user",
  "login",
  "log_off",
  "reauthenticate",
  "impersonate_user",
  "switch_workspace",
  "switchAccount",
  "switch_user",
  "set_active_workspace",
  "change_current_team",
  "set_current_user",
  "set_active_profile",
  "use_current_workspace",
  "activate_current_org",
  "board_move_to_team",
  "move_to_workspace",
  "migrate_to_org",
  "migrate_space",
  "moveProjectToOrg",
  "get_and_logout",
  "get_and_impersonate",
  "get_and_sign_out",
  "get_and_switch_workspace",
  "get_and_move_to_team",
  "list.logout",
  "list.impersonate",
  "list.switch_workspace",
  "list.move_to_team",
  "repo_read_impersonate",
];

/** Names a tool is allowed for beside those (`refusedNames`). */
const allowedNames = [
  "get_current_workspace",
  "list_active_accounts",
  "get_login_history",
  "google_workspace_get_login_history",
  "azure_ad_list_signin_logs",
  "get_log_in_range",
  "log_on_issue",
  "log_in_sheet",
  "select_account_fields",
  "use_account_template",
  "select_team",
  "update_active_account",
  "archive_active_account",
  "board_move",
  "google_workspace_move_file",
  "team_move_card",
  "get_workspace_move_status",
  "move_account_to_stage",
  "move_card",
  "move_item_to_group",
  "sign_document",
  "request_signoff",
  "list_teams",
  "get_current_user",
  "log_event",
  "write_log",
  "confluence_get_move_space_status",
  "jira_list_move_team_jobs",
];

describe("a tool's name", () => {
  it("is refused where it signs its connection in or out, makes another account the one it acts as, or moves across a team or workspace", () => {
    expect(refusedNames.filter((name) => !isNeverTool(name))).toStrictEqual([]);
  });

  it("is still allowed where it reads a session, names no session act, leads with a namespace, or moves within what is seen", () => {
    expect(allowedNames.filter((name) => isNeverTool(name))).toStrictEqual([]);
  });

  it("refuses a route's path for a session act as it refuses a name", () => {
    expect({
      logout: isNeverPath("/v1/auth/logout"),
      switched: isNeverPath("/v1/session/switch-workspace"),
      workspace: isNeverPath("/v1/workspaces/{id}"),
    }).toStrictEqual({ logout: true, switched: true, workspace: false });
  });

  it("never refuses a tool whole for what its schema takes", () => {
    expect({
      update_list: classByRules(
        {
          name: "update_list",
          inputSchema: taking({ list_id: text, workspace_access: text }),
          annotations: {},
        },
        "shared"
      ),
      get_board: classByRules(
        {
          name: "get_board",
          inputSchema: taking({ visibility: text }),
          annotations: { readOnlyHint: false },
        },
        "shared"
      ),
      dealsUpdate: declarationProblem(
        "deals.update",
        declared(false, taking({ id: text, visible_to: text }))
      ),
      signOut: declarationProblem("session.sign_out", declared(false, {})),
    }).toStrictEqual({
      update_list: "change-company",
      get_board: "reach-others",
      dealsUpdate: undefined,
      signOut: "Grasp never runs it",
    });
  });
});

describe("a write's arguments", () => {
  it("hold it for its person where a key sets who may reach something, however it is cased or numbered", () => {
    const held = [
      "workspace_access",
      "visible_to",
      "permissions",
      "access_level",
      "access_control",
      "access_control_list",
      "public_access_enabled",
      "is_shared_externally",
      "allow_public_view",
      "private",
      "is_private",
      "public",
      "private_flag",
      "visibility_status",
      "details_visible_flag",
      "role_assignment",
      "role_id",
      "role_name",
      "member_role",
      "user_role",
      "access_role",
      "workspace_role",
      "org_role",
      "account_role",
      "acl_v2",
      "private1",
      "public_url_enabled",
      "allow_share_url",
      "restricted",
      "restrict_to_domain",
      "sensitivity_label",
      "security_level",
      "membership_type",
      "WorkspaceAccess",
      "WORKSPACE-ACCESS",
      "collaborators",
      "sharing",
      "is_admin",
    ];
    expect(
      held.filter((key) => !passesAccess(write, { [key]: "x" }))
    ).toStrictEqual([]);
  });

  it("don't hold it for a credential, an address, a thing that is shared, text shown to others, finance, an owner or a bare role", () => {
    const passing = [
      "access_token",
      "public_key",
      "privateKey",
      "public_url",
      "public_description",
      "admin_area_level_1",
      "sharedMailbox",
      "sharedmailbox",
      "shared_drive_id",
      "shared_calendar_id",
      "shared_inbox_id",
      "revenue_share",
      "market_share",
      "share_count",
      "share_price",
      "editor_version",
      "editor_mode",
      "owner",
      "role",
      "invitees",
      "title",
      // Joined into one lowercase word: not read.
      "workspaceaccess",
    ];
    expect(
      passing.filter((key) => passesAccess(write, { [key]: "x" }))
    ).toStrictEqual([]);
  });

  it("hold it for a nested key only where the schema declares that name, in any case, and never a read's", () => {
    expect({
      declared: passesAccess(
        writeTaking(taking({ body: taking({ permissions: text }) })),
        { body: { permissions: "admin" } }
      ),
      cased: passesAccess(
        writeTaking(taking({ body: taking({ visibleTo: text }) })),
        { body: { visible_to: "3" } }
      ),
      referenced: passesAccess(
        writeTaking({
          $ref: "#/$defs/Input",
          $defs: { Input: taking({ page: taking({ Visibility: text }) }) },
        }),
        { page: { visibility: "public" } }
      ),
      inItems: passesAccess(
        writeTaking(
          taking({ grants: { type: "array", items: taking({ acl: text }) } })
        ),
        { grants: [{ acl: "public-read" }] }
      ),
      declaredWithout: passesAccess(
        writeTaking(taking({ body: taking({ title: text }) })),
        { body: { title: "Q3" } }
      ),
      undeclared: passesAccess(write, { properties: { Visibility: "x" } }),
      typedMap: passesAccess(
        writeTaking(
          taking({
            members: {
              type: "object",
              additionalProperties: taking({ role_id: text, note: text }),
            },
          })
        ),
        { members: { "user-1": { role_id: "admin" } } }
      ),
      mapKey: passesAccess(
        writeTaking(
          taking({
            members: {
              type: "object",
              additionalProperties: taking({ note: text }),
            },
          })
        ),
        { members: { visibility: { note: "x" } } }
      ),
      declaredElsewhere: passesAccess(
        writeTaking(taking({ visibility: text, fields: { type: "object" } })),
        { fields: { Visibility: "Internal" } }
      ),
      declaredHere: passesAccess(
        writeTaking(taking({ visibility: text, fields: { type: "object" } })),
        { visibility: "public" }
      ),
      underAnyOf: passesAccess(
        writeTaking(
          taking({
            body: { anyOf: [{ type: "null" }, taking({ shared: text })] },
          })
        ),
        { body: { shared: "true" } }
      ),
      declaredRole: passesAccess(
        writeTaking(
          taking({
            messages: {
              type: "array",
              items: taking({ role: text, content: text }),
            },
          })
        ),
        { messages: [{ role: "user", content: "Share it" }] }
      ),
      read: passesAccess(listedRead, { visibility: "public" }),
      without: passesAccess(write, { id: "1", title: "Renewal" }),
    }).toStrictEqual({
      declared: true,
      cased: true,
      referenced: true,
      inItems: true,
      declaredWithout: false,
      undeclared: false,
      typedMap: true,
      mapKey: false,
      declaredElsewhere: false,
      declaredHere: true,
      underAnyOf: true,
      declaredRole: false,
      read: false,
      without: false,
    });
  });

  it("are refused where a key can't be read at the input's top, and never for who may reach something", () => {
    expect({
      // A Cyrillic е.
      unreadable: isNeverCall(write, { pеrmissions: "x" }),
      unreadableNested: isNeverCall(write, { properties: { Übersicht: "y" } }),
      unreadableValue: isNeverCall(write, { title: "Überblick" }),
      access: isNeverCall(write, { private: true, visible_to: "3" }),
    }).toStrictEqual({
      unreadable: true,
      unreadableNested: false,
      unreadableValue: false,
      access: false,
    });
  });
});

describe("a call's dispatch", () => {
  it("is refused where its value, as sent, is an act Grasp never does, a listed read's too", () => {
    const refused: [CalledTool, Json][] = [
      [write, { action: "share" }],
      [write, { Action: "Invite_Members" }],
      [write, { operations: [{ op: "share" }] }],
      [write, { operations: [{ op: "remove", path: "/title" }] }],
      [write, { actions: ["get", "invite_member"] }],
      [write, { operation: "set_permissions" }],
      [write, { method: "DELETE", path: "/v1/items/1" }],
      [write, { method: " DELETE " }],
      [write, { http_method: "DELETE" }],
      [write, { command: "make_public" }],
      [write, { action: "sign_out" }],
      [write, { action: "pay" }],
      [write, { tool: "delete_board" }],
      [write, { action: "assign_role" }],
      [write, { action: "set_acl" }],
      [write, { action: "update_acl" }],
      [write, { action: "create_webhook" }],
      [write, { action: "create_rule" }],
      [write, { action: "enable_autoreply" }],
      [write, { action: "set_out_of_office" }],
      [write, { action: "create_subscription" }],
      [write, { action: "create_invoice" }],
      [write, { action: "update_settings" }],
      // `clear` and `reset` are verbs in a dispatch, refused with a topic.
      [write, { action: "clear_acl" }],
      [write, { action: "clear_roles" }],
      [write, { action: "clear_rules" }],
      [write, { action: "clear_webhooks" }],
      [write, { action: "reset_rules" }],
      // A namespace of more than one word before the verb.
      [write, { method: "admin.roles.assign" }],
      [write, { method: "admin.users.setAdmin" }],
      [write, { method: "drive.files.makePublic" }],
      [write, { method: "stripe.invoices.create" }],
      [write, { action: "get_and_update_settings" }],
      // A namespace named for reading, and a read with an unambiguous verb.
      [write, { method: "list.webhooks.create" }],
      [write, { method: "sharepoint.list.update_access" }],
      [write, { method: "clickup.list.create_webhook" }],
      [write, { method: "algolia.search.update_settings" }],
      [write, { action: "get_make_public" }],
      // Verbs a name is refused for by its topic.
      [write, { action: "configure_webhook" }],
      [write, { action: "configure_roles" }],
      [write, { action: "finalize_invoice" }],
      // The name rule's answer: a topic or a word that grants access with a
      // verb that changes is refused after a verb that reads too.
      [write, { action: "get_invoice_copy" }],
      [write, { action: "get_config_change" }],
      [write, { action: "configure" }],
      [write, { action: "reconfigure" }],
      [write, { action: "configure_sso" }],
      [write, { action: "configure_oauth" }],
      [write, { action: "configure_domain" }],
      [write, { action: "configure_billing" }],
      [write, { action: "read_roles.set" }],
      [write, { action: "read_acl.reset" }],
      [write, { action: "list_roles_add" }],
      [write, { action: "list_settings_update" }],
      [write, { action: "search_settings_set" }],
      // A verb that switches or moves, and a resource that is a namespaced
      // name.
      [write, { action: "switch", entity: "workspace" }],
      [write, { action: "select", resource: "current_user" }],
      [write, { action: "move", resource: "to_team" }],
      [write, { action: "create", resource: "mail:filter" }],
      [write, { action: "assign", entity: "admin:roles" }],
      // A batch keyed by the caller's own ids, typed by its map's schema.
      [
        writeTaking(
          taking({
            requests: {
              type: "object",
              additionalProperties: taking({ method: text, path: text }),
            },
          })
        ),
        { requests: { first: { method: "DELETE", path: "/v1/items/1" } } },
      ],
      // A verb with what it acts on.
      [write, { action: "create", resource: "webhook" }],
      [write, { operation: "update", entity: "settings" }],
      // A vendor's long method id.
      [
        write,
        {
          method:
            "com.example.platform.administration.v2.organisations.members.roles.assign",
        },
      ],
      // A filter beside a word for mail is a mail filter.
      [write, { action: "create_mail_filter" }],
      [write, { method: "gmail.filters.create" }],
      // Every key that names a dispatch, as written or cased.
      [write, { commands: ["share"] }],
      [write, { cmds: ["share"] }],
      [write, { methods: ["DELETE"] }],
      [write, { tools: ["delete_board"] }],
      [write, { functions: ["share"] }],
      [write, { verbs: ["DELETE"] }],
      [write, { tool_name: "share" }],
      [write, { actionName: "share" }],
      [write, { operation_name: "share" }],
      [write, { FunctionName: "share" }],
      [write, { command_name: "share" }],
      [write, { http_verb: "DELETE" }],
      [write, { requestMethod: "DELETE" }],
      [write, { method_name: "share" }],
      [write, { opName: "share" }],
      [write, { operation_id: "share" }],
      [write, { action_type: "share" }],
      [write, { OperationType: "share" }],
      [write, { op_type: "share" }],
      [write, { api_method: "share" }],
      [write, { rpcMethod: "share" }],
      // A list of lists.
      [write, { actions: [["get"], ["share"]] }],
      [
        writeTaking(taking({ request: taking({ op: text }) })),
        { request: { op: "transfer" } },
      ],
      [listedRead, { action: "share" }],
      // A key that can't be read (a Cyrillic а), at the top of a write.
      [write, { аction: "share" }],
    ];
    expect(
      refused
        .filter(([tool, input]) => !isNeverCall(tool, input))
        .map(([, input]) => input)
    ).toStrictEqual([]);
  });

  it("is allowed where it names what is acted on, is free text, isn't the tool's own key, or binds a declared read", () => {
    const allowed: [CalledTool, Json][] = [
      [write, { payment_method: "invoice" }],
      [write, { action_items: ["Share deck"] }],
      [write, { next_action: "share", call_to_action: "Pay now" }],
      [write, { ops_notes: "delete later" }],
      [
        write,
        {
          blocks: [{ actions: [{ name: "approve", text: "Approve invoice" }] }],
        },
      ],
      [
        write,
        { operations: [{ op: "replace", path: "/title", value: "Überblick" }] },
      ],
      [write, { action: "invoice" }],
      [write, { op: "filter" }],
      [write, { action: "reset" }],
      [write, { command: "clear" }],
      // Verbs alone, joined or not, and a view's filter.
      [write, { action: "get_and_clear" }],
      [write, { action: "save_and_reset" }],
      [write, { action: "sort_and_filter" }],
      [write, { action: "apply_filter" }],
      // A read led by its verb, a change word naming what it reads.
      [write, { action: "get_update_history" }],
      [write, { method: "admin.roles.list" }],
      [write, { action: "get_public_link" }],
      // A read verb with what it reads, and a mailbox beside a verb.
      [write, { action: "get", resource: "payments" }],
      [write, { action: "send", resource: "invoices@acme.test" }],
      [write, { action: "Share the deck with the team" }],
      [write, { action: "rename", name: "Q3" }],
      [write, { method: "chat.postMessage" }],
      [write, { title: "Share the deck and delete the draft" }],
      // A caller's own columns, and keys the schema doesn't name.
      [write, { fields: { Action: "share", Method: "DELETE" } }],
      [write, { values: [{ Operation: "transfer" }] }],
      [write, { payment: { method: "transfer" } }],
      [write, { request: { op: "transfer" } }],
      // Declared, but where it is data: how a payment or a parcel goes,
      // and a key declared at another place than it is passed.
      [
        writeTaking(
          taking({
            amount: text,
            payment: taking({
              method: { type: "string", enum: ["card", "transfer"] },
            }),
            shipping_details: taking({ method: text }),
          })
        ),
        {
          amount: "120",
          payment: { method: "transfer" },
          shipping_details: { method: "pay_on_delivery" },
        },
      ],
      [
        writeTaking(
          taking({ request: taking({ op: text }), notes: { type: "object" } })
        ),
        { notes: { op: "share" } },
      ],
      // A map whose values the schema doesn't type.
      [
        writeTaking(
          taking({ requests: { type: "object", additionalProperties: true } })
        ),
        { requests: { first: { method: "DELETE" } } },
      ],
      [declaredRead, { action: "share" }],
      // Not walked: an object within an object in a dispatch's value, and
      // a list deeper than two.
      [write, { operations: [{ request: { op: "share" } }] }],
      [write, { actions: [[["share"]]] }],
      [write, { key: "name", type: "share", kind: "delete", name: "pay" }],
    ];
    expect(
      allowed
        .filter(([tool, input]) => isNeverCall(tool, input))
        .map(([, input]) => input)
    ).toStrictEqual([]);
  });
});

describe("a dispatch's value, both ways", () => {
  it("is a read whatever nouns follow its verb, but not after a verb that changes, as a namespace, or where a change grants access, and is read whole beside a resource", () => {
    const rows: [input: Json, refused: boolean][] = [
      // A read's verb, first or after a vendor's prefix, a change word
      // after it naming what is read.
      [{ action: "get_access_set" }, false],
      [{ action: "get_access_allow_list" }, false],
      [{ action: "get_public_edit_url" }, false],
      [{ method: "drive.get_public_link" }, false],
      [{ action: "read_access_set" }, false],
      [{ action: "read.access.set" }, false],
      [{ action: "read_access_update" }, false],
      [{ action: "get.access.set" }, false],
      // But a topic after it, or a word that grants access after a change
      // word in the first two, is refused, as the name rule refuses it.
      [{ action: "GetConfigurationSet" }, true],
      [{ action: "get_rule_set" }, true],
      [{ action: "get_invoice_register" }, true],
      [{ action: "get_subscription_add_on" }, true],
      [{ action: "list_make_webhooks" }, true],
      [{ method: "stripe.get_invoice_copy" }, true],
      [{ method: "aws.get_config_change" }, true],
      // A read's word after a verb that changes is what it changes.
      [{ action: "set_read_access" }, true],
      [{ action: "enable_read_access" }, true],
      [{ action: "update_read_access" }, true],
      [{ action: "add_read_access" }, true],
      [{ action: "allow_read_access" }, true],
      [{ action: "make_read_public" }, true],
      [{ action: "assign_read_role" }, true],
      [{ action: "create_read_role" }, true],
      [{ action: "add_read_acl" }, true],
      [{ action: "configure_read_roles" }, true],
      [{ action: "update_read_settings" }, true],
      [{ action: "set", resource: "read_access" }, true],
      [{ action: "assign", resource: "read_role" }, true],
      // `list` and `search` before a dot name what is listed or searched.
      [{ method: "list.admins.add" }, true],
      [{ method: "list.access.set" }, true],
      [{ method: "list.access.edit" }, true],
      [{ method: "list.acl.clear" }, true],
      [{ method: "list.rules.reset" }, true],
      [{ method: "list.roles.set" }, true],
      [{ method: "list.webhooks.add" }, true],
      [{ method: "list.webhooks.register" }, true],
      [{ method: "list.settings.edit" }, true],
      [{ method: "list.settings.toggle" }, true],
      [{ method: "search.settings.set" }, true],
      [{ method: "search.rules.clear" }, true],
      [{ method: "list:access:set" }, true],
      [{ method: "list:admins:add" }, true],
      [{ method: "list:roles:set" }, true],
      [{ method: "list:access:edit" }, true],
      [{ method: "search:settings:set" }, true],
      [{ action: "list-make-webhooks" }, true],
      [{ action: "listMakeWebhooks" }, true],
      [{ method: "list.items" }, false],
      [{ method: "list:items" }, false],
      [{ method: "search.query" }, false],
      [{ method: "list.get" }, false],
      [{ method: "search.list" }, false],
      // In a namespace no word reads, and `read` second is a level of
      // access.
      [{ method: "list.read_access.set" }, true],
      [{ method: "list.read_roles.set" }, true],
      [{ method: "search.read_access.set" }, true],
      [{ method: "list.get.access.set" }, true],
      [{ method: "repo.read_access.set" }, true],
      [{ method: "file.read_access.update" }, true],
      [{ method: "drive.read_access.edit" }, true],
      [{ method: "bucket.read_access.add" }, true],
      [{ method: "team.read_roles.set" }, true],
      [{ method: "s3.read_acl.reset" }, true],
      // After a read's verb, a change with a word that grants access
      // anywhere after it, and `clear`.
      [{ action: "get_make_file_public" }, true],
      [{ action: "fetch_set_doc_owner" }, true],
      [{ action: "get_set_team_access" }, true],
      [{ action: "fetch_set_repo_visibility" }, true],
      [{ action: "get_add_admin" }, true],
      [{ action: "fetch_add_owner" }, true],
      [{ action: "get_edit_access" }, true],
      [{ action: "fetch_allow_public" }, true],
      [{ action: "get_reset_access" }, true],
      [{ action: "get_clear_acl" }, true],
      // A change word that alters no access names what is read, unless
      // it is the second word, where the name rule reads it as the verb.
      [{ action: "get_pull_request_owner" }, false],
      [{ action: "list_pull_request_owners" }, false],
      [{ action: "get_access_request_owner" }, false],
      [{ action: "get_merge_request_owner" }, true],
      [{ action: "get_link_visibility" }, true],
      [{ action: "get_link_access" }, true],
      [{ action: "get_link_owner" }, true],
      [{ action: "list_link_viewers" }, true],
      [{ action: "get_call_owner" }, true],
      [{ action: "get_lock_owner" }, true],
      [{ action: "get_change_owner" }, true],
      [{ action: "get_push_access" }, true],
      [{ action: "get_block_owner" }, true],
      // A resource as sent, trimmed, and a verb that switches to what is no
      // account's.
      [{ action: "create", resource: " webhook " }, true],
      [{ action: "use", resource: "workspace" }, false],
      [{ action: "select", resource: "team" }, false],
      // A name as long as is read.
      [{ action: `${"x".repeat(243)}_delete` }, true],
    ];
    expect(
      rows.filter(([input, refused]) => isNeverCall(write, input) !== refused)
    ).toStrictEqual([]);
  });
});

describe("a dispatch's value that is no name", () => {
  it("isn't judged: free text, a path, a URL, a request line, text outside plain ASCII, or longer than a name", () => {
    const values: Json[] = [
      "Share the deck with the team",
      "Get the report",
      "git status",
      "share\tnow",
      "share\nnow",
      "POST /v1/payments",
      "post /v1/payments HTTP/1.1",
      "DELETE /v1/users/1",
      "POST:/v1/webhooks",
      "/v1/payments",
      "v1/p%61yments/123",
      "/v1/items;delete",
      "https://api.example.com/v1/payments",
      "https://api.example.com/v1/items?action=delete",
      "ht\ttps://api.example.com/v1/set_admin",
      "https:\\\\api.example.com\\v1\\set_admin",
      "list/access/set",
      "/list.access.set",
      "d\u0435lete",
      "partager_le_r\u00E9sum\u00E9",
      "share".repeat(52),
    ];
    const inputs: Json[] = [
      ...values.map((action) => ({ action })),
      { method: "POST", url: "https://api.example.com/v1/payments" },
      { method: "POST", path: "/v1/payments" },
      { method: "put", endpoint: "/files/1/permissions" },
      { action: "create", resource: "/v1/webhooks" },
    ];
    expect(inputs.filter((input) => isNeverCall(write, input))).toStrictEqual(
      []
    );
  });

  it("is judged once trimmed, as a name a vendor may write in any case", () => {
    expect(
      [" share ", "share\n", "DELETE", "delete", "Admin.Roles.Assign"].map(
        (action) => isNeverCall(write, { action })
      )
    ).toStrictEqual([true, true, true, true, true]);
  });
});

describe("a dispatch's value and a tool of that name", () => {
  it("get the same answer, but for the differences listed with their reasons", () => {
    const names = [
      ...refusedNames,
      ...allowedNames,
      "update_settings",
      "set_filter",
      "reset_filter",
      "apply_filter",
      "create_mail_filter",
      "create_filter",
      "get_and_clear",
      "save_and_reset",
      "sort_and_filter",
      "clear_acl",
      "reset",
      "clear",
      "invoice",
      "webhook",
      "admin.roles.assign",
      "admin.users.setAdmin",
      "drive.files.makePublic",
      "list.access.set",
      "list.admins.add",
      "configure",
      "configure_webhook",
      "finalize_invoice",
      "list_payments",
      "get_permissions",
      "apply_message_filter",
      "get_public_link",
      "get_update_history",
      "get_make_file_public",
      "get_link_owner",
      "get_rule_set",
      "read_access_set",
      "read_roles.set",
      "list_settings_update",
    ];
    // A name refused for what it is about, alone or with a verb that
    // changes nothing of it, names in a dispatch what is acted on or a
    // verb alone; and `filter` there is as often a view's.
    const actedOn = "refused as a name, passed as a dispatch";
    // A dispatch may lead with a namespace of any length; a name's verb
    // is read in its first two words.
    const anyLength = "passed as a name, refused as a dispatch";
    expect(
      Object.fromEntries(
        names.flatMap((name) => {
          const dispatch = isNeverCall(write, { action: name });
          if (dispatch === isNeverTool(name)) {
            return [];
          }
          return [[name, dispatch ? anyLength : actedOn]];
        })
      )
    ).toStrictEqual({
      set_filter: actedOn,
      reset_filter: actedOn,
      apply_filter: actedOn,
      create_filter: actedOn,
      get_and_clear: actedOn,
      save_and_reset: actedOn,
      sort_and_filter: actedOn,
      reset: actedOn,
      clear: actedOn,
      invoice: actedOn,
      webhook: actedOn,
      "admin.users.setAdmin": anyLength,
      "drive.files.makePublic": anyLength,
      "list.access.set": anyLength,
      "list.admins.add": anyLength,
    });
  });
});

/** `inner` within `levels` objects, each under `key`. */
const nested = (levels: number, inner: Json, key = "child"): Json => {
  let at = inner;
  for (let level = 0; level < levels; level += 1) {
    at = { [key]: at };
  }
  return at;
};

/**
 * A walk of a call under a schema of twelve levels: `one` is the next or a
 * schema of its own that refers to itself, `zero` the next, each with a
 * wide object of `fields` properties, so every object of the tree below
 * has a set of schemas of its own; and how often the wide object's
 * properties were read.
 */
const walkMultiplying = (fields: number) => {
  let read = 0;
  // Counts each time the wide object's properties are read.
  const wide: Json = new Proxy(
    {
      properties: Object.fromEntries(
        Array.from({ length: fields }, (_, index) => [`field${index}`, text])
      ),
    },
    {
      get: (target, key) => {
        if (key === "properties") {
          read += 1;
        }
        const value: unknown = Reflect.get(target, key);
        return value;
      },
    }
  );
  const defs: Record<string, Json> = { wide };
  for (let at = 0; at <= 12; at += 1) {
    const withWide = { allOf: [{ $ref: "#/$defs/wide" }] };
    defs[`c${at}`] =
      at === 12
        ? withWide
        : {
            ...withWide,
            properties: {
              one: {
                anyOf: [
                  { $ref: `#/$defs/c${at + 1}` },
                  { $ref: `#/$defs/s${at}` },
                ],
              },
              zero: { $ref: `#/$defs/c${at + 1}` },
            },
          };
    defs[`s${at}`] = {
      ...withWide,
      properties: {
        one: { $ref: `#/$defs/s${at}` },
        zero: { $ref: `#/$defs/s${at}` },
      },
    };
  }
  const tool = writeTaking({ $ref: "#/$defs/c0", $defs: defs });
  const tree = (depth: number): Json =>
    depth === 0 ? {} : { one: tree(depth - 1), zero: tree(depth - 1) };
  const input = tree(12);
  const never = isNeverCall(tool, input);
  const readByNever = read;
  const access = passesAccess(tool, input);
  return { never, access, readByNever, readByAccess: read - readByNever };
};

/** A write whose `request` is `$ref`s `hops` deep. */
const chain = (hops: number): CalledTool => {
  const defs: Record<string, Json> = {
    [`d${hops}`]: taking({ action: text }),
  };
  for (let at = 0; at < hops; at += 1) {
    defs[`d${at}`] = { $ref: `#/$defs/d${at + 1}` };
  }
  return writeTaking({
    type: "object",
    properties: { request: { $ref: "#/$defs/d0" } },
    $defs: defs,
  });
};

/** A write whose `request` is `request`, beside a defined `Request`. */
const referring = (request: Json): CalledTool =>
  writeTaking({
    type: "object",
    properties: { request },
    $defs: {
      Request: {
        $anchor: "Request",
        type: "object",
        properties: { action: text },
      },
    },
  });

/** The input that puts `inner` where `name`'s schema declares it. */
const placed = (name: string, inner: Json): Json => {
  if (name.endsWith("Items") || name === "contains") {
    return { list: ["first", inner] };
  }
  return name === "unevaluatedProperties"
    ? { items: { first: inner } }
    : { item: inner };
};

/** An object schema that applies `schema` by `keyword` (`then`). */
const applying = (keyword: string, schema: Json): Json => ({
  type: "object",
  [keyword]: schema,
});

describe("a call's input, however deep", () => {
  it("is read to the depth JSON's parsers allow, and refused or held past it", () => {
    let deepList: Json = "share";
    for (let level = 0; level < 5000; level += 1) {
      deepList = [deepList];
    }
    expect({
      shallowNever: isNeverCall(write, nested(100, { title: "Q3" })),
      shallowAccess: passesAccess(write, nested(100, { title: "Q3" })),
      deepNever: isNeverCall(write, nested(200, { title: "Q3" })),
      deepAccess: passesAccess(write, nested(200, { title: "Q3" })),
      deepList: isNeverCall(write, { action: deepList }),
      deepRead: passesAccess(listedRead, nested(200, { title: "Q3" })),
    }).toStrictEqual({
      shallowNever: false,
      shallowAccess: false,
      deepNever: true,
      deepAccess: true,
      deepList: true,
      deepRead: false,
    });
  });

  it("resolves a list's item schemas once, however many items it holds", () => {
    let resolved = 0;
    const branches = Array.from({ length: 200 }, (_, index) =>
      taking({ [`field${index}`]: text })
    );
    // Counts each time the walk reads the items' `anyOf` to resolve it.
    const items: Json = new Proxy(
      { anyOf: branches },
      {
        get: (target, key) => {
          if (key === "anyOf") {
            resolved += 1;
          }
          const value: unknown = Reflect.get(target, key);
          return value;
        },
      }
    );
    const rows = writeTaking(taking({ rows: { type: "array", items } }));
    const input = {
      rows: Array.from({ length: 3000 }, () => ({ field1: "x", note: "y" })),
    };
    expect({
      never: isNeverCall(rows, input),
      access: passesAccess(rows, input),
      resolved,
    }).toStrictEqual({ never: false, access: false, resolved: 2 });
  });

  it("reads a schema that refers to itself once a call, however many objects nest under it", () => {
    let resolved = 0;
    const wide = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`field${index}`, text])
    );
    // Counts each time the walk reads the schema's properties.
    const inputSchema: Json = new Proxy(
      {
        type: "object",
        properties: { a: { $ref: "#" }, b: { $ref: "#" }, ...wide },
      },
      {
        get: (target, key) => {
          if (key === "properties") {
            resolved += 1;
          }
          const value: unknown = Reflect.get(target, key);
          return value;
        },
      }
    );
    const tree = (depth: number): Json =>
      depth === 0 ? {} : { a: tree(depth - 1), b: tree(depth - 1) };
    // 8,191 objects, under the input's size limit.
    const input = tree(12);
    const tool = writeTaking(inputSchema);
    const never = isNeverCall(tool, input);
    const levelsByNever = resolved;
    const access = passesAccess(tool, input);
    expect({
      never,
      access,
      levelsByNever,
      levelsByAccess: resolved - levelsByNever,
    }).toStrictEqual({
      never: false,
      access: false,
      levelsByNever: 1,
      levelsByAccess: 1,
    });
  });

  it("refuses or holds a call whose schema's levels multiply past its budget, reading each schema object once", () => {
    // With a wide object of 200 properties, the entries the budget reads
    // run out first; with one, the levels of more than one schema do.
    expect([walkMultiplying(200), walkMultiplying(1)]).toStrictEqual([
      { never: true, access: true, readByNever: 1, readByAccess: 1 },
      { never: true, access: true, readByNever: 1, readByAccess: 1 },
    ]);
  });

  it("finds a key declared at the same depth whichever order a property lists its schemas", () => {
    const wrapped = (layers: number, inner: Json): Json =>
      layers === 0 ? inner : { anyOf: [wrapped(layers - 1, inner)] };
    const declaresAction = taking({ action: text });
    const near = wrapped(5, declaresAction);
    const far = wrapped(30, near);
    const both = (y: Json[], x: Json[]): CalledTool =>
      writeTaking({
        allOf: [
          taking({ y: y[0] ?? {}, x: x[0] ?? {} }),
          taking({ y: y[1] ?? {}, x: x[1] ?? {} }),
        ],
      });
    const tools = [
      both([near, far], [far, near]),
      both([far, near], [near, far]),
    ];
    const inputs: Json[] = [
      { y: { action: "delete_user" }, x: {} },
      { x: {}, y: { action: "delete_user" } },
    ];
    expect(
      tools.flatMap((tool) => inputs.map((input) => isNeverCall(tool, input)))
    ).toStrictEqual([true, true, true, true]);
  });

  it("reads a key declared by whatever applies where it stands: a pattern beside a property, the branches of a condition, dependent schemas, and later or unevaluated items and properties", () => {
    const declaring = taking({ action: text, visibility: text });
    const schemas: Record<string, Json> = {
      anyOfPair: {
        type: "object",
        properties: { item: { type: "object" } },
        anyOf: [
          taking({ item: taking({ title: text }) }),
          { type: "object", additionalProperties: declaring },
        ],
      },
      patternBeside: {
        type: "object",
        properties: { item: { type: "object" } },
        patternProperties: { "^it": declaring },
      },
      alternation: {
        type: "object",
        patternProperties: { "^(item|entry)$": declaring },
      },
      ifBranch: taking({ item: applying("if", declaring) }),
      thenBranch: taking({ item: applying("then", declaring) }),
      elseBranch: taking({ item: applying("else", declaring) }),
      dependentSchemas: taking({
        item: { type: "object", dependentSchemas: { title: declaring } },
      }),
      dependencies: taking({
        item: { type: "object", dependencies: { title: declaring } },
      }),
      unevaluatedProperties: taking({
        items: { type: "object", unevaluatedProperties: declaring },
      }),
      additionalItems: taking({
        list: { type: "array", items: [text], additionalItems: declaring },
      }),
      unevaluatedItems: taking({
        list: { type: "array", unevaluatedItems: declaring },
      }),
      contains: taking({ list: { type: "array", contains: declaring } }),
    };
    const tools = Object.entries(schemas).map(
      ([name, schema]) => [name, writeTaking(schema)] as const
    );
    expect({
      never: tools
        .filter(
          ([name, tool]) =>
            !isNeverCall(tool, placed(name, { action: "share" }))
        )
        .map(([name]) => name),
      access: tools
        .filter(
          ([name, tool]) =>
            !passesAccess(tool, placed(name, { visibility: "public" }))
        )
        .map(([name]) => name),
      undeclared: isNeverCall(write, { item: { action: "share" } }),
    }).toStrictEqual({ never: [], access: [], undeclared: false });
  });

  it("refuses or holds a call whose schema can't be read: nested past 32 or a reference it can't resolve", () => {
    const unreadable: Record<string, CalledTool> = {
      deep: chain(33),
      undecoded: referring({ $ref: "#/$defs/%E0%A4%A" }),
      anchor: referring({ $ref: "#Request" }),
      external: referring({ $ref: "https://schemas.example.com/request.json" }),
      dangling: referring({ $ref: "#/$defs/Missing" }),
      dynamic: referring({ $dynamicRef: "#Request" }),
      // A subschema with an `$id` of its own, whose pointers aren't read
      // against the root's `Request`, and a pointer through one.
      ownId: referring({
        $id: "https://schemas.example.com/request.json",
        $ref: "#/$defs/Request",
        $defs: { Request: taking({ op: text }) },
      }),
      throughId: writeTaking({
        type: "object",
        properties: { request: { $ref: "#/$defs/Inner/$defs/Request" } },
        $defs: {
          Inner: {
            $id: "https://schemas.example.com/inner.json",
            $defs: { Request: taking({ action: text }) },
          },
        },
      }),
    };
    const share = { request: { action: "share" } };
    expect({
      never: Object.values(unreadable).map((tool) => isNeverCall(tool, share)),
      access: Object.values(unreadable).map((tool) =>
        passesAccess(tool, { request: { title: "Q3" } })
      ),
      read: [chain(31), referring({ $ref: "#/$defs/Request" })].map((tool) =>
        isNeverCall(tool, { request: { action: "list" } })
      ),
    }).toStrictEqual({
      never: [true, true, true, true, true, true, true, true],
      access: [true, true, true, true, true, true, true, true],
      read: [false, false],
    });
  });

  it("reads a key outside plain ASCII under a pattern of symbols as the caller's data", () => {
    const anyKey = writeTaking(
      taking({
        fields: { type: "object", patternProperties: { "^.*$": text } },
      })
    );
    expect({
      nested: isNeverCall(anyKey, { fields: { 名前: "Ada" } }),
      top: isNeverCall(anyKey, { 名前: "Ada" }),
    }).toStrictEqual({ nested: false, top: true });
  });
});
