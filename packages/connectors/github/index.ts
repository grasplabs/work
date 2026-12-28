import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Grasp's app there is a GitHub App: what it reaches is set where it is
  // registered, whatever scopes are asked, and an organization's private
  // repositories only once that organization installs it, which connecting
  // leads to where nothing has it yet (`installations`). Its user tokens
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
    // The app's installations the person's user token can reach; none,
    // and connect sends them to install it. Each names the account it is
    // on, whether that is an organization or a user, whether it reaches
    // all its repositories or those selected, and when it was suspended.
    installations: {
      url: "https://api.github.com/user/installations",
      count: "/total_count",
      accounts: {
        at: "/installations",
        name: "/account/login",
        kind: {
          at: "/account/type",
          organization: "Organization",
          personal: "User",
        },
        reach: {
          at: "/repository_selection",
          all: "all",
          selected: "selected",
        },
        suspended: "/suspended_at",
      },
    },
  },
});
