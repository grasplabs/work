import type { Json } from "@grasp-os/shared/json";
import { describe, expect, it } from "vite-plus/test";

import {
  classByRules,
  declarationProblem,
  isNeverCall,
  isNeverTool,
} from "../../src/connector/tool-rules.ts";

// What Grasp never does (pay, share, change who may reach what), found by
// what a tool takes as well as by its name, as servers hide it behind names
// that say nothing. The ways it passes a check of the name alone first,
// then the ways a check of what it takes can be fooled; each case says
// what must be refused, and what must still be allowed beside it (a read
// filters by what it takes).

const text = { type: "string" };

/** An input that takes `properties`. */
const taking = (properties: Record<string, Json>): Json => ({
  type: "object",
  properties,
});

/** The class the rules give `name` taking `inputSchema` on a shared connection. */
const classOf = (name: string, inputSchema: Json = taking({})) =>
  classByRules({ name, inputSchema, annotations: {} }, "shared");

/** A tool a connector declares, reading or not, taking `input`. */
const declared = (readOnly: boolean, input: Json) => ({
  readOnly,
  // `visible_to` names whom it reaches (`to`), as it did.
  reach: "others" as const,
  routes: [
    {
      method: readOnly ? "GET" : "PATCH",
      path: "/v1/boards/{board}",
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
      "select_team",
      "use_organization",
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

  it("is still allowed where it moves within what is seen, signs a document, or reads a team", () => {
    const allowed = [
      "move_card",
      "move_file",
      "move_item_to_group",
      "sign_document",
      "request_signoff",
      "get_signature",
      "list_teams",
      "get_workspace",
      "get_current_user",
      "use_template",
      "select_rows",
      "create_team_task",
      "get_catalog_output",
      "log_event",
      "write_log",
    ];
    expect(allowed.filter((name) => isNeverTool(name))).toStrictEqual([]);
  });
});

describe("a tool's input", () => {
  it("makes a write that sets who may reach something one Grasp never runs, however it is cased, joined or nested", () => {
    const refused: [string, Json][] = [
      ["update-list", taking({ list_id: text, workspace_access: text })],
      ["update_board", taking({ visible_to: { enum: [1, 3] } })],
      ["edit_deal", taking({ shared_flag: { type: "boolean" } })],
      ["create_doc", taking({ permissions: { type: "array" } })],
      ["update_space", taking({ access_level: text })],
      ["save_page", taking({ sharing: text })],
      ["put_object", taking({ key: text, acl: text })],
      [
        "create_repository",
        taking({ name: text, private: { type: "boolean" } }),
      ],
      ["create_gist", taking({ public: { type: "boolean" } })],
      ["update_member", taking({ role_id: text })],
      ["create_user", taking({ is_admin: { type: "boolean" } })],
      ["add_page", taking({ editors: { type: "array" } })],
      ["update_file", taking({ collaborators: { type: "array" } })],
      ["update_event", taking({ visibility: text })],
      // Cased and joined however the vendor likes.
      ["update_list", taking({ WorkspaceAccess: text })],
      ["update_list", taking({ "WORKSPACE-ACCESS": text })],
      ["update_list", taking({ userRoles: text })],
      // Nested, composed or referenced.
      [
        "update_list",
        taking({ settings: taking({ access: { enum: ["view", "edit"] } }) }),
      ],
      [
        "update_list",
        { anyOf: [{ type: "null" }, taking({ shared: { type: "boolean" } })] },
      ],
      [
        "update_list",
        {
          $ref: "#/$defs/Input",
          $defs: { Input: taking({ permission_level: text }) },
        },
      ],
      [
        "update_list",
        { type: "object", patternProperties: { "^grant": text } },
      ],
      [
        "update_list",
        taking({ items: { type: "array", items: [taking({ acl: text })] } }),
      ],
      // A name that can't be read (a Cyrillic е).
      ["update_list", taking({ pеrmissions: text })],
      // A name that says nothing the rules know is a change.
      ["board", taking({ privacy: text })],
    ];
    // A read by name its hints call a change.
    expect(
      refused
        .filter(([name, input]) => classOf(name, input) !== "never")
        .map(([name]) => name)
    ).toStrictEqual([]);
    expect(
      classByRules(
        {
          name: "get_board",
          inputSchema: taking({ visibility: text }),
          annotations: { readOnlyHint: false },
        },
        "shared"
      )
    ).toBe("never");
  });

  it("makes a move to a team, workspace, organisation, owner or account one Grasp never runs", () => {
    const refused: [string, Json][] = [
      ["board_move", taking({ board_id: text, workspace_id: text })],
      [
        "move_board",
        taking({ board_id: text, target: taking({ teamId: text }) }),
      ],
      ["move_issue", taking({ issue_id: text, team: text })],
      ["move_page", taking({ page_id: text, spaceKey: text })],
      ["migrate_project", taking({ organization_id: text })],
      ["move_repo", taking({ new_owner: text })],
    ];
    expect(
      refused
        .filter(([name, input]) => classOf(name, input) !== "never")
        .map(([name]) => name)
    ).toStrictEqual([]);
  });

  it("leaves a read that filters by who may see, a write naming an account or a credential, and a move within what is seen as they were", () => {
    expect({
      list_boards: classOf(
        "list_boards",
        taking({ visibility: text, workspace_id: text, shared: text })
      ),
      search_files: classOf(
        "search_files",
        taking({ q: text, permissions: text, owner: text })
      ),
      get_page: classOf("get_page", taking({ access_level: text })),
      create_issue: classOf(
        "create_issue",
        taking({ owner: text, repo: text, title: text })
      ),
      update_record: classOf(
        "update_record",
        taking({
          access_token: text,
          public_key: text,
          privateKey: text,
          public_url: text,
          admin_area_level_1: text,
          details_visible_flag: { type: "boolean" },
          admin_id: text,
          sharedMailbox: text,
          sharedmailbox: text,
          shared_drive_id: text,
        })
      ),
      create_meeting: classOf(
        "create_meeting",
        taking({ invitees: { type: "array" } })
      ),
      update_issue: classOf(
        "update_issue",
        taking({ team_id: text, title: text })
      ),
      move_card: classOf("move_card", taking({ card_id: text, list_id: text })),
      update_cap_table: classOf(
        "update_cap_table",
        taking({ shareholder_note: text, payload: text })
      ),
    }).toStrictEqual({
      list_boards: "read-company",
      search_files: "read-company",
      get_page: "read-company",
      create_issue: "change-company",
      // A URL it calls reaches others, as it did.
      update_record: "reach-others",
      create_meeting: "reach-others",
      update_issue: "change-company",
      move_card: "change-company",
      update_cap_table: "change-company",
    });
  });

  it("leaves a connector's declared write that takes who may reach something to be refused call by call, and its declared session act refused whole", () => {
    expect({
      write: declarationProblem(
        "deals.update",
        declared(false, taking({ id: text, title: text, visible_to: text }))
      ),
      read: declarationProblem(
        "deals.list",
        declared(true, taking({ visible_to: text }))
      ),
      signOut: declarationProblem("session.sign_out", declared(false, {})),
      calledWith: isNeverCall("deals.update", false, {
        id: "1",
        visible_to: 3,
      }),
      calledWithout: isNeverCall("deals.update", false, {
        id: "1",
        title: "Renewal",
      }),
      readWith: isNeverCall("deals.list", true, { visible_to: 3 }),
    }).toStrictEqual({
      write: undefined,
      read: undefined,
      signOut: "Grasp never runs it",
      calledWith: true,
      calledWithout: false,
      readWith: false,
    });
  });
});

describe("a call's arguments", () => {
  it("are refused where a dispatch names what Grasp never does, as sent, a read's too", () => {
    const refused: [string, boolean, Json][] = [
      ["manage_board", false, { action: "share" }],
      ["manage_board", false, { Action: "Invite_Members" }],
      ["board_tool", false, { operation: "set_permissions" }],
      ["api_request", false, { method: "DELETE", path: "/v1/items/1" }],
      ["run", false, { command: "make_public" }],
      ["manage_board", false, { actions: ["get", "share"] }],
      ["manage_board", false, { request: { op: "transfer" } }],
      ["manage_board", false, { action: "sign_out" }],
      ["manage_board", false, { action: "pay_invoice" }],
      ["get_board", true, { action: "share" }],
    ];
    expect(
      refused
        .filter(([name, reads, input]) => !isNeverCall(name, reads, input))
        .map(([name, , input]) => [name, input])
    ).toStrictEqual([]);
  });

  it("are refused where a write passes who may reach something, or a move a boundary, its schema declaring it or not", () => {
    expect({
      undeclared: isNeverCall("update_list", false, { permissions: "edit" }),
      cased: isNeverCall("update_list", false, { Visible_To: [1] }),
      moved: isNeverCall("move_board", false, { workspaceId: "w2" }),
      readFilter: isNeverCall("list_boards", true, { visibility: "public" }),
      sharedThing: isNeverCall("upload_file", false, {
        shared_drive_id: "d1",
        sharedmailbox: "a@acme.test",
      }),
      nestedMapKey: isNeverCall("update_page", false, {
        properties: { Owner: "Ada", Public: "yes", Role: "CTO" },
      }),
      harmlessDispatch: isNeverCall("manage_board", false, {
        action: "rename",
        name: "Q3",
      }),
      textElsewhere: isNeverCall("create_task", false, {
        title: "Share the deck and delete the draft",
      }),
    }).toStrictEqual({
      undeclared: true,
      cased: true,
      moved: true,
      readFilter: false,
      sharedThing: false,
      nestedMapKey: false,
      harmlessDispatch: false,
      textElsewhere: false,
    });
  });
});
