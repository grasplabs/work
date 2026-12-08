import googleWorkspace from "@grasp-os/connector-google-workspace";
import microsoft365 from "@grasp-os/connector-microsoft-365";
import { toolClassOf } from "@grasp-os/shared/connect";
import type {
  CompanyToolClass,
  ConnectionPerson,
} from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { connections, connectionTokens } from "../src/db/schema.ts";
import { finishConnection } from "../src/oauth.ts";
import {
  auditEvents,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  runMaintenance,
  someone,
  startAs,
  stateOf,
} from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { acmeDomain, acmeTenant } from "./provider-config.ts";

// Asking Microsoft and Google only for the rights of the classes a company
// turned on (GRA-717, GRA-756). These start from the ways it can fail: a
// consent asks a right no class that is on needs (sending mail while Reach
// others is off, a shared mailbox nobody pointed Stephen at); a class
// turned on runs on a grant that lacks its rights, instead of asking its
// person to connect again; a connection asked to connect again comes back
// as another, losing its permissions; a right Entra names in another case,
// or by its full URI, counts as missing; Gmail's modifying, which sends
// too, is taken for less than it is.

const providers = fakeProviders();
// Registered after the providers, so their requests go on to them.
fakeInternet(() => new Response("Not found", { status: 404 }));
const audit = auditEvents();

const signIn = ["openid", "profile", "email", "offline_access", "User.Read"];

/** The rights a consent asks Microsoft for, the company having `classes` on. */
const askedFor = async (classes?: CompanyToolClass[]) => {
  const url = await startAs(
    someone(),
    classes === undefined ? {} : { classes }
  );
  return url.searchParams.get("scope")?.split(" ").toSorted();
};

/** Rights as `askedFor` gives them: in no order that matters. */
const rights = (...each: string[]): string[] => each.toSorted();

/** The connection's status and whether it has tokens, as stored. */
const stored = async (connectionId: string) => {
  const db = drizzle(env.DB);
  const connection = await db
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  const tokens = await db
    .select()
    .from(connectionTokens)
    .where(eq(connectionTokens.connectionId, connectionId));
  return { status: connection?.status, tokens: tokens.length };
};

/** As a connection kept before grants were: its grant isn't stored. */
const keptBeforeGrants = async (connectionId: string): Promise<string> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ grantedScopes: null })
    .where(eq(connectionTokens.connectionId, connectionId));
  return connectionId;
};

const active = { status: "active", tokens: 1 };
const askedAgain = { status: "needs_reauth", tokens: 0 };

/** What the defaults' consent is granted, as Entra's answer lists it. */
const defaultGrant =
  "openid profile email offline_access User.Read Mail.ReadWrite MailboxSettings.Read Calendars.ReadWrite Files.ReadWrite.All Tasks.ReadWrite Notes.ReadWrite";

describe("a consent", () => {
  it("asks Microsoft only for the rights of the classes the company turned on", async () => {
    const defaults = [
      ...signIn,
      "Mail.ReadWrite",
      "MailboxSettings.Read",
      "Calendars.ReadWrite",
      "Files.ReadWrite.All",
      "Tasks.ReadWrite",
      "Notes.ReadWrite",
    ];
    await expect(askedFor()).resolves.toStrictEqual(rights(...defaults));
    await expect(askedFor(["read-own", "change-own"])).resolves.toStrictEqual(
      rights(...defaults)
    );
    await expect(askedFor(["read-own"])).resolves.toStrictEqual(
      rights(
        ...signIn,
        "Mail.Read",
        "MailboxSettings.Read",
        "Calendars.Read",
        "Files.Read",
        "Notes.Read",
        // To Do's: Graph has no right for To Do alone.
        "Tasks.Read"
      )
    );
    await expect(
      askedFor(["read-own", "change-own", "reach-others"])
    ).resolves.toStrictEqual(rights(...defaults, "Mail.Send"));
    // Writing every file takes in reading them: asked once, the wider.
    await expect(
      askedFor(["read-own", "read-company", "change-company"])
    ).resolves.toStrictEqual(
      rights(
        ...signIn,
        "Mail.Read",
        "MailboxSettings.Read",
        "Calendars.Read",
        "Notes.Read",
        "Files.ReadWrite.All",
        "Calendars.Read.Shared",
        "Sites.ReadWrite.All",
        // Planner's: changing a plan's tasks takes in reading them.
        "Tasks.ReadWrite"
      )
    );
  });

  it("asks Microsoft to write mail for Reach others, as its drafts are of that class", async () => {
    // The tool rules class a Graph draft as reaching whom it addresses: on
    // its own, Reach others writes mail as well as sending it.
    await expect(askedFor(["reach-others"])).resolves.toStrictEqual(
      rights(...signIn, "Mail.Send", "Mail.ReadWrite")
    );
  });

  it("never asks to send, or for a shared mailbox, while nothing turned that on", async () => {
    const asked = await Promise.all(
      (
        [
          undefined,
          ["read-own", "change-own"],
          ["read-own", "read-company", "change-own", "change-company"],
        ] as const
      ).map(async (classes) => await askedFor(classes && [...classes]))
    );
    expect(
      asked
        .flat()
        .filter((right) =>
          ["Mail.Send", "Mail.Send.Shared", "Mail.ReadWrite.Shared"].includes(
            right ?? ""
          )
        )
    ).toStrictEqual([]);
  });

  it("keeps their own scopes for the admin connections that share a suite's sign-in, whatever the classes", async () => {
    const admin = someone("admin");
    const scopesOf = async (
      provider: "google-documents" | "microsoft-documents",
      classes?: CompanyToolClass[]
    ) => {
      const url = await startAs(admin, {
        provider,
        scope: "shared",
        tenant: provider === "google-documents" ? acmeDomain : acmeTenant,
        ...(classes === undefined ? {} : { classes }),
      });
      return url.searchParams.get("scope");
    };
    const others = ["google-documents", "microsoft-documents"] as const;
    const withClasses = await Promise.all(
      others.map(
        async (provider) =>
          await scopesOf(provider, [
            "read-own",
            "change-own",
            "change-company",
            "reach-others",
          ])
      )
    );
    const without = await Promise.all(
      others.map(async (provider) => await scopesOf(provider))
    );
    expect(withClasses).toStrictEqual(without);
    expect(withClasses.join(" ")).not.toMatch(/Mail\.Send|gmail/u);
  });
});

/** The rights a consent asks for, `classes` on and a shared mailbox pointed at. */
const askedWithSharedMailbox = async (classes: CompanyToolClass[]) => {
  const url = await startAs(someone(), { classes, sharedMailbox: true });
  return url.searchParams.get("scope")?.split(" ") ?? [];
};

describe("a shared mailbox pointed at", () => {
  it("adds shared mailboxes' rights to a consent, and sending from them only with Reach others", async () => {
    const reading = await askedWithSharedMailbox(["read-own", "change-own"]);
    const sending = await askedWithSharedMailbox([
      "read-own",
      "change-own",
      "reach-others",
    ]);
    expect({
      reading: reading.filter((right) => right.endsWith(".Shared")),
      sending: sending.filter((right) => right.endsWith(".Shared")),
    }).toStrictEqual({
      reading: ["Mail.ReadWrite.Shared"],
      sending: ["Mail.ReadWrite.Shared", "Mail.Send.Shared"],
    });
  });

  it("asks the connections without shared mailboxes' rights to connect again", async () => {
    const anna = someone();
    const ben = someone();
    const annas = await connectAccount(providers, anna, {
      ...ownAccount(anna),
      granted: defaultGrant,
    });
    const bens = await connectAccount(providers, ben, {
      ...ownAccount(ben),
      granted: `${defaultGrant} Mail.ReadWrite.Shared`,
    });

    await exports.default.requireClassRights({
      classes: [],
      sharedMailbox: true,
    });

    expect({
      annas: await stored(annas),
      bens: await stored(bens),
    }).toStrictEqual({ annas: askedAgain, bens: active });
  });
});

describe("Read others' words", () => {
  const teamsRights = [
    "Chat.Read",
    "OnlineMeetings.Read",
    "OnlineMeetingTranscript.Read.All",
  ];

  it("is asked of Microsoft only once the company turns it on", async () => {
    const off = await Promise.all(
      (
        [
          undefined,
          ["read-own", "change-own"],
          [
            "read-own",
            "read-company",
            "change-own",
            "change-company",
            "reach-others",
          ],
        ] as const
      ).map(async (classes) => await askedFor(classes && [...classes]))
    );
    expect(
      off.flat().filter((right) => teamsRights.includes(right ?? ""))
    ).toStrictEqual([]);
    // On its own it reads the calendar too, to find the meetings.
    await expect(askedFor(["read-others"])).resolves.toStrictEqual(
      rights(...signIn, "Calendars.Read", ...teamsRights)
    );
  });

  it("asks the connections granted without it to connect again once turned on", async () => {
    const anna = someone();
    const annas = await connectAccount(providers, anna, {
      ...ownAccount(anna),
      granted: defaultGrant,
    });
    const ben = someone();
    const bens = await connectAccount(providers, ben, {
      ...ownAccount(ben),
      granted: `${defaultGrant} Chat.Read OnlineMeetings.Read OnlineMeetingTranscript.Read.All`,
    });

    await exports.default.requireClassRights({ classes: ["read-others"] });

    expect({
      annas: await stored(annas),
      bens: await stored(bens),
    }).toStrictEqual({ annas: askedAgain, bens: active });
  });
});

/**
 * A mail tool's class in its person's own mailbox, as core checks its
 * agent's call there (core's tool-classes.ts): what the company keeps
 * together is the person's own in their own mailbox.
 */
const inOwnMailbox: Readonly<Record<CompanyToolClass, CompanyToolClass>> = {
  "read-own": "read-own",
  "read-company": "read-own",
  "change-own": "change-own",
  "change-company": "change-own",
  "reach-others": "reach-others",
  "read-others": "read-others",
};

describe("Microsoft 365", () => {
  it("asks, with only a tool's own class on, every right the tool needs: no tool needs another class's", async () => {
    const { declaration, manifest } = microsoft365;
    const declaredSignIn = declaration.auth?.signIn;
    const implied: Readonly<Record<string, readonly string[]>> =
      declaredSignIn?.kind === "oauth2"
        ? (declaredSignIn.rights?.implied ?? {})
        : {};
    const lacking = await Promise.all(
      Object.entries(declaration.tools ?? {}).map(
        async ([name, { scopes }]) => {
          const action = manifest.actions[name];
          const toolClass =
            action === undefined ? "never" : toolClassOf(action);
          // A mail tool reaches the person's own mailbox in its class
          // there, and a shared one in its own class, with the shared
          // mailbox's rights a pointer adds.
          const classes: CompanyToolClass[] =
            toolClass === "never"
              ? []
              : [
                  toolClass,
                  ...(action?.mail === undefined
                    ? []
                    : [inOwnMailbox[toolClass]]),
                ];
          const asked = await askedWithSharedMailbox(classes);
          const held = new Set(
            asked.flatMap((right) => [right, ...(implied[right] ?? [])])
          );
          return scopes
            .filter((scope) => !held.has(scope))
            .map((scope) => `${name} (${toolClass}) ${scope}`);
        }
      )
    );
    expect(lacking.flat()).toStrictEqual([]);
  });
});

describe("a class turned on", () => {
  it("asks the connections whose grant lacks its rights to connect again, and only those", async () => {
    const anna = someone();
    const ben = someone();
    const annas = await connectAccount(providers, anna, {
      ...ownAccount(anna),
      granted: defaultGrant,
    });
    // Entra may name a Graph right by its full URI, in its own case.
    const bens = await connectAccount(providers, ben, {
      ...ownAccount(ben),
      granted: `${defaultGrant} https://graph.microsoft.com/mail.send`,
    });

    await exports.default.requireClassRights({ classes: ["reach-others"] });

    expect({
      annas: await stored(annas),
      bens: await stored(bens),
    }).toStrictEqual({ annas: askedAgain, bens: active });
    const recorded = await audit.events();
    // Connections of the other tests here may be asked too: only these two
    // are looked at.
    expect(
      recorded.filter(
        ({ action, target }) =>
          action === "connection.needs_reauth" &&
          (target?.id === annas || target?.id === bens)
      )
    ).toMatchObject([
      {
        actor: { type: "system" },
        target: { type: "connection", id: annas },
        detail: { provider: "microsoft", reason: "class_turned_on" },
      },
    ]);
  });

  it("is given in place: the same connection comes back with the rights, and isn't asked again", async () => {
    const anna = someone();
    const annas = await connectAccount(providers, anna, {
      ...ownAccount(anna),
      granted: defaultGrant,
    });
    await exports.default.requireClassRights({ classes: ["reach-others"] });

    const url = await startAs(anna, {
      classes: ["read-own", "change-own", "reach-others"],
    });
    expect(url.searchParams.get("scope")?.split(" ")).toContain("Mail.Send");
    const { connectionId } = await exports.default.finishConnection({
      person: anna,
      classes: ["read-own", "change-own", "reach-others"],
      sharedMailbox: false,
      state: stateOf(url),
      code: providers.authorize(url.href, {
        ...ownAccount(anna),
        granted: `${defaultGrant} Mail.Send`,
      }),
    });
    await exports.default.requireClassRights({ classes: ["reach-others"] });

    expect({ connectionId, ...(await stored(annas)) }).toStrictEqual({
      connectionId: annas,
      ...active,
    });
  });

  it("refuses a consent whose answer lists no grant: nobody can tell what it holds", async () => {
    const answers = { unsaid: null, empty: "" };
    const outcomes: Record<string, string> = {};
    for (const provider of ["microsoft", "google"] as const) {
      for (const [name, granted] of Object.entries(answers)) {
        const person = someone();
        // oxlint-disable-next-line no-await-in-loop -- each with its own answer
        outcomes[`${provider} ${name}`] = await outcome(
          connectAccount(providers, person, {
            ...ownAccount(person, provider),
            granted,
          })
        );
      }
    }
    expect(outcomes).toStrictEqual({
      "microsoft unsaid": "connection.scopes_refused",
      "microsoft empty": "connection.scopes_refused",
      "google unsaid": "connection.scopes_refused",
      "google empty": "connection.scopes_refused",
    });
  });

  it("leaves a disconnected connection as it is", async () => {
    const ben = someone();
    const bens = await connectAccount(providers, ben, {
      ...ownAccount(ben),
      granted: defaultGrant,
    });
    await exports.default.disconnect({ person: ben, connectionId: bens });

    await exports.default.requireClassRights({
      classes: ["change-company", "reach-others"],
    });

    const { status } = await stored(bens);
    expect(status).toBe("disconnected");
  });
});

/** A Google OAuth scope, by its name under Google's prefix. */
const googleScope = (name: string): string =>
  `https://www.googleapis.com/auth/${name}`;

// The sign-in, and the groups the account is in (reader-groups.ts).
const googleSignIn = [
  "openid",
  "email",
  "profile",
  googleScope("cloud-identity.groups.readonly"),
];

/** The rights a consent asks Google for, the company having `classes` on. */
const googleAskedFor = async (classes?: CompanyToolClass[]) => {
  const url = await startAs(someone(), {
    provider: "google",
    ...(classes === undefined ? {} : { classes }),
  });
  return url.searchParams.get("scope")?.split(" ").toSorted();
};

/**
 * The defaults' rights at Google: Read own (mail, and the person's own
 * Drive, which only `drive.readonly` reads) and Change own.
 */
const googleDefaults = [
  ...googleSignIn,
  googleScope("gmail.modify"),
  googleScope("calendar.events"),
  googleScope("calendar.calendarlist.readonly"),
  googleScope("drive.file"),
  googleScope("drive.readonly"),
];

/**
 * What the defaults' consent is granted, as Google's answer lists it: the
 * sign-in's by their full URIs.
 */
const googleDefaultGrant = [
  "openid",
  googleScope("userinfo.email"),
  googleScope("userinfo.profile"),
  ...googleDefaults.slice(googleSignIn.length),
].join(" ");

/**
 * Connects someone's own Google account, granted `granted`, the company
 * having `classes` on as the consent comes back.
 */
const connectGoogle = async (
  granted?: string,
  classes?: CompanyToolClass[]
) => {
  const person = someone();
  const connectionId = await connectAccount(
    providers,
    person,
    {
      ...ownAccount(person, "google"),
      ...(granted === undefined ? {} : { granted }),
    },
    classes === undefined ? {} : { classes }
  );
  return { person, connectionId };
};

describe("Google Workspace", () => {
  it("asks Google only for the rights of the classes the company turned on", async () => {
    await expect(googleAskedFor()).resolves.toStrictEqual(
      rights(...googleDefaults)
    );
    await expect(googleAskedFor(["read-own"])).resolves.toStrictEqual(
      rights(
        ...googleSignIn,
        googleScope("gmail.readonly"),
        googleScope("drive.readonly")
      )
    );
    await expect(
      googleAskedFor(["read-own", "read-company"])
    ).resolves.toStrictEqual(
      rights(
        ...googleSignIn,
        googleScope("gmail.readonly"),
        googleScope("calendar.events.readonly"),
        // The calendar sync's read of the person's entry for it.
        googleScope("calendar.calendarlist.readonly"),
        googleScope("drive.readonly")
      )
    );
    // Writing events takes in reading them: asked once, the wider. Read
    // own reads Drive already, so read company asks nothing more.
    await expect(
      googleAskedFor(["read-own", "change-own", "read-company"])
    ).resolves.toStrictEqual(rights(...googleDefaults));
    // Google has no tool that changes the company's: it asks nothing more.
    await expect(
      googleAskedFor(["read-own", "change-own", "change-company"])
    ).resolves.toStrictEqual(rights(...googleDefaults));
  });

  it("asks to send only with Reach others, which under gmail.modify only its class holds back", async () => {
    // Read own alone can't send; Reach others adds sending, and nothing else.
    await expect(googleAskedFor(["read-own"])).resolves.not.toContain(
      googleScope("gmail.send")
    );
    await expect(
      googleAskedFor(["read-own", "reach-others"])
    ).resolves.toStrictEqual(
      rights(
        ...googleSignIn,
        googleScope("gmail.readonly"),
        googleScope("drive.readonly"),
        googleScope("gmail.send")
      )
    );
    // Change own's labelling and drafting need gmail.modify, which sends
    // too: Gmail has no right that modifies but can't send. So the consent
    // is the same with Reach others as without, and the grant could send
    // either way; core refuses mail.send while the class is off.
    await expect(
      googleAskedFor(["read-own", "change-own", "reach-others"])
    ).resolves.toStrictEqual(await googleAskedFor(["read-own", "change-own"]));

    // So turning Reach others on asks again only a grant that can't send.
    const modifying = await connectGoogle(googleDefaultGrant);
    const reading = await connectGoogle(
      `openid ${googleScope("userinfo.email")} ${googleScope("gmail.readonly")}`,
      ["read-own"]
    );
    await exports.default.requireClassRights({ classes: ["reach-others"] });
    expect({
      modifying: await stored(modifying.connectionId),
      reading: await stored(reading.connectionId),
    }).toStrictEqual({ modifying: active, reading: askedAgain });
  });

  it("asks, with only a tool's own class on, every right the tool needs: no tool needs another class's", async () => {
    const { declaration, manifest } = googleWorkspace;
    const googleSignInDeclared = declaration.auth?.signIn;
    const implied: Readonly<Record<string, readonly string[]>> =
      googleSignInDeclared?.kind === "oauth2"
        ? (googleSignInDeclared.rights?.implied ?? {})
        : {};
    const lacking = await Promise.all(
      Object.entries(declaration.tools ?? {}).map(
        async ([name, { scopes }]) => {
          const action = manifest.actions[name];
          const toolClass =
            action === undefined ? "never" : toolClassOf(action);
          const asked = await googleAskedFor(
            toolClass === "never" ? [] : [toolClass]
          );
          const held = new Set(
            (asked ?? []).flatMap((right) => [right, ...(implied[right] ?? [])])
          );
          return scopes
            .filter((scope) => !held.has(scope))
            .map((scope) => `${name} (${toolClass}) ${scope}`);
        }
      )
    );
    expect(lacking.flat()).toStrictEqual([]);
    // So with Reach others on and Change own off, no label change goes to
    // Google with a grant that lacks gmail.modify: its class is off.
    expect(
      toolClassOf(
        manifest.actions["gmail.users.messages.modify"] ?? {
          readOnly: true,
          reach: "others",
        }
      )
    ).toBe("change-own");
  });

  it("asks the connections whose grant lacks a class's rights to connect again, in place, and only those", async () => {
    // Anna's grant is from before Read own read the person's own Drive.
    const anna = await connectGoogle(
      googleDefaultGrant
        .split(" ")
        .filter((right) => right !== googleScope("drive.readonly"))
        .join(" ")
    );
    const ben = await connectGoogle(googleDefaultGrant);

    await exports.default.requireClassRights({ classes: ["read-company"] });

    expect({
      annas: await stored(anna.connectionId),
      bens: await stored(ben.connectionId),
    }).toStrictEqual({ annas: askedAgain, bens: active });
    const recorded = await audit.events();
    expect(
      recorded.filter(
        ({ action, target }) =>
          action === "connection.needs_reauth" &&
          (target?.id === anna.connectionId || target?.id === ben.connectionId)
      )
    ).toMatchObject([
      {
        target: { type: "connection", id: anna.connectionId },
        detail: { provider: "google", reason: "class_turned_on" },
      },
    ]);

    const url = await startAs(anna.person, {
      provider: "google",
      classes: ["read-own", "change-own", "read-company"],
    });
    expect(url.searchParams.get("scope")?.split(" ")).toContain(
      googleScope("drive.readonly")
    );
    const { connectionId } = await exports.default.finishConnection({
      person: anna.person,
      classes: ["read-own", "change-own", "read-company"],
      sharedMailbox: false,
      state: stateOf(url),
      code: providers.authorize(url.href, {
        ...ownAccount(anna.person, "google"),
        granted: googleDefaultGrant,
      }),
    });
    await exports.default.requireClassRights({ classes: ["read-company"] });
    expect({
      connectionId,
      ...(await stored(anna.connectionId)),
    }).toStrictEqual({ connectionId: anna.connectionId, ...active });
  });

  it("asks again for a connection made before grants were kept: its connector declares no old set", async () => {
    const kept = await connectGoogle(googleDefaultGrant);
    const unkept = await connectGoogle(googleDefaultGrant);
    await keptBeforeGrants(unkept.connectionId);

    await exports.default.requireClassRights({ classes: ["reach-others"] });
    expect({
      kept: await stored(kept.connectionId),
      unkept: await stored(unkept.connectionId),
    }).toStrictEqual({ kept: active, unkept: askedAgain });
  });
});

/** How many connections `person` owns, live or not. */
const connectionsOf = async (person: ConnectionPerson): Promise<number> => {
  const rows = await drizzle(env.DB)
    .select({ id: connections.id })
    .from(connections)
    .where(eq(connections.ownerUserId, person.userId));
  return rows.length;
};

/**
 * How a refused consent ends: no connection, and at Google no grant
 * (Microsoft revokes none).
 */
const refused = (provider: "google" | "microsoft") => ({
  ended: "connection.consent_partial",
  connections: 0,
  grantLive: provider === "microsoft",
});

/** How a kept consent ends. */
const kept = { ended: "ok", connections: 1, grantLive: true };

/** Every right in `grant` as Entra may list it: lower case, by its full URI. */
const asEntraLists = (grant: string): string =>
  grant
    .split(" ")
    .map((right) =>
      /^[A-Z]/u.test(right)
        ? `https://graph.microsoft.com/${right.toLowerCase()}`
        : right
    )
    .join(" ");

// A consent coming back is kept only if its grant holds what the classes
// on as it comes back need. The ways it can fail: a right the person left
// unticked on Google's consent screen, or an organization's policy didn't
// grant, kept as connected, to fail at the provider's first call; a grant
// read too strictly (another order, case or prefix, more besides, a right
// that takes in the one asked) refused; a refused consent leaving a
// connection or a live grant behind, or revoking the grant of the same
// account's live connection; a reconnect in place granted too little
// taken; the classes as the consent started counted, not as it comes back.
describe("a consent coming back", () => {
  it("is refused when granted less than the classes on need, and read past order, case, prefix and what else it holds", async () => {
    const answers = {
      // Google's consent screen lets a person leave a right unticked.
      "google, drive.file unticked": {
        provider: "google",
        granted: googleDefaultGrant.replace(
          ` ${googleScope("drive.file")}`,
          ""
        ),
      },
      "google, all but reading mail unticked": {
        provider: "google",
        granted: `openid ${googleScope("userinfo.email")} ${googleScope("gmail.readonly")}`,
      },
      "microsoft, without writing calendars": {
        provider: "microsoft",
        granted: defaultGrant.replace(" Calendars.ReadWrite", ""),
      },
      "microsoft, a shared mailbox pointed at, without its rights": {
        provider: "microsoft",
        granted: defaultGrant,
        sharedMailbox: true,
      },
      "google, in reverse order, with more besides": {
        provider: "google",
        granted: [
          ...googleDefaultGrant.split(" ").toReversed(),
          googleScope("calendar.events.readonly"),
        ].join(" "),
      },
      // Modifying mail takes in reading it, which Read own asks for.
      "google, Read own on, granted the wider right": {
        provider: "google",
        granted: `openid ${googleScope("gmail.modify")} ${googleScope("drive.readonly")}`,
        classes: ["read-own"],
      },
      "microsoft, in lower case, by full URIs": {
        provider: "microsoft",
        granted: asEntraLists(defaultGrant),
      },
    } satisfies Record<
      string,
      {
        provider: "google" | "microsoft";
        granted: string;
        classes?: CompanyToolClass[];
        sharedMailbox?: boolean;
      }
    >;
    const outcomes: Record<string, unknown> = {};
    for (const [name, answer] of Object.entries(answers)) {
      const person = someone();
      const account = {
        ...ownAccount(person, answer.provider),
        granted: answer.granted,
      };
      // oxlint-disable-next-line no-await-in-loop -- each with its own answer
      const ended = await outcome(
        connectAccount(providers, person, account, {
          ...("classes" in answer ? { classes: answer.classes } : {}),
          ...("sharedMailbox" in answer
            ? { sharedMailbox: answer.sharedMailbox }
            : {}),
        })
      );
      outcomes[name] = {
        ended,
        // oxlint-disable-next-line no-await-in-loop -- each with its own answer
        connections: await connectionsOf(person),
        grantLive: providers.grantHolds(account),
      };
    }
    expect(outcomes).toStrictEqual({
      "google, drive.file unticked": refused("google"),
      "google, all but reading mail unticked": refused("google"),
      "microsoft, without writing calendars": refused("microsoft"),
      "microsoft, a shared mailbox pointed at, without its rights":
        refused("microsoft"),
      "google, in reverse order, with more besides": kept,
      "google, Read own on, granted the wider right": kept,
      "microsoft, in lower case, by full URIs": kept,
    });
  });

  it("is held to the classes on as it comes back, not as it started", async () => {
    const person = someone();
    // Started with Read own alone on; Change own turned on meanwhile.
    const url = await startAs(person, {
      provider: "google",
      classes: ["read-own"],
    });
    const account = {
      ...ownAccount(person, "google"),
      granted: `openid ${googleScope("userinfo.email")} ${googleScope("gmail.readonly")} ${googleScope("drive.readonly")}`,
    };
    await expect(
      outcome(
        exports.default.finishConnection({
          person,
          classes: ["read-own", "change-own"],
          sharedMailbox: false,
          state: stateOf(url),
          code: providers.authorize(url.href, account),
        })
      )
    ).resolves.toBe("connection.consent_partial");
    expect({
      connections: await connectionsOf(person),
      grantLive: providers.grantHolds(account),
    }).toStrictEqual({ connections: 0, grantLive: false });
  });

  it("refused in place, leaves the connection waiting to be connected again, until one holds the rights", async () => {
    // Anna's grant is from before Read own read the person's own Drive.
    const beforeDrive = googleDefaultGrant
      .split(" ")
      .filter((right) => right !== googleScope("drive.readonly"))
      .join(" ");
    const anna = await connectGoogle(beforeDrive);
    await exports.default.requireClassRights({ classes: ["read-company"] });
    const classes: CompanyToolClass[] = [
      "read-own",
      "change-own",
      "read-company",
    ];
    const again = async (granted: string) =>
      await outcome(
        connectAccount(
          providers,
          anna.person,
          { ...ownAccount(anna.person, "google"), granted },
          { classes }
        )
      );
    // Drive's reading left unticked.
    const short = await again(beforeDrive);
    const waiting = await stored(anna.connectionId);
    const whole = await again(googleDefaultGrant);
    expect({
      short,
      waiting,
      whole,
      now: await stored(anna.connectionId),
      connections: await connectionsOf(anna.person),
    }).toStrictEqual({
      short: "connection.consent_partial",
      waiting: askedAgain,
      whole: "ok",
      now: active,
      connections: 1,
    });
  });

  it("refused for an account they may not connect, says that before what the consent lacks, and leaves a connection of it and its grant as they are", async () => {
    const anna = await connectGoogle(googleDefaultGrant);
    const short = `openid ${googleScope("gmail.readonly")}`;
    const annas = { ...ownAccount(anna.person, "google"), granted: short };
    const someoneElses = {
      ...ownAccount(someone(), "google"),
      granted: short,
    };
    expect({
      connectedAlready: await outcome(
        connectAccount(providers, anna.person, annas)
      ),
      notTheirs: await outcome(
        connectAccount(providers, anna.person, someoneElses)
      ),
    }).toStrictEqual({
      connectedAlready: "connection.already_connected",
      notTheirs: "connection.not_own_account",
    });
    // At Google, revoking any token of the account would end its grant.
    expect({
      annas: await stored(anna.connectionId),
      grantLive: providers.grantHolds(annas),
    }).toStrictEqual({ annas: active, grantLive: true });
  });
});

/** The revokes owed for connection `connectionId`, by why. */
const owedFor = async (connectionId: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT reason FROM token_revocations WHERE connection_id = ?"
  )
    .bind(connectionId)
    .all<{ reason: string }>();
  return results.map(({ reason }) => reason);
};

/** Time passes: every owed revoke of `connectionId` is due. */
const owedDue = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE token_revocations SET retry_at = 0 WHERE connection_id = ?"
  )
    .bind(connectionId)
    .run();
};

/** Waits, a turn of the event loop at a time, until `done` says so. */
const until = async (done: () => boolean): Promise<void> => {
  while (!done()) {
    // oxlint-disable-next-line no-await-in-loop -- each turn looks again
    await scheduler.wait(1);
  }
};

/**
 * Comes back from Google as `account` consenting at `url`, as `person`, and
 * holds there: the code exchanged, the account's addresses being read with
 * the new token, nothing kept yet. `finish` lets it go on. The read goes
 * through the connector's egress, a request of its own, so the two sides
 * hand over by flags: a promise resolved there would wake the test in that
 * request, which ends with the read.
 */
const comingBack = async (
  person: ConnectionPerson,
  url: URL,
  account: Parameters<typeof providers.authorize>[1]
) => {
  let lookingUp = false;
  let held = true;
  providers.state.profile = async () => {
    providers.state.profile = undefined;
    lookingUp = true;
    await until(() => !held);
    return new Response(null, { status: 503 });
  };
  // In connect itself: the request finishing it is under way.
  const finishing = finishConnection(env, {
    person,
    ...classesNow,
    state: stateOf(url),
    code: providers.authorize(url.href, account),
  });
  await until(() => lookingUp);
  return {
    finish: async () => {
      held = false;
      return await finishing;
    },
  };
};

// A connection asked to connect again gives its tokens up while its grant
// is still valid (GRA-1196). From the ways it can fail: the grant stays
// live with nothing left to revoke it, should the person never connect
// again; the copy kept to revoke it is used for anything else; revoking it
// ends the grant the person just gave by connecting again in place.
describe("a grant asked to connect again", () => {
  it("is revoked as owed at Google, should the person not connect again", async () => {
    const anna = await connectGoogle(googleDefaultGrant);
    const account = ownAccount(anna.person, "google");

    await exports.default.requireClassRights({ classes: ["read-company"] });
    const owed = await owedFor(anna.connectionId);
    const live = providers.grantHolds(account);
    await owedDue(anna.connectionId);
    await runMaintenance();

    const recorded = await audit.events();
    expect({
      stored: await stored(anna.connectionId),
      owed,
      live,
      revoked: !providers.grantHolds(account),
      left: await owedFor(anna.connectionId),
      ended: recorded
        .filter(
          ({ action, target }) =>
            action === "connection.revoked" && target?.id === anna.connectionId
        )
        .map(({ detail }) => detail),
    }).toMatchObject({
      stored: askedAgain,
      owed: ["needs_reauth"],
      live: true,
      revoked: true,
      left: [],
      ended: [{ owedFor: "needs_reauth", outcome: "revoked" }],
    });
  });

  it("is left to the grant the person gave by connecting again in place first", async () => {
    const anna = await connectGoogle(googleDefaultGrant);
    const account = ownAccount(anna.person, "google");
    await exports.default.requireClassRights({ classes: ["read-company"] });
    const url = await startAs(anna.person, {
      provider: "google",
      classes: ["read-own", "change-own", "read-company"],
    });
    await exports.default.finishConnection({
      ...classesNow,
      person: anna.person,
      state: stateOf(url),
      code: providers.authorize(url.href, {
        ...account,
        granted: `${googleDefaultGrant} ${googleScope("drive.readonly")}`,
      }),
    });
    const asked = providers.revocations().length;

    await owedDue(anna.connectionId);
    await runMaintenance();

    const recorded = await audit.events();
    expect({
      stored: await stored(anna.connectionId),
      grant: providers.grantHolds(account),
      revokes: providers.revocations().length - asked,
      left: await owedFor(anna.connectionId),
      superseded: recorded.some(
        ({ action, target }) =>
          action === "connection.revoke_superseded" &&
          target?.id === anna.connectionId
      ),
    }).toStrictEqual({
      stored: active,
      grant: true,
      revokes: 0,
      left: [],
      superseded: true,
    });
  });

  it("waits while the person is signing in to connect it again, so the consent on its way keeps its grant", async () => {
    const anna = await connectGoogle(googleDefaultGrant);
    const account = ownAccount(anna.person, "google");
    await exports.default.requireClassRights({ classes: ["read-company"] });
    // On Google's consent page now: the flow is open.
    await startAs(anna.person, { provider: "google" });
    const asked = providers.revocations().length;

    await owedDue(anna.connectionId);
    await runMaintenance();

    const owed = await env.DB.prepare(
      "SELECT attempts, retry_at AS retryAt FROM token_revocations WHERE connection_id = ?"
    )
      .bind(anna.connectionId)
      .first<{ attempts: number; retryAt: number }>();
    expect({
      revokes: providers.revocations().length - asked,
      grant: providers.grantHolds(account),
      attempts: owed?.attempts,
      later: (owed?.retryAt ?? 0) > Date.now(),
    }).toStrictEqual({ revokes: 0, grant: true, attempts: 0, later: true });
  });

  it("waits while a sign-in to connect it again is coming back, so the tokens it has from the consent are never revoked before they are kept", async () => {
    const anna = await connectGoogle(googleDefaultGrant);
    const account = ownAccount(anna.person, "google");
    await exports.default.requireClassRights({ classes: ["read-company"] });
    const url = await startAs(anna.person, {
      provider: "google",
      classes: ["read-own", "change-own", "read-company"],
    });
    const { finish } = await comingBack(anna.person, url, {
      ...account,
      granted: `${googleDefaultGrant} ${googleScope("drive.readonly")}`,
    });
    const asked = providers.revocations().length;

    await owedDue(anna.connectionId);
    await runMaintenance();
    const { connectionId } = await finish();
    await owedDue(anna.connectionId);
    await runMaintenance();

    expect({
      same: connectionId === anna.connectionId,
      stored: await stored(anna.connectionId),
      grant: providers.grantHolds(account),
      revokes: providers.revocations().length - asked,
      left: await owedFor(anna.connectionId),
    }).toStrictEqual({
      same: true,
      stored: active,
      grant: true,
      revokes: 0,
      left: [],
    });
  });

  it.for([
    { by: "her", other: false },
    { by: "another admin", other: true },
  ])(
    "waits for a shared sign-in of the same account coming back too, by $by, the grant at Google being the account's whatever the scope",
    async ({ other }) => {
      const anna = someone("admin");
      // An admin connects any account as shared, not only their own.
      const admin = other ? someone("admin") : anna;
      const account = ownAccount(anna, "google");
      const personal = await connectAccount(providers, anna, {
        ...account,
        granted: googleDefaultGrant,
      });
      // Google is down as she disconnects: the revoke is owed.
      providers.state.revoke = async () =>
        await Promise.resolve(new Response(null, { status: 503 }));
      await exports.default.disconnect({
        person: anna,
        connectionId: personal,
      });
      providers.state.revoke = undefined;
      const url = await startAs(admin, { provider: "google", scope: "shared" });
      const { finish } = await comingBack(admin, url, {
        ...account,
        granted: googleDefaultGrant,
      });
      const asked = providers.revocations().length;

      await owedDue(personal);
      await runMaintenance();
      const { connectionId: shared } = await finish();
      await owedDue(personal);
      await runMaintenance();

      expect({
        stored: await stored(shared),
        grant: providers.grantHolds(account),
        revokes: providers.revocations().length - asked,
        left: await owedFor(personal),
      }).toStrictEqual({ stored: active, grant: true, revokes: 0, left: [] });
    }
  );

  it("owes nothing at Microsoft, which can't revoke a grant", async () => {
    const anna = someone();
    const annas = await connectAccount(providers, anna, {
      ...ownAccount(anna),
      granted: defaultGrant,
    });

    await exports.default.requireClassRights({
      classes: [],
      sharedMailbox: true,
    });

    expect({
      stored: await stored(annas),
      owed: await owedFor(annas),
    }).toStrictEqual({ stored: askedAgain, owed: [] });
  });
});
