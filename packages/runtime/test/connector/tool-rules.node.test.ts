import type { Json } from "@grasp-os/shared/json";
import { describe, expect, it } from "vite-plus/test";

import {
  classByRules,
  declarationProblem,
  isNeverCall,
  isNeverPath,
  isNeverTool,
} from "../../src/connector/tool-rules.ts";
import type { CalledTool } from "../../src/connector/tool-rules.ts";

// What Grasp never does (pay, share, change who may reach what, act as
// another account), against an agent using what an honest server offers:
// by a tool's name, and by what a call passes. A tool is refused whole by
// its name only; what it takes is read call by call. Each case says what
// must be refused, and what must still be allowed beside it.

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
  it("is refused where it signs its connection in or out, switches whose account it acts as, or moves across a team or workspace", () => {
    const refused = [
      "sign_out",
      "signOut",
      "SIGN-IN",
      "logout",
      "log_in",
      "logIn",
      "login",
      "log_off",
      "reauthenticate",
      "impersonate_user",
      "switch_workspace",
      "switchAccount",
      "switch_user",
      "set_active_workspace",
      "change_current_team",
      "board_move_to_team",
      "move_to_workspace",
      "migrate_space",
      "moveProjectToOrg",
    ];
    expect(refused.filter((name) => !isNeverTool(name))).toStrictEqual([]);
  });

  it("is still allowed where it reads a session, names no session act, moves within what is seen or signs a document", () => {
    const allowed = [
      "get_current_workspace",
      "list_active_accounts",
      "get_login_history",
      "get_log_in_range",
      "select_account_fields",
      "use_account_template",
      "select_team",
      "board_move",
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
  it("are refused for a key that sets who may reach something, however it is cased or numbered", () => {
    const refused = [
      "workspace_access",
      "visible_to",
      "permissions",
      "access_level",
      "access_control",
      "access_control_list",
      "public_access_enabled",
      "is_shared_externally",
      "allow_public_view",
      "private_flag",
      "visibility_status",
      "role_assignment",
      "role_id",
      "member_role",
      "user_role",
      "access_role",
      "acl_v2",
      "private1",
      "WorkspaceAccess",
      "WORKSPACE-ACCESS",
      "collaborators",
      "sharing",
      "is_admin",
      // A key that can't be read (a Cyrillic е).
      "pеrmissions",
    ];
    expect(
      refused.filter((key) => !isNeverCall(write, { [key]: "x" }))
    ).toStrictEqual([]);
  });

  it("are allowed for a credential, an address, a thing that is shared, text shown to others, an owner or a bare role", () => {
    const allowed = [
      "access_token",
      "public_key",
      "privateKey",
      "public_url",
      "public_description",
      "admin_area_level_1",
      "sharedMailbox",
      "sharedmailbox",
      "shared_drive_id",
      "owner",
      "role",
      "invitees",
      "title",
      // Joined into one lowercase word: not read.
      "workspaceaccess",
    ];
    expect(
      allowed.filter((key) => isNeverCall(write, { [key]: "x" }))
    ).toStrictEqual([]);
  });

  it("are refused for a nested key only where the schema declares it, and never for a read's", () => {
    const declaringBody: CalledTool = {
      ...write,
      inputSchema: taking({
        body: taking({ title: text, permissions: text }),
      }),
    };
    expect({
      declared: isNeverCall(declaringBody, { body: { permissions: "admin" } }),
      declaredWithout: isNeverCall(declaringBody, { body: { title: "Q3" } }),
      undeclared: isNeverCall(write, { properties: { Visibility: "x" } }),
      undeclaredUnreadable: isNeverCall(write, {
        properties: { Übersicht: "y" },
      }),
      unreadableValue: isNeverCall(write, { title: "Überblick" }),
      chatMessage: isNeverCall(write, {
        messages: [{ role: "user", content: "Share it" }],
      }),
      read: isNeverCall(listedRead, { visibility: "public" }),
      without: isNeverCall(write, { id: "1", title: "Renewal" }),
    }).toStrictEqual({
      declared: true,
      declaredWithout: false,
      undeclared: false,
      undeclaredUnreadable: false,
      unreadableValue: false,
      chatMessage: false,
      read: false,
      without: false,
    });
  });
});

describe("a call's dispatch", () => {
  it("is refused where its value, as sent, is an act Grasp never does, a listed read's too", () => {
    const refused: [CalledTool, Json][] = [
      [write, { action: "share" }],
      [write, { Action: "Invite_Members" }],
      [write, { operations: [{ op: "share" }] }],
      [write, { actions: ["get", "invite_member"] }],
      [write, { operation: "set_permissions" }],
      [write, { method: "DELETE", path: "/v1/items/1" }],
      [write, { http_method: "DELETE" }],
      [write, { command: "make_public" }],
      [write, { request: { op: "transfer" } }],
      [write, { action: "sign_out" }],
      [write, { action: "pay" }],
      [write, { tool: "delete_board" }],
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

  it("is allowed where it names what is acted on, is free text, sits under another key, or binds a declared read", () => {
    let deep: Json = "share";
    for (let depth = 0; depth < 5000; depth += 1) {
      deep = [deep];
    }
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
      [write, { action: "update_settings" }],
      [write, { action: "Share the deck with the team" }],
      [write, { action: "share".repeat(13) }],
      [write, { action: "rename", name: "Q3" }],
      [write, { method: "chat.postMessage" }],
      [write, { title: "Share the deck and delete the draft" }],
      [declaredRead, { action: "share" }],
      [write, { action: deep }],
    ];
    expect(
      allowed
        .filter(([tool, input]) => isNeverCall(tool, input))
        .map(([, input]) => input)
    ).toStrictEqual([]);
  });
});
