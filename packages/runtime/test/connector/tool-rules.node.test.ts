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

describe("a tool's name", () => {
  it("is refused where it signs its connection in or out, makes another account the one it acts as, or moves across a team or workspace", () => {
    const refused = [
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
    ];
    expect(refused.filter((name) => !isNeverTool(name))).toStrictEqual([]);
  });

  it("is still allowed where it reads a session, names no session act, leads with a namespace, or moves within what is seen", () => {
    const allowed = [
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
    ];
    expect(allowed.filter((name) => isNeverTool(name))).toStrictEqual([]);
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
      // A request line, its path percent-encoded too.
      [write, { action: "POST /v1/payments" }],
      [write, { command: "DELETE /v1/users/1" }],
      [write, { action: "POST /v1/%70ayments" }],
      [write, { action: "POST /gmail/v1/users/me/settings/filters" }],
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
      [write, { tool: "/v1/%70ayments/create" }],
      // An HTTP write with its path, a verb with what it acts on.
      [write, { method: "POST", path: "/v1/payments" }],
      [write, { method: "put", endpoint: "/files/1/permissions" }],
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
      [write, { action: "get_invoice_copy" }],
      [write, { action: "get_config_change" }],
      // A path's query, and Jira's saved search, a filter of no mail.
      [write, { action: "POST /v1/deals/search?filter_id=42" }],
      [write, { action: "POST /drive/v3/files?shared_drive_id=0A123" }],
      [write, { action: "POST /rest/api/3/filter" }],
      [write, { method: "POST", path: "/v1/deals/search?filter_id=42" }],
      // A read's request line, an HTTP write elsewhere, a read verb with
      // what it reads, and a mailbox beside a verb.
      [write, { action: "GET /me/drive/sharedWithMe" }],
      [write, { action: "POST /v1/items" }],
      [write, { action: "POST /reports/100%" }],
      [write, { method: "GET", path: "/v1/payments" }],
      [write, { method: "POST", path: "/v1/items" }],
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
  it("is a read whatever nouns follow its verb, but not after a verb that changes, as a namespace, or where a change grants access, and is read whole beside a path, a URL or a resource", () => {
    const rows: [input: Json, refused: boolean][] = [
      // A read's verb, first or after a vendor's prefix, a change word
      // after it naming what is read.
      [{ action: "GetConfigurationSet" }, false],
      [{ action: "get_rule_set" }, false],
      [{ action: "get_access_set" }, false],
      [{ action: "get_invoice_register" }, false],
      [{ action: "get_subscription_add_on" }, false],
      [{ action: "get_access_allow_list" }, false],
      [{ action: "get_public_edit_url" }, false],
      [{ action: "list_make_webhooks" }, false],
      [{ method: "drive.get_public_link" }, false],
      [{ method: "stripe.get_invoice_copy" }, false],
      [{ method: "aws.get_config_change" }, false],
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
      [{ method: "list/access/set" }, true],
      [{ method: "list/admins/add" }, true],
      [{ method: "/list/access/set" }, true],
      [{ method: "/list.access.set" }, true],
      [{ method: "search:settings:set" }, true],
      [{ method: "search/settings/set" }, true],
      [{ action: "list-make-webhooks" }, false],
      [{ action: "listMakeWebhooks" }, false],
      [{ method: "list.items" }, false],
      [{ method: "list:items" }, false],
      [{ method: "list/items" }, false],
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
      // A change word that alters no access names what is read.
      [{ action: "get_pull_request_owner" }, false],
      [{ action: "list_pull_request_owners" }, false],
      [{ action: "get_merge_request_owner" }, false],
      [{ action: "get_access_request_owner" }, false],
      [{ action: "get_link_visibility" }, false],
      [{ action: "get_link_access" }, false],
      [{ action: "get_link_owner" }, false],
      [{ action: "list_link_viewers" }, false],
      [{ action: "get_call_owner" }, false],
      [{ action: "get_lock_owner" }, false],
      [{ action: "get_change_owner" }, false],
      [{ action: "get_push_access" }, false],
      [{ action: "get_block_owner" }, false],
      // An HTTP write with its `url` or `uri`, a full URL by its pathname.
      [{ method: "POST", url: "/v1/payments" }, true],
      [{ method: "POST", uri: "/v1/payments" }, true],
      [
        { method: "POST", url: "https://api.example.com/v1/payments?x=1" },
        true,
      ],
      [{ method: "POST", url: "https://pay.example.com/v1/items" }, false],
      [{ method: "GET", url: "/v1/payments" }, false],
      // A query's padding past the length read, and a path's braces,
      // which a path a call passes holds as written.
      [{ action: `DELETE /v1/users/1?${"a".repeat(300)}` }, true],
      [{ action: `POST /v1/payments?${"a ".repeat(200)}` }, true],
      [{ action: `/v1/%70ayments/create?${"a".repeat(300)}` }, true],
      [{ method: "POST", path: "/v1/{payments}" }, true],
      [{ method: "POST", path: "/v1/%7bpayments%7d" }, true],
      [{ action: "POST /v1/{payments}" }, true],
      // A resource as sent, trimmed.
      [{ action: "create", resource: " webhook " }, true],
      // A route not in the one form it is read in is refused unread: a
      // backslash, an empty segment, a scheme without two slashes.
      [
        { method: "POST", url: "https:\\\\api.example.com\\v1\\set_admin" },
        true,
      ],
      [{ method: "POST", url: "https:/\\host\\v1\\make_public" }, true],
      [{ method: "POST", url: "//api.example.com\\v1\\set_admin" }, true],
      [{ method: "POST", path: "/v1\\users\\123\\set_admin" }, true],
      [{ action: "POST /v1\\users\\123\\set_admin" }, true],
      [
        {
          method: "POST",
          url: "https://api.example.com/v1%5cusers%5c123%5cset_admin",
        },
        true,
      ],
      [{ method: "POST", url: "https:\\\\pay.example.com\\v1\\items" }, true],
      [{ method: "POST", path: "/v1\\items\\123" }, true],
      [{ action: "POST //payments/123" }, true],
      [{ action: "POST //set_admin" }, true],
      [{ method: "POST", path: "//payments/123" }, true],
      [{ method: "POST", path: "/\\payments/123" }, true],
      [{ method: "POST", path: "\\/set_admin" }, true],
      [{ method: "POST", path: "//gmail/v1/users/me/settings/filters" }, true],
      [{ method: "POST", url: "http:/payments/123" }, true],
      [{ method: "POST", url: "http:\\payments\\123" }, true],
      [{ method: "POST", url: "https:///payments/123" }, true],
      [{ method: "POST", url: "https://\\payments/123" }, true],
      [{ method: "POST", url: "https:drive_make_public" }, true],
      // A `.` or `..` segment, as written or encoded, and text outside plain
      // ASCII (a Cyrillic е, a zero-width space).
      [
        {
          method: "POST",
          url: "https://api.example.com/v1/items/%2e%2e/confirm",
        },
        true,
      ],
      [
        { method: "POST", url: "https://api.example.com/v1/items/../confirm" },
        true,
      ],
      [
        {
          method: "POST",
          url: "https://api.example.com/v1/items\\..\\confirm",
        },
        true,
      ],
      [{ method: "POST", url: "https://api.example.com/v1/d\u0435lete" }, true],
      [
        { method: "POST", url: "https://api.example.com/v1/pay\u200Bments" },
        true,
      ],
      // A host that isn't letters, digits, dots and hyphens and a port.
      [{ method: "POST", url: "https://example.com:abc/v1/items" }, true],
      [{ method: "POST", url: "https://[::1/v1/items" }, true],
      [{ method: "POST", url: "https://user@/v1/items" }, true],
      // A request line: a method in any case, spaces or tabs, a URL or a
      // path, an HTTP version; read whatever its length, segment by segment.
      [{ action: "POST https://api.example.com/v1/payments" }, true],
      [{ action: "POST /v1/payments HTTP/1.1" }, true],
      [{ action: "post /v1/payments" }, true],
      [{ action: "POST\t/v1/payments" }, true],
      [{ action: "DELETE /v1/items HTTP/1.1" }, true],
      [{ action: `POST /${"a/".repeat(130)}payments` }, true],
      [{ action: `POST /${"a".repeat(257)}` }, true],
      [{ action: "GET /v1/items HTTP/1.1" }, false],
      [{ action: "POST /v1/items?payments=1" }, false],
      [{ action: `POST /${"ab/".repeat(200)}items` }, false],
      // A path's segment too long to read, a value too long to read, and a
      // long path of short ones.
      [{ method: "POST", path: `/v1/${"a".repeat(257)}` }, true],
      [{ action: "share".repeat(52) }, true],
      [{ action: `${"x".repeat(243)}_delete` }, true],
      [{ method: "POST", path: `/${"ab/".repeat(200)}items` }, false],
      [{ method: "POST", path: "/v1/items?payments=1" }, false],
      [{ method: "POST", path: "/v1/mailboxes/ann%40acme.test/items" }, false],
    ];
    expect(
      rows.filter(([input, refused]) => isNeverCall(write, input) !== refused)
    ).toStrictEqual([]);
  });
});

describe("a dispatch's value and a tool of that name", () => {
  it("agree but where a dispatch reads a verb or a view's filter alone", () => {
    const names = [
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
      "invoice",
      "admin.roles.assign",
      "drive.files.makePublic",
      "configure_webhook",
      "finalize_invoice",
      "list_payments",
      "get_permissions",
      "apply_message_filter",
    ];
    expect(
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            dispatch: isNeverCall(write, { action: name }),
            tool: isNeverTool(name),
          },
        ])
      )
    ).toStrictEqual({
      update_settings: { dispatch: true, tool: true },
      // `filter` names a mail filter in a tool's name, but in a dispatch
      // as often a view's: there, only beside a word for mail.
      set_filter: { dispatch: false, tool: true },
      reset_filter: { dispatch: false, tool: true },
      apply_filter: { dispatch: false, tool: true },
      create_mail_filter: { dispatch: true, tool: true },
      create_filter: { dispatch: false, tool: true },
      // `clear` and `reset` refuse a name alone; in a dispatch they are
      // verbs, refused with a topic, and `and` is no verb.
      get_and_clear: { dispatch: false, tool: true },
      save_and_reset: { dispatch: false, tool: true },
      sort_and_filter: { dispatch: false, tool: true },
      clear_acl: { dispatch: true, tool: true },
      reset: { dispatch: false, tool: true },
      // A topic alone is what a dispatch acts on.
      invoice: { dispatch: false, tool: true },
      // A dispatch's verb counts anywhere; a name's in its first two words.
      "admin.roles.assign": { dispatch: true, tool: true },
      "drive.files.makePublic": { dispatch: true, tool: false },
      configure_webhook: { dispatch: true, tool: true },
      finalize_invoice: { dispatch: true, tool: true },
      // Payments and permissions have no read's exemption, and a filter
      // beside a message is a mail filter, both ways.
      list_payments: { dispatch: true, tool: true },
      get_permissions: { dispatch: true, tool: true },
      apply_message_filter: { dispatch: true, tool: true },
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

  it("refuses or holds a call whose schema can't be read: nested past 32 or a $ref that doesn't decode", () => {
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
    const undecoded = writeTaking({
      type: "object",
      properties: { request: { $ref: "#/$defs/%E0%A4%A" } },
      $defs: {},
    });
    const share = { request: { action: "share" } };
    expect({
      deepNever: isNeverCall(chain(33), share),
      deepAccess: passesAccess(chain(33), share),
      undecodedNever: isNeverCall(undecoded, { request: { title: "Q3" } }),
      undecodedAccess: passesAccess(undecoded, { request: { title: "Q3" } }),
      readNever: isNeverCall(chain(31), { request: { action: "list" } }),
    }).toStrictEqual({
      deepNever: true,
      deepAccess: true,
      undecodedNever: true,
      undecodedAccess: true,
      readNever: false,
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
