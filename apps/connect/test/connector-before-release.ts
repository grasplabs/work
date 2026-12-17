/**
 * Give a real sign-in the URL ID and version it had before this release
 * shipped the built-in. Keep its credentials and its connection ID.
 */
export const madeBeforeRelease = async (
  db: D1Database,
  builtin: string,
  connectionId: string,
  url: string,
  registration: "dcr" | { header: string },
  title = "Added by URL"
): Promise<string> => {
  const name = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
  const version = `${name}+0123456789abcdef`;
  const manifest = {
    name,
    provider: name,
    title,
    mcp: { url, registration },
    scopes: [],
    hosts: [],
    credentialHosts: [],
    actions: {},
  };
  await db.batch([
    db
      .prepare(
        "INSERT INTO connector_versions (id, connector, source, code, manifest, provenance, created_by, created_at) VALUES (?, ?, '', '', ?, '{}', 'user-admin', ?)"
      )
      .bind(version, name, JSON.stringify(manifest), Date.now()),
    db
      .prepare(
        "UPDATE connectors SET id = ?, version = ?, url = ?, created_by = 'user-admin' WHERE id = ?"
      )
      .bind(name, version, url, builtin),
    db
      .prepare(
        "UPDATE connections SET server = ?1, provider = ?1 WHERE id = ?2"
      )
      .bind(name, connectionId),
  ]);
  return name;
};
