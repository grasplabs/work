import type { ListedConnection } from "@grasp-os/shared/connections";
import type { CatalogTool } from "@grasp-os/shared/connector-catalog";
import type {
  ConnectionToolChoice,
  ConnectorToolView,
} from "@grasp-os/shared/connector-tools";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type {
  ConnectorTool,
  ConnectorToolChoice,
} from "./connector-page/model.ts";
// An app's tools as the app parts (app/) draw them: a connector's or a
// suite's from what core answers for one connection (GRA-2383), or for an
// admin's block view. Kept apart from the screens so what they submit can
// be tested on their own.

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
 * An app's tools as the app parts (app/) draw them: each in plain words,
 * reading where its provider says it only reads. A connector's or a
 * suite's choices aren't in the connection (`chosenToolsOf`): each is
 * Never here, shown as counts alone (`ConnectorDetails.chosen`).
 */
export const connectorToolsOf = (
  tools: readonly CatalogTool[],
  app: string
): ConnectorTool[] =>
  tools.map((tool): ConnectorTool => ({
    id: tool.name,
    name: toolWords(tool.name, app),
    ...(tool.description === null ? {} : { description: tool.description }),
    kind: tool.readOnly ? "read" : "write",
    ...(tool.paid === true ? { paid: true as const } : {}),
    choice: "never",
  }));

/**
 * Whether `identity` chooses what `connection`'s tools may do in chats:
 * a connector's or a native suite's not disconnected, its admin's for a
 * shared one, Grasp's staff among its admins, its owner's for their own
 * (connect decides the same).
 */
export const choosesTools = (
  connection: Pick<ListedConnection, "scope" | "ownerUserId" | "status">,
  identity: Identity
): boolean =>
  connection.status !== "disconnected" &&
  (connection.scope === "shared"
    ? isAdmin(identity.role)
    : connection.ownerUserId === identity.userId);

/**
 * One connection's tools, with their choices as core answered them, as
 * the app parts draw them. A personal connection's read is Read or Never
 * (connect's `connection.tool_only_reads`); a paid one, anywhere, is
 * Write, which asks first, or Never (`connection.tool_paid`); a blocked tool, or one whose
 * permission is off, can't be chosen and stays on Never.
 */
export const chosenToolsOf = (
  tools: readonly ConnectionToolChoice[],
  app: string,
  own: boolean
): ConnectorTool[] =>
  tools.map((tool): ConnectorTool => {
    let unavailable: ConnectorTool["unavailable"];
    if (tool.blocked) {
      unavailable = "blocked";
    } else if (tool.classOff !== undefined) {
      unavailable = "class-off";
    }
    let choices: readonly ConnectorToolChoice[] = ["never", "write"];
    if (tool.readOnly && tool.paid !== true) {
      choices = own ? ["never", "read"] : ["never", "read", "write"];
    }
    return {
      id: tool.name,
      name: toolWords(tool.name, app),
      ...(tool.description === null ? {} : { description: tool.description }),
      kind: tool.readOnly ? "read" : "write",
      ...(tool.paid === true ? { paid: true as const } : {}),
      choice: unavailable === undefined ? (tool.choice ?? "never") : "never",
      choices,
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
): ConnectorTool[] =>
  tools.flatMap((tool): ConnectorTool[] =>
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
            ...(tool.paid === true ? { paid: true as const } : {}),
            choice: "never",
            ...(tool.class === null ? { group: goneGroup } : {}),
            ...(tool.blocked ? { unavailable: "blocked" as const } : {}),
          },
        ]
  );
