import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Grasp's app there is a GitHub App: what it reaches is set where it is
  // registered, whatever scopes are asked, and an organization's private
  // repositories only once that organization installs it. Its user tokens
  // must expire: only those come with the refresh token a connection needs.
  // GitHub names no revocation endpoint. The server is free with an account;
  // only writes can cost, by starting the company's GitHub Actions or Copilot.
  id: "github",
  name: "GitHub",
  catalog: {
    category: "Developer tools",
    tags: ["Source control", "Issue tracking"],
  },
  mcp: {
    url: "https://api.githubcopilot.com/mcp/",
    registration: "grasp",
    oauth: {
      issuer: "https://github.com/login/oauth",
      authorizationEndpoint: "https://github.com/login/oauth/authorize",
      tokenEndpoint: "https://github.com/login/oauth/access_token",
      invalidGrantErrors: ["bad_refresh_token"],
      // Else GitHub signs a person straight back in, as the account their
      // browser is signed in to, with the authorization it remembers: they
      // could neither pick another account nor see what they approve.
      authorizationParams: { prompt: "select_account" },
    },
  },
});
