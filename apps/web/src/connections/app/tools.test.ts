import { describe, expect, it } from "vite-plus/test";

import { chosenToolsOf } from "../tool-choices.ts";
import type { AppTool } from "./model.ts";
import {
  groupKeyOf,
  groupOf,
  matches,
  shortToolLabel,
  toolLabel,
} from "./tools.ts";

// A tool's name as the page shows it: a name that only spells out the API
// path it mirrors reads as the first clause of what it does; every other
// name stays as it is.

const tool = (change: Partial<AppTool>): AppTool => ({
  id: "list_issues",
  name: "List issues",
  kind: "read",
  choice: "never",
  ...change,
});

const range = tool({
  id: "drives.items.workbook.tables.rows.itemAt.range.update",
  name: "Drives items workbook tables rows item at range update",
  description:
    "Updates the range of a row in a table, by its index. Returns the range.",
  kind: "write",
});

describe(toolLabel, () => {
  it("reads a name spelled out of an API path as its description's first clause, verb first", () => {
    expect(
      [
        range,
        tool({
          id: "drives.items.list",
          name: "Drives items list children",
          description: "Lists the items in a folder of a drive: files first.",
        }),
        tool({
          id: "users.messages.send",
          name: "Users messages send mail",
          description: "Sends (as the person) a message, saved in Sent Items",
        }),
        tool({
          id: "me.todo.lists.tasks.create",
          name: "Me todo lists tasks create",
          description: "Create a task in a list, with its due date.",
        }),
      ].map(toolLabel)
    ).toStrictEqual([
      "Update the range of a row in a table",
      "List the items in a folder of a drive",
      "Send (as the person) a message",
      "Create a task in a list",
    ]);
  });

  it("keeps a clause going past a stop that would leave fewer than three words", () => {
    expect(
      toolLabel(
        tool({
          id: "sites.lists.get",
          name: "Sites lists get one",
          description: "Gets e.g. a list, by its id.",
        })
      )
    ).toBe("Get e.g. a list");
  });

  it("keeps every other name as it is: a plain one, one with no description, and a short or own name of a dotted id", () => {
    expect(
      [
        tool({ description: "Lists the issues of a team." }),
        tool({ id: "drives.items.list", name: "Drives items list children" }),
        tool({
          id: "users.messages.send",
          name: "Send email",
          description: "Sends a message.",
        }),
        tool({
          id: "excel.tables.rows",
          name: "Add a row to a table",
          description: "Adds a row at the end of a table.",
        }),
      ].map(toolLabel)
    ).toStrictEqual([
      "List issues",
      "Drives items list children",
      "Send email",
      "Add a row to a table",
    ]);
  });
});

describe(matches, () => {
  it("finds a tool by the name it shows, the name it has, its id or its description", () => {
    expect(
      [
        "update the range",
        "item at range",
        "itemAt.range",
        "by its index",
        "calendar",
      ].map((query) => matches(range, query))
    ).toStrictEqual([true, true, true, true, false]);
  });
});

// Spelled out of an API path, as a catalogue names a native connector's tools.
const native = (
  id: string,
  description: string,
  kind: AppTool["kind"] = "read"
) =>
  tool({
    id,
    name: id.split(".").join(" "),
    description,
    kind,
  });

describe(shortToolLabel, () => {
  it("says what a tool does in a few plain words, leaving how, when, whose and which to its description", () => {
    expect(
      [
        native(
          "calendar.calendars.events.list",
          "Lists the events of a calendar that fall between timeMin and timeMax, recurring ones as their occurrences, earliest first, in UTC."
        ),
        native(
          "gmail.users.me.messages.list",
          "Lists messages in the connected account's own mailbox, newest first, with their metadata."
        ),
        native(
          "calendar.calendars.events.create",
          "Puts an event in a person's own calendar (calendarId is their address), with nobody invited.",
          "write"
        ),
        native(
          "gmail.users.messages.get",
          "Gets one message of a mailbox with its headers, its body as text."
        ),
        native(
          "gmail.users.messages.modify",
          "Adds labels to a message of a mailbox and removes others: to label it, mark it read.",
          "write"
        ),
        native(
          "drive.files.list",
          "Lists the files and folders of a shared drive that match q, Drive's search query."
        ),
        native(
          "me.todo.lists.tasks.list",
          "Lists the tasks in one of the person's own Microsoft To Do lists, a page at a time."
        ),
        native(
          "drives.items.workbook.tables.rows.list",
          "Reads the rows of a named table in an Excel workbook (a drive item), a page at a time."
        ),
      ].map(shortToolLabel)
    ).toStrictEqual([
      "List events",
      "List messages",
      "Add an event",
      "Get a message",
      "Add labels to a message",
      "List files and folders",
      "List tasks",
      "Read rows of a named table",
    ]);
  });

  it("keeps a name that is already short as it is", () => {
    expect(
      [
        tool({ name: "List contacts" }),
        tool({ id: "users.messages.send", name: "Send email" }),
      ].map(shortToolLabel)
    ).toStrictEqual(["List contacts", "Send email"]);
  });
});

// Every connector of the release that has tools of its own (each package
// under packages/connectors), with the tools it declares as connect lists them:
// its name and description, the description being what the chat's model
// reads too.
const builtIns = import.meta.glob<{
  default: {
    manifest: {
      name: string;
      provider?: string;
      actions: Record<string, { description: string; readOnly: boolean }>;
    };
  };
}>("../../../../../packages/connectors/*/src/index.ts", { eager: true });

describe("a built-in connector's tools", () => {
  it("each read to a person apart from every other tool of its connector", () => {
    const declaring = Object.values(builtIns)
      .map(({ default: { manifest } }) => manifest)
      .filter(({ actions }) => Object.keys(actions).length > 0);
    const alike = declaring.flatMap(({ name, provider, actions }) => {
      const tools = chosenToolsOf(
        Object.entries(actions).map(([id, { description, readOnly }]) => ({
          name: id,
          description,
          readOnly,
          // What a person reads of it, whatever its class.
          class: readOnly ? "read-own" : "change-own",
          blocked: false,
          choice: null,
        })),
        // What the page passes: the integration's id, a suite's provider.
        provider ?? name,
        false
      );
      const byLabel = Map.groupBy(tools, (each) =>
        shortToolLabel(each).toLocaleLowerCase()
      );
      return [...byLabel]
        .filter(([, same]) => same.length > 1)
        .map(
          ([label, same]) =>
            `${name}: "${label}" for ${same.map(({ id }) => id).join(", ")}`
        );
    });
    expect(declaring).not.toHaveLength(0);
    expect(alike).toStrictEqual([]);
  });
});

// A suite's tool grouped by the product it belongs to, never by the top of
// the API path it mirrors ("users", "me", "drives", "sites"). Every tool
// Microsoft 365 and Google Workspace declare in this release.
const microsoft365 = {
  "Outlook Mail": [
    "users.messages.list",
    "users.mailFolders.messages.list",
    "me.mailFolders.messages.list",
    "users.messages.get",
    "users.messages.attachments.get",
    "users.sendMail",
    "users.messages.create",
    "users.messages.createReply",
    "users.messages.move",
    "users.messages.update",
  ],
  Calendar: [
    "users.calendarView.list",
    "users.events.get",
    "users.events.create",
    "users.events.update",
    "me.calendarView.list",
  ],
  OneDrive: [
    "drives.root.children.list",
    "drives.items.children.list",
    "drives.root.search",
    "drives.items.versions.list",
    "drives.items.content.download",
    "me.drive.items.content.download",
    "drives.items.versions.content.download",
    "me.drive.root.content.upload",
  ],
  SharePoint: [
    "sites.lists.items.list",
    "sites.lists.items.create",
    "sites.lists.items.fields.updateFields",
  ],
  Excel: [
    "drives.items.workbook.tables.dataBodyRange.list",
    "drives.items.workbook.tables.rows.create",
    "drives.items.workbook.tables.rows.itemAt.range.update",
  ],
  "To Do": [
    "me.todo.lists.list",
    "me.todo.lists.tasks.list",
    "me.todo.lists.tasks.create",
    "me.todo.lists.tasks.update",
  ],
  Planner: ["planner.plans.tasks.list", "planner.tasks.create"],
  OneNote: [
    "me.onenote.sections.list",
    "me.onenote.sections.pages.list",
    "me.onenote.pages.get",
    "me.onenote.sections.pages.create",
  ],
  Teams: [
    "me.chats.list",
    "me.chats.messages.list",
    "me.onlineMeetings.transcripts.content.getContent",
  ],
  People: ["me.contacts.list", "users.get", "people.list"],
};

const googleWorkspace = {
  Gmail: [
    "gmail.users.messages.list",
    "gmail.users.me.messages.list",
    "gmail.users.messages.get",
    "gmail.users.messages.attachments.get",
    "gmail.users.labels.list",
    "gmail.users.messages.modify",
    "gmail.users.messages.send",
    "gmail.users.drafts.create",
  ],
  Calendar: [
    "calendar.calendars.events.list",
    "calendar.calendars.primary.events.list",
    "calendar.calendars.events.get",
    "calendar.calendars.events.create",
  ],
  Drive: [
    "drive.files.list",
    "drive.files.get",
    "drive.changes.list",
    "upload.drive.files.create",
  ],
  Sheets: ["spreadsheets.get"],
};

/** The tools of `products`, by the group each is shown under. */
const groupedBy = (
  products: Record<string, readonly string[]>
): Record<string, string[]> => {
  const groups = new Map<string, string[]>();
  for (const id of Object.values(products).flat()) {
    // Named as the suite names it: its id spelled out.
    const name = groupOf(tool({ id, name: id.replaceAll(".", " ") }));
    groups.set(name ?? "Other", [...(groups.get(name ?? "Other") ?? []), id]);
  }
  return Object.fromEntries(groups);
};

/** A host's words for two products' keys, in German. */
const german = (key: string) =>
  ({ "outlook mail": "Outlook Mail", calendar: "Kalender" })[key];

describe(groupOf, () => {
  it("groups each Microsoft 365 tool under its product, never a Graph path's top", () => {
    expect(groupedBy(microsoft365)).toStrictEqual(microsoft365);
  });

  it("groups each Google Workspace tool under its product", () => {
    expect(groupedBy(googleWorkspace)).toStrictEqual(googleWorkspace);
  });

  it("names the group by the host's word for its product's key, in the page's language", () => {
    expect(
      ["users.sendMail", "users.events.get", "spreadsheets.get"].map((id) => ({
        key: groupKeyOf(tool({ id })),
        name: groupOf(tool({ id }), german),
      }))
    ).toStrictEqual([
      { key: "outlook mail", name: "Outlook Mail" },
      { key: "calendar", name: "Kalender" },
      // No word of the host's: its English name.
      { key: "sheets", name: "Sheets" },
    ]);
  });

  it("groups any other app's tool by its id's first part, or what its name acts on", () => {
    expect(
      [
        tool({ id: "issues.list", name: "Issues list" }),
        tool({ id: "HUBSPOT_LIST_CONTACTS", name: "List contacts" }),
      ].map((each) => groupOf(each))
    ).toStrictEqual(["Issues", "Contacts"]);
  });
});
