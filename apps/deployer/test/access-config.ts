/**
 * The Cloudflare Access team and the admin's two applications the tests'
 * admin trusts: its pages' and its MCP's.
 * Imported by vite.test.config.ts (Node) and the tests (workerd), so it only
 * holds data.
 */
export const accessTeam = {
  issuer: "https://grasp-test.cloudflareaccess.com",
  audience: "test-admin-aud",
  mcpAudience: "test-admin-mcp-aud",
} as const;
