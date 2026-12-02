import type {
  CatalogTool,
  ComposioToolRule,
  ConnectionToolChoice,
  ConnectorToolView,
  ListedConnection,
} from "@grasp-os/shared/connect";
import { isAdmin, isMemberAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { AppTool, AppToolChoice } from "./app/model.ts";
import type { Integration } from "./integrations.ts";

// What an admin chooses Grasp may do with a Composio toolkit's tools, when
// connecting it and later on its page: which tools to allow, and which of
// those only read; and an app's tools as the app parts (app/) draw
// them: a Composio connection's from the connection, a connector's or a
// suite's from what core answers for one connection (GRA-2383), or for an
// admin's block view. Kept apart from the screens so what they submit can
// be tested without Composio.

/** One tool the admin allows, and whether they say it only reads. */
export interface AllowedTool {
  name: string;
  read: boolean;
  /** The input property naming its one resource, when its rule has one. */
  resource?: string;
}

/**
 * `allowed` after the admin allows `tool` or stops allowing it. A tool
 * newly allowed starts as Composio's hint says (`CatalogTool.readOnly`):
 * one without the hint changes things until the admin says otherwise.
 */
export const withAllowed = (
  allowed: readonly AllowedTool[],
  tool: CatalogTool,
  allow: boolean
): AllowedTool[] => {
  const others = allowed.filter(({ name }) => name !== tool.name);
  return allow ? [...others, { name: tool.name, read: tool.readOnly }] : others;
};

/**
 * `allowed` after the admin says whether the allowed tool `name` only
 * reads. A tool that isn't allowed stays out.
 */
export const withRead = (
  allowed: readonly AllowedTool[],
  name: string,
  read: boolean
): AllowedTool[] =>
  allowed.map((tool) => (tool.name === name ? { ...tool, read } : tool));

/**
 * What connecting or a change submits: a tool marked read-only, or with a
 * resource property, as its rule, any other by name alone, which connect
 * takes for a side effect. A change replaces the whole list, so a rule's
 * resource goes with it, whatever was switched.
 */
export const toolRules = (
  allowed: readonly AllowedTool[]
): (string | ComposioToolRule)[] =>
  allowed.map(({ name, read, resource }) => {
    if (!read && resource === undefined) {
      return name;
    }
    return {
      name,
      ...(read ? { read } : {}),
      ...(resource === undefined ? {} : { resource }),
    };
  });

/**
 * A tool's action name in plain words: `GMAIL_SEND_EMAIL` reads "Send
 * email", `LINEAR_CREATE_LINEAR_ISSUE` "Create issue", `mail.list` "Mail
 * list". The app's own name is left out wherever it stands as a word, as
 * its mark and name are shown beside it, and lowercased it would misspell
 * a brand. The provider's own words, so not translated.
 */
export const toolWords = (name: string, app: string): string => {
  const own = app.replaceAll(/[^a-z0-9]/giu, "").toLowerCase();
  const all = name
    .replaceAll(/[._-]+/gu, " ")
    .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .trim()
    .toLowerCase()
    .split(/\s+/u);
  const kept = all.filter((word) => own === "" || word !== own);
  const words = (kept.length === 0 ? all : kept).join(" ");
  return words === ""
    ? name
    : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/**
 * What `connection` allows now, each tool with whether it only reads and
 * the resource property its rule names, so a change keeps it.
 */
export const allowedOf = (connection: ListedConnection): AllowedTool[] =>
  (connection.tools ?? []).map((name) => {
    const resource = connection.toolResources?.[name];
    return {
      name,
      read: connection.readTools?.includes(name) ?? false,
      ...(resource === undefined ? {} : { resource }),
    };
  });

/**
 * The connection whose tools `identity` may change on `integration`'s page:
 * its active shared Composio connection, for an admin who isn't Grasp
 * staff (connect leaves the choice to the client's admins). A native
 * connector's tools are fixed.
 */
export const changeableConnectionOf = (
  integration: Integration,
  identity: Pick<Identity, "role" | "staff">
): ListedConnection | undefined =>
  isAdmin(identity.role) && !identity.staff && integration.source === "composio"
    ? integration.connections.find(
        ({ scope, status, tools }) =>
          scope === "shared" && status === "active" && tools !== undefined
      )
    : undefined;

/**
 * An app's tools as the app parts (app/) draw them: each in plain
 * words, reading where its provider says it only reads, and what Grasp
 * may do with it through `connection`. A Composio connection allows the
 * tools its admin chose, each as its rule says, but connect runs a tool
 * as a read only while Composio says it only reads: a read saved of any
 * other tool is a write here too. A connector's or a suite's choices
 * aren't in the connection (`chosenToolsOf`): each is Never here, shown
 * as counts alone (`App.chosen`). A tool the connection allows that the
 * toolkit no longer offers comes last, under `goneGroup`, as a write,
 * which is how connect runs it, so it can still be taken away.
 */
export const appToolsOf = (
  tools: readonly CatalogTool[],
  integration: Pick<Integration, "id" | "source">,
  connection: ListedConnection | undefined,
  goneGroup: string
): AppTool[] => {
  const allowed =
    connection === undefined || integration.source !== "composio"
      ? undefined
      : allowedOf(connection);
  const choiceOf = (tool: CatalogTool): AppToolChoice => {
    const rule = allowed?.find(({ name }) => name === tool.name);
    if (rule === undefined) {
      return "never";
    }
    // Only a tool Composio says only reads is a read: a read saved of any
    // other is a write, as connect takes it.
    return rule.read && tool.readOnly ? "read" : "write";
  };
  const listed = tools.map((tool): AppTool => ({
    id: tool.name,
    name: toolWords(tool.name, integration.id),
    ...(tool.description === null ? {} : { description: tool.description }),
    kind: tool.readOnly ? "read" : "write",
    choice: choiceOf(tool),
  }));
  const offered = new Set(tools.map(({ name }) => name));
  const gone = (allowed ?? [])
    .filter(({ name }) => !offered.has(name))
    .map(({ name }): AppTool => ({
      id: name,
      name: toolWords(name, integration.id),
      kind: "write",
      choice: "write",
      group: goneGroup,
    }));
  return [...listed, ...gone];
};

/**
 * Whether `identity` chooses what `connection`'s tools may do in chats:
 * a connector's or a native suite's not disconnected, its admin's for a
 * shared one, its owner's for their own, never Grasp staff's (connect
 * decides the same).
 */
export const choosesTools = (
  connection: Pick<
    ListedConnection,
    "source" | "scope" | "ownerUserId" | "status"
  >,
  identity: Identity
): boolean =>
  (connection.source === "connector" || connection.source === "native") &&
  connection.status !== "disconnected" &&
  !identity.staff &&
  (connection.scope === "shared"
    ? isMemberAdmin(identity)
    : connection.ownerUserId === identity.userId);

/**
 * One connection's tools, with their choices as core answered them, as
 * the app parts draw them. A personal connection's read is Read or Never
 * (connect's `connection.tool_only_reads`); a blocked tool, or one whose
 * kind of access is off, can't be chosen and stays on Never.
 */
export const chosenToolsOf = (
  tools: readonly ConnectionToolChoice[],
  app: string,
  own: boolean
): AppTool[] =>
  tools.map((tool): AppTool => {
    let unavailable: AppTool["unavailable"];
    if (tool.blocked) {
      unavailable = "blocked";
    } else if (tool.classOff !== undefined) {
      unavailable = "class-off";
    }
    const reads: readonly AppToolChoice[] = own
      ? ["never", "read"]
      : ["never", "read", "write"];
    return {
      id: tool.name,
      name: toolWords(tool.name, app),
      ...(tool.description === null ? {} : { description: tool.description }),
      kind: tool.readOnly ? "read" : "write",
      choice: unavailable === undefined ? (tool.choice ?? "never") : "never",
      choices: tool.readOnly ? reads : ["never", "write"],
      ...(unavailable === undefined ? {} : { unavailable }),
    };
  });

/**
 * A connector's or a suite's tools for its admin's block view: each but
 * what Grasp never runs, blocked or not; one its list no longer holds
 * under `goneGroup`, so it can still be let through.
 */
export const blockToolsOf = (
  tools: readonly ConnectorToolView[],
  app: string,
  goneGroup: string
): AppTool[] =>
  tools.flatMap((tool): AppTool[] =>
    tool.class === "never"
      ? []
      : [
          {
            id: tool.name,
            name: toolWords(tool.name, app),
            ...(tool.description === null
              ? {}
              : { description: tool.description }),
            kind: tool.class?.startsWith("read-") === true ? "read" : "write",
            choice: "never",
            ...(tool.class === null ? { group: goneGroup } : {}),
            ...(tool.blocked ? { unavailable: "blocked" as const } : {}),
          },
        ]
  );

/**
 * `allowed` after a change from the app's page, of the toolkit's `tools`:
 * a tool set to Never is taken away, one set to Read or Write is allowed
 * as that, keeping its resource rule. Only a tool Composio says only
 * reads (`CatalogTool.readOnly`) is allowed as a read: connect refuses a
 * read of any other, so a read saved of one before is sent as a write,
 * whatever the change names. Other tools the change doesn't name stay as
 * they were, and so does a tool the toolkit no longer offers unless it is
 * taken away: connect keeps such a tool only with its rule unchanged.
 */
export const withChoices = (
  allowed: readonly AllowedTool[],
  changes: readonly { id: string; choice: AppToolChoice }[],
  tools: readonly CatalogTool[]
): AllowedTool[] => {
  const next = new Map(changes.map(({ id, choice }) => [id, choice]));
  const readOnly = new Map(tools.map((tool) => [tool.name, tool.readOnly]));
  const kept = allowed.flatMap((tool) => {
    const choice = next.get(tool.name);
    if (choice === "never") {
      return [];
    }
    const reads = readOnly.get(tool.name);
    if (reads === undefined) {
      return [tool];
    }
    const read = choice === undefined ? tool.read : choice === "read";
    return [{ ...tool, read: read && reads }];
  });
  const known = new Set(allowed.map(({ name }) => name));
  const added = changes
    .filter(({ id, choice }) => choice !== "never" && !known.has(id))
    .map(({ id, choice }) => ({
      name: id,
      read: choice === "read" && readOnly.get(id) === true,
    }));
  return [...kept, ...added];
};
