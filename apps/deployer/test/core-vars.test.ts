import {
  appLabel,
  appOriginOf,
  appsOriginSchema,
  clientOfAppLabel,
} from "@grasp-os/shared/app-addresses";
import { mailInboxSchema } from "@grasp-os/shared/deployment-config";
import {
  appsDomain,
  clientDomain,
  platformMailSender,
  stages,
} from "@grasp-os/shared/names";
import { describe, expect, it } from "vite-plus/test";

import { oauthRelayOf } from "../src/deploy/context.ts";
import { derivedCoreConfig } from "../src/deploy/core-config.ts";
import { configuredCoreVars } from "../src/deploy/core-vars.ts";
import { staff } from "./hosting.ts";

// A placed client's core vars (src/deploy/core-vars.ts), as its operation
// uploads core with them (src/hosting/operation/render.ts): what the admin
// derives and the change core records.

const domain = "grasp.test";

const signIn = {
  domains: ["acme.test"],
  admins: ["ada@acme.test"],
  googleHostedDomain: "acme.test",
};

const change = {
  by: staff.email,
  what: "release",
  release: "26.01.100000001",
  at: new Date(0).toISOString(),
} as const;

describe("a placed client's core vars", () => {
  it("gives core what the admin derives and the change it records, and nothing else", () => {
    const clientId = "acme";

    const vars = configuredCoreVars(
      clientId,
      derivedCoreConfig({
        clientId,
        name: "Acme",
        stage: "production",
        signIn: JSON.stringify(signIn),
        domain,
      }),
      change
    );

    expect({
      names: Object.keys(vars).toSorted(),
      clientId: vars.CLIENT_ID,
      name: vars.CLIENT_NAME,
      mailFrom: vars.MAIL_FROM,
      mailInbox: vars.MAIL_INBOX,
      change: vars.PLATFORM_CHANGE,
    }).toStrictEqual({
      names: [
        "APPS_ORIGIN",
        "CLIENT_ID",
        "CLIENT_NAME",
        "MAIL_FROM",
        "MAIL_INBOX",
        "PLATFORM_CHANGE",
        "RUNTIME_PROFILE",
        "SIGN_IN",
      ],
      clientId,
      name: "Acme",
      // The stage's one sender, whatever the organization.
      mailFrom: platformMailSender("production"),
      // Its own inbox, on the stage's inbound mail domain.
      mailInbox: "acme@joingrasp.email",
      change,
    });
  });

  it("gives each stage's clients an inbox of their own on that stage's inbound mail domain, which core takes", () => {
    const inboxes = stages.map(
      (stage) =>
        derivedCoreConfig({
          clientId: "noordkade",
          name: "Noordkade",
          stage,
          signIn: null,
          domain: clientDomain(stage),
        }).MAIL_INBOX
    );

    expect({
      inboxes,
      taken: inboxes.map((inbox) => mailInboxSchema.safeParse(inbox).success),
    }).toStrictEqual({
      inboxes: [
        "noordkade@joingrasp.email",
        "noordkade@joingrasp-staging.email",
      ],
      taken: [true, true],
    });
  });
});

describe("a placed client's Apps' addresses", () => {
  it("puts each stage's clients' Apps on that stage's Apps' domain, in a label the router reads the client back from", async () => {
    const seen = await Promise.all(
      stages.map(async (stage) => {
        const appsOrigin = derivedCoreConfig({
          clientId: "noord-kade",
          name: "Noordkade",
          stage,
          signIn: null,
          domain: clientDomain(stage),
        }).APPS_ORIGIN;
        const parsed = appsOriginSchema.safeParse(appsOrigin);
        const draft = new URL(
          appOriginOf(String(appsOrigin), await appLabel("app_1", "draft"))
        );
        const label = draft.hostname.slice(0, -`.${appsDomain(stage)}`.length);
        return {
          taken: parsed.success,
          domain: draft.hostname.endsWith(`.${appsDomain(stage)}`),
          client: clientOfAppLabel(label),
        };
      })
    );

    expect(seen).toStrictEqual([
      { taken: true, domain: true, client: "noord-kade" },
      { taken: true, domain: true, client: "noord-kade" },
    ]);
  });
});

/** Client acme's derived `SIGN_IN` under `servedUnder`, as an admin with `vars` deploys it. */
const signInWith = (stage: string, servedUnder: string): unknown => {
  const relay = oauthRelayOf({ STAGE: stage, CLIENT_DOMAIN: servedUnder });
  return derivedCoreConfig({
    clientId: "acme",
    name: "Acme",
    stage: "production",
    signIn: JSON.stringify(signIn),
    domain: servedUnder,
    ...(relay === undefined ? {} : { oauthRelay: relay }),
  }).SIGN_IN;
};

/** What deriving acme's config in relay mode under staging's domain gives: its error's code, or that it was taken. */
const refusal = (): unknown => {
  try {
    derivedCoreConfig({
      clientId: "acme",
      name: "Acme",
      stage: "production",
      signIn: JSON.stringify(signIn),
      domain: clientDomain("staging"),
      oauthRelay: "production",
    });
  } catch (error) {
    return error instanceof Error && "code" in error ? error.code : "thrown";
  }
  return "taken";
};

describe("a hosted client's sign-in, in relay mode", () => {
  it("sends each stage's hosted clients through that stage's relay host, naming none of Grasp's sign-in apps, which the router's broker alone holds", () => {
    // Its Google Workspace and Grasp's own, for its staff: no client id.
    const idps = {
      domains: signIn.domains,
      admins: signIn.admins,
      google: { hostedDomain: "acme.test" },
      staff: { hostedDomain: "joingrasp.com" },
    };

    expect(
      stages.map((stage) => signInWith(stage, clientDomain(stage)))
    ).toStrictEqual([
      {
        origin: "https://acme.joingrasp.app",
        callbackOrigin: "https://auth.joingrasp.app",
        ...idps,
      },
      {
        origin: "https://acme.staging.joingrasp.app",
        callbackOrigin: "https://auth.staging.joingrasp.app",
        ...idps,
      },
    ]);
  });

  it("names no relay for a client under a domain no stage's relay serves, or another stage's", () => {
    const config = signInWith("production", domain);
    const other = signInWith("production", clientDomain("staging"));

    expect(other).not.toHaveProperty("callbackOrigin");
    expect(config).toMatchObject({ origin: `https://acme.${domain}` });
    expect(config).not.toHaveProperty("callbackOrigin");
  });

  it("refuses relay mode for a client under a domain its stage's relay doesn't serve", () => {
    expect(refusal()).toBe("sign_in_incomplete");
  });

  it("names the onboarding its company starts with, only where staff chose one", () => {
    const inputs = {
      clientId: "acme",
      name: "Acme",
      stage: "production" as const,
      signIn: JSON.stringify(signIn),
      domain,
    };
    expect({
      chosen: derivedCoreConfig({ ...inputs, startingFlow: "setup" })
        .ONBOARDING_START,
      whole: "ONBOARDING_START" in derivedCoreConfig(inputs),
      none:
        "ONBOARDING_START" in
        derivedCoreConfig({ ...inputs, startingFlow: null }),
    }).toStrictEqual({ chosen: "setup", whole: false, none: false });
  });

  it("says since when its deployment is closed, only for a company added with an onboarding", () => {
    const inputs = {
      clientId: "acme",
      name: "Acme",
      stage: "production" as const,
      signIn: JSON.stringify(signIn),
      domain,
    };
    const added = new Date("2026-11-21T09:00:00.000Z");
    expect({
      closed: derivedCoreConfig({ ...inputs, closedFrom: added })
        .ONBOARDING_CLOSED_FROM,
      open: "ONBOARDING_CLOSED_FROM" in derivedCoreConfig(inputs),
    }).toStrictEqual({ closed: "2026-11-21T09:00:00.000Z", open: false });
  });
});
