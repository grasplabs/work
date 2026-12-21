/**
 * An MCP server's URL as compared: its origin, which the parser lowercases,
 * and its path without a trailing slash. Two connectors at one server are
 * one: a release holds no two (connect's build.ts), and a URL a built-in
 * serves can't be added again (connect's `builtInAt`).
 *
 * Its own entry, with nothing beside it, so that what only compares
 * servers (the admin's list of suggested ones) loads no connector schema.
 */
export const mcpServerKey = (url: string): string => {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname.replace(/\/+$/u, "")}`;
};
