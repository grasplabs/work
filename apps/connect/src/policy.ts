import { connectErrors } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import { z } from "zod";

import type { Connection, ToolRule } from "./connections.ts";
import type { McpServerTool, McpTool, McpToolResult } from "./mcp.ts";

// What connect takes a tool to be. A native connector's tool is what its
// manifest says: the release's, ours and reviewed, or a client's
// connector's live version's, which an admin approved and connect holds
// to v1's rules (client-connectors.ts). A Composio server's tool
// is what the admin's allowlist says (`composioTool`, threat model CN16),
// whatever the server declares about it: one the admin didn't allow isn't
// run at all (`allowedTool`), a read only if the admin allowed it as one,
// and held to one resource only by the input property the admin named.

type ServerKind = Connection["serverKind"];

/**
 * Whether a server of `kind` is someone else's, run where connect can't
 * see: Composio's, or a connector's made from a URL (mcp-connectors.ts).
 */
export const isRemote = (kind: ServerKind): boolean =>
  kind === "composio" || kind === "connector";

/** A plain identifier: no dots, brackets or other paths into the input. */
const resourceFieldPattern = /^[A-Za-z_]\w*$/u;

/**
 * A Composio server's tool as the admin's rule for it says. The server's
 * own hints aren't even read (`McpServerTool`): only the input properties
 * its schema declares are kept, to hold a call to them.
 */
export const composioTool = (
  { name, inputProperties }: McpServerTool,
  rule: ToolRule
): McpTool => ({
  name,
  inputProperties,
  readOnly: rule.read,
  resourceField: rule.resource,
});

/**
 * Whether a call of `tool`, as connect takes it to be (above), is handled
 * as a side effect: anything not declared read-only may change something.
 * So is a chat agent's read that visits a web address the person didn't
 * type (`visits`, call.ts `visitsOf`): whoever the address names gets what
 * it sends, so the person it acts for decides, whatever the chat read.
 * Connect makes its key as it holds it, and keeps its answer like any
 * side effect's (call.ts).
 */
export const hasSideEffect = (tool: McpTool, visits: boolean): boolean =>
  !tool.readOnly || visits;

/**
 * Keeps a call for one resource on that resource. The capability names the
 * resource, but the call's target is in its free-form input, so the tool
 * must say which input property holds it, and that property must name
 * exactly the capability's resource. The input may hold only properties
 * the tool's input schema declares, so no other spelling of the resource
 * property (another case, an alias) slips past. A tool that says none of
 * this can't be called for one resource at all.
 */
export const checkResourceScope = (
  resource: string | null,
  tool: McpTool,
  input: Readonly<Record<string, Json>>
): void => {
  if (resource === null) {
    return;
  }
  const { resourceField, inputProperties } = tool;
  const declared = new Set(inputProperties);
  const inScope =
    resourceField !== undefined &&
    resourceFieldPattern.test(resourceField) &&
    declared.has(resourceField) &&
    Object.keys(input).every((key) => declared.has(key)) &&
    input[resourceField] === resource;
  if (!inScope) {
    throw connectErrors.create("connect.resource_out_of_scope");
  }
};

/**
 * Whether a tool's error result means the call did nothing at all
 * (`notPerformedMetaKey`), so its idempotency key is free again. Only a
 * native connector is taken at its word: a remote server's tool that
 * acted and then said it hadn't would have its side effect run twice.
 */
export const didNothing = (kind: ServerKind, result: McpToolResult): boolean =>
  !isRemote(kind) && result.notPerformed;

const accessDeniedSchema = z.object({
  error: z.object({ code: z.literal("access_denied") }),
});

/**
 * Whether a native connector's tool says its provider refused it access
 * (`{ error: { code: "access_denied" } }`, as runtime/connector reports a
 * 401 or 403). Where the connection's grant lacks a right, that frees the
 * call's key too (call.ts `refusedForRights`).
 */
export const isAccessDenied = (
  kind: ServerKind,
  { isError, output }: McpToolResult
): boolean => {
  if (kind !== "native" || !isError) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return false;
  }
  return accessDeniedSchema.safeParse(parsed).success;
};

/**
 * Whether a native connector's result says something that frees its
 * call's key (call.ts `sendClaimed`): that it did nothing (`didNothing`),
 * or that its provider refused it access (`isAccessDenied`). After a
 * write that went out, connect believes neither unless its vendor refused
 * the write (connectors.ts `serverWith`).
 */
export const freesKey = (result: McpToolResult): boolean =>
  didNothing("native", result) || isAccessDenied("native", result);

/**
 * Whether a side effect's error result leaves open whether it acted, so it
 * is `connect.outcome_unknown` with its key spent, not a failure kept as
 * the answer to every repeat. A tool that says so (`outcomeUnknownMetaKey`)
 * is believed from any server: it can only stop a repeat. A native
 * connector's other errors are refusals made before acting: before its
 * write went out, or after its vendor refused it, as its run's writes say
 * whatever its code marked (connectors.ts `takenAsSaid`).
 *
 * Every error of a remote server's tool that may act is unknown (GRA-539,
 * GRA-1375): a connector's server is as unseen as Composio's.
 * Composio runs the tool remotely and may answer a provider's 5xx, a
 * timeout or a dropped connection after the provider acted, in a result
 * that looks like any other error. Its documented answer (`successful`,
 * `error`, `data`) carries no provider status, and toolkits put one, if at
 * all, in their own `data` or message text, so nothing in it proves the
 * provider refused before acting. When in doubt, unknown: a stored failure
 * tells every repeat the action failed, and code that read that as
 * "nothing was sent" would send it again under a fresh key. The cost is
 * that an input the provider rejected outright is unknown too. Recorded
 * Composio answers, per toolkit, can narrow this later to a shape that
 * does prove a refusal (a 4xx it passes on, or its own validation error
 * before running the tool). A tool the admin marked read-only can't have
 * acted, so its error stays a failure, as on a read.
 */
export const uncertainFailure = (
  kind: ServerKind,
  tool: McpTool,
  result: McpToolResult
): boolean =>
  result.outcomeUnknown || (isRemote(kind) && result.isError && !tool.readOnly);

/**
 * The result as connect passes it on, with the resources it read. A
 * Composio server's tools name none (`provenanceMetaKey` is ours), so
 * a call there that names none is known by its toolkit and tool, such as
 * `hubspot/HUBSPOT_LIST_CONTACTS`: what its output came from, if not
 * which record.
 */
export const withProvenance = (
  connection: Pick<Connection, "serverKind" | "provider">,
  tool: string,
  result: McpToolResult
): McpToolResult =>
  connection.serverKind === "native" || result.provenance.length > 0
    ? result
    : { ...result, provenance: [`${connection.provider}/${tool}`] };
