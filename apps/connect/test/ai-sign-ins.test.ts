import { aiSignInErrors } from "@grasp-os/shared/ai-sign-ins";
import { roleErrors } from "@grasp-os/shared/roles";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  finishAiSignIn,
  resealAiSignIns,
  startAiSignIn,
  tokenForPerson,
} from "../src/ai-sign-ins.ts";
import { resealFlows } from "../src/oauth.ts";
import { VaultError } from "../src/vault.ts";
import { accessLifetimeSeconds, fakeChatGPT } from "./chatgpt-fake.ts";
import { auditEvents, outcome, runMaintenance, someone } from "./connect.ts";
import { json } from "./internet.ts";

// A person's own ChatGPT account (src/ai-sign-ins.ts), from its threat
// model first. The ways it can fail:
// - a sign-in finished in someone else's name, twice, late, or from an
//   address that isn't the one the vendor sends a browser back to: an
//   attacker's account in a victim's chats, or a victim's in theirs;
// - a connection's flow finished as one of these, or the other way round;
// - tokens that come back after the person signed out, was removed or was
//   erased: a finish or a refresh that was under way;
// - two refreshes of one rotating token, which the vendor takes for theft,
//   and a sign-in lost, or kept, for the wrong answer of the vendor;
// - a token, code or verifier sent on by a redirect;
// - a client ID, which the pasted address names and so anyone can have
//   written, that reaches more than one form field of the one token
//   endpoint, or that a sign-in it isn't of is refreshed with;
// - tokens kept that can't do what they are for: not granted for direct
//   use, with nothing to renew them by, or with no time they last;
// - one person's tokens used for another, through a request or a row moved
//   in the database, or ever answered over RPC;
// - a secret in a log line, an audit event or the database in plain;
// - an act with no record of it, or recorded twice.
//
// Known and accepted: someone can be talked into giving an attacker the
// address they ended on. That the attacker's flow is single-use, lasts ten
// minutes and finishes only for the attacker limits it to the account of
// the person who was talked into it.

const vendor = fakeChatGPT();
const audit = auditEvents();

const person = () => ({ userId: someone().userId, staff: false });
type Person = ReturnType<typeof person>;

/** The code something was refused with, or "ok". */
const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "ok";
  } catch (error) {
    return (
      aiSignInErrors.codeOf(error) ?? roleErrors.codeOf(error) ?? String(error)
    );
  }
};

const start = async (who: Person): Promise<string> => {
  const { url } = await exports.default.startAiSignIn({ person: who });
  return url;
};

const finish = async (who: Person, address: string): Promise<void> => {
  await exports.default.finishAiSignIn({ person: who, address });
};

const signIn = async (who: Person, account?: string): Promise<void> => {
  await finish(who, vendor.authorize(await start(who), account));
};

/** Whose account a model call of `who`'s would be made with. */
const accountOf = async ({ userId }: Person, on = env) =>
  vendor.accountOf(await tokenForPerson(on, userId));

const signedIn = async (who: Person): Promise<boolean> => {
  const status = await exports.default.aiSignIn({ person: who });
  return status.signedIn;
};

const signOut = async (who: Person) =>
  await exports.default.signOutOfAi({ person: who });

/** How many rows `who` has: their sign-in, and their flows. */
const kept = async (who: Person) =>
  await env.DB.prepare(
    `SELECT
       (SELECT count(*) FROM ai_sign_ins WHERE user_id = ?1) AS signIns,
       (SELECT count(*) FROM oauth_flows WHERE user_id = ?1) AS flows`
  )
    .bind(who.userId)
    .first<{ signIns: number; flows: number }>();

/** What was recorded: each event's action, actor, target and detail. */
const recorded = async () => {
  const events = await audit.events();
  return events.map(({ action, actor, target, detail }) => ({
    action,
    actor,
    target,
    detail,
  }));
};

/** The event of an act of `who`'s own. */
const event = (who: Person, act: string, detail = {}) => ({
  action: `ai_sign_in.${act}`,
  actor: { type: "person", userId: who.userId },
  target: { type: "person", id: who.userId },
  detail: { provider: "chatgpt", ...detail },
});

/** `address` with its parameter `name` as `value`, in its place. */
const withParam = (address: string, name: string, value: string): string => {
  const url = new URL(address);
  url.searchParams.set(name, value);
  return url.href;
};

const paramOf = (address: string, name: string): string =>
  new URL(address).searchParams.get(name) ?? "";

/** Time passes. */
const later = (ms: number): void => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
};

/** The access token runs out. */
const expired = (): void => {
  later(accessLifetimeSeconds * 1000);
};

const wait = scheduler.wait.bind(scheduler);
/** Settles once a call waits for another's refresh. */
const nextWait = async (): Promise<void> => {
  const waited = Promise.withResolvers<null>();
  vi.spyOn(scheduler, "wait").mockImplementation(async (ms) => {
    waited.resolve(null);
    await wait(ms);
  });
  await waited.promise;
};

/** An answer that repeats what it was asked, as a careless vendor's could. */
const echo = async (form: URLSearchParams): Promise<Response> =>
  await Promise.resolve(
    json({ error: form.toString(), error_description: form.toString() }, 400)
  );

const minute = 60_000;
/** A refresh's lease (`refreshLeaseMs`). */
const leaseMs = 15_000;
/** How often a call waiting for another's looks again (`refreshPollMs`). */
const pollMs = 100;

describe("signing in to one's own ChatGPT account", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks the vendor for a code with PKCE, as a new installation each time, and says nothing of who asks", async () => {
    const who = person();
    const addresses = [new URL(await start(who)), new URL(await start(who))];
    const asked = addresses.map(({ searchParams }) => {
      const {
        state = "",
        nonce = "",
        code_challenge: challenge = "",
        ext_agent_host_id: host = "",
        ...params
      } = Object.fromEntries(searchParams);
      return { random: [state, nonce, challenge], host, params };
    });
    expect({
      endpoints: addresses.map(({ origin, pathname }) => origin + pathname),
      params: asked.map(({ params }) => params),
      random: asked
        .flatMap(({ random }) => random)
        .every((value) => /^[\w-]{43}$/u.test(value)),
      hosts: asked.every(({ host }) =>
        /^urn:uuid:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(host)
      ),
      distinct: new Set(asked.flatMap(({ random, host }) => [...random, host]))
        .size,
    }).toStrictEqual({
      endpoints: Array.from(
        { length: 2 },
        () => "https://auth.openai.com/api/accounts/authorize"
      ),
      params: Array.from({ length: 2 }, () => ({
        client_id: "dynamic_agent_client",
        agent_name_hint: "Grasp",
        response_type: "code",
        redirect_uri: "http://127.0.0.1:1455/auth/callback",
        resource: "https://api.openai.com/v1",
        scope:
          "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        code_challenge_method: "S256",
      })),
      random: true,
      hosts: true,
      distinct: 8,
    });
  });

  it("signs the person in, and only them, with their account", async () => {
    const who = person();
    const other = person();
    const address = vendor.authorize(await start(who), "account of who");
    await finish(who, address);
    const [exchange] = vendor.sent;
    const { code_verifier: verifier = "", ...form } = Object.fromEntries(
      exchange?.form ?? []
    );

    expect({
      who: await signedIn(who),
      other: await signedIn(other),
      others: await codeOf(tokenForPerson(env, other.userId)),
      othersSignOut: await signOut(other),
      stillIn: await signedIn(who),
      account: await accountOf(who),
      exchange: { url: exchange?.url, form, verifier: verifier.length },
      events: await recorded(),
      kept: await kept(who),
    }).toStrictEqual({
      who: true,
      other: false,
      others: "ai_sign_in.signed_out",
      othersSignOut: { signedOut: false },
      stillIn: true,
      account: "account of who",
      exchange: {
        url: vendor.tokenUrl,
        form: {
          grant_type: "authorization_code",
          client_id: paramOf(address, "client_id"),
          code: paramOf(address, "code"),
          redirect_uri: "http://127.0.0.1:1455/auth/callback",
          resource: "https://api.openai.com/v1",
        },
        verifier: 43,
      },
      events: [event(who, "signed_in")],
      kept: { signIns: 1, flows: 0 },
    });
  });

  it("replaces the account a person had with the one they sign in to next", async () => {
    const who = person();
    await signIn(who, "first");
    await signIn(who, "second");
    await expect(accountOf(who)).resolves.toBe("second");
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 1, flows: 0 });
  });

  it("refuses an address of another person's flow, for both of them, and asks the vendor nothing", async () => {
    const attacker = person();
    const victim = person();
    const address = vendor.authorize(await start(attacker));

    await expect(codeOf(finish(victim, address))).resolves.toBe(
      "ai_sign_in.flow_invalid"
    );
    await expect(codeOf(finish(attacker, address))).resolves.toBe(
      "ai_sign_in.flow_invalid"
    );
    expect({
      sent: vendor.sent,
      victim: await signedIn(victim),
      attacker: await signedIn(attacker),
      events: await recorded(),
    }).toStrictEqual({
      sent: [],
      victim: false,
      attacker: false,
      events: [
        event(victim, "refused", { reason: "flow_invalid" }),
        event(attacker, "refused", { reason: "flow_invalid" }),
      ],
    });
  });

  it("refuses a state no flow has, and a connection's flow, which stays the connection's", async () => {
    const who = person();
    const unknown = withParam(
      vendor.authorize(await start(who)),
      "state",
      crypto.randomUUID()
    );
    const connecting = someone();
    const { url } = await exports.default.startConnection({
      person: connecting,
      provider: "sample-oauth",
      scope: "personal",
      origin: "https://acme.grasp.test",
      returnTo: "/connectors",
    });
    const state = new URL(url).searchParams.get("state") ?? "";
    const address = `http://127.0.0.1:1455/auth/callback?code=c&state=${state}&client_id=c`;

    await expect(codeOf(finish(who, unknown))).resolves.toBe(
      "ai_sign_in.flow_invalid"
    );
    await expect(
      codeOf(finish({ userId: connecting.userId, staff: false }, address))
    ).resolves.toBe("ai_sign_in.flow_invalid");
    await expect(
      exports.default.flowReturn({ person: connecting, state })
    ).resolves.toBe("/connectors");
    expect(vendor.sent).toStrictEqual([]);
  });

  it("is no flow to a connection, which can't finish, read or abandon it, and still finishes as itself", async () => {
    const connecting = someone();
    const who = { userId: connecting.userId, staff: false };
    const address = vendor.authorize(await start(who));
    const state = paramOf(address, "state");
    await expect(
      outcome(
        exports.default.finishConnection({
          person: connecting,
          classes: [],
          sharedMailbox: false,
          state,
          code: paramOf(address, "code"),
        })
      )
    ).resolves.toBe("connection.flow_invalid");
    await expect(
      exports.default.flowReturn({ person: connecting, state })
    ).resolves.toBeUndefined();
    await exports.default.abandonFlow(state);
    expect(vendor.sent).toStrictEqual([]);

    await finish(who, address);
    const events = await recorded();
    expect(
      events.map(({ action, detail }) => ({ action, detail }))
    ).toStrictEqual([
      {
        action: "connection.connect",
        // As for a state no flow has.
        detail: {
          provider: null,
          scope: null,
          outcome: "refused",
          reason: "connection.flow_invalid",
        },
      },
      { action: "ai_sign_in.signed_in", detail: { provider: "chatgpt" } },
    ]);
  });

  it("finishes a flow once", async () => {
    const who = person();
    const address = vendor.authorize(await start(who));
    await finish(who, address);
    await expect(codeOf(finish(who, address))).resolves.toBe(
      "ai_sign_in.flow_invalid"
    );
    expect({
      exchanges: vendor.tokenRequests("authorization_code").length,
      signedIn: await signedIn(who),
      events: await recorded(),
    }).toStrictEqual({
      exchanges: 1,
      signedIn: true,
      events: [
        event(who, "signed_in"),
        event(who, "refused", { reason: "flow_invalid" }),
      ],
    });
  });

  it("finishes a flow once of two finishes at the same time", async () => {
    const who = person();
    const address = vendor.authorize(await start(who));
    const codes = await Promise.all([
      codeOf(finish(who, address)),
      codeOf(finish(who, address)),
    ]);
    expect({
      codes: codes.toSorted(),
      exchanges: vendor.tokenRequests("authorization_code").length,
      signedIn: await signedIn(who),
    }).toStrictEqual({
      codes: ["ai_sign_in.flow_invalid", "ok"],
      exchanges: 1,
      signedIn: true,
    });
  });

  it.each([
    { after: 10 * minute - 1000, code: "ok" },
    { after: 10 * minute, code: "ai_sign_in.flow_invalid" },
  ])("after $after ms, a flow finishes as $code", async ({ after, code }) => {
    const who = person();
    const address = vendor.authorize(await start(who));
    later(after);
    await expect(codeOf(finish(who, address))).resolves.toBe(code);
    expect(vendor.sent).toHaveLength(code === "ok" ? 1 : 0);
  });

  it.each([
    ["another host", (a: string) => a.replace("127.0.0.1", "evil.example")],
    [
      "a host that starts as the right one",
      (a: string) => a.replace("127.0.0.1:1455", "127.0.0.1:1455.evil.example"),
    ],
    [
      "the loopback by name",
      (a: string) => a.replace("127.0.0.1", "localhost"),
    ],
    ["another port", (a: string) => a.replace(":1455", ":1456")],
    ["another scheme", (a: string) => a.replace("http:", "https:")],
    ["another path", (a: string) => a.replace("/callback", "/callback/x")],
    [
      "credentials",
      (a: string) => a.replace("127.0.0.1", "someone:secret@127.0.0.1"),
    ],
    [
      "the right host as credentials of another",
      (a: string) => a.replace("127.0.0.1:1455", "127.0.0.1:1455@evil.example"),
    ],
    ["no scheme", (a: string) => a.replace("http://", "")],
    ["no state", (a: string) => a.replace(/&state=[^&]+/u, "")],
    ["two states", (a: string) => `${a}&state=other`],
    ["no code", (a: string) => a.replace(/code=[^&]+&/u, "")],
    ["two codes", (a: string) => `${a}&code=other`],
    ["no client ID", (a: string) => a.replace(/&client_id=[^&]+/u, "")],
    ["two client IDs", (a: string) => `${a}&client_id=other`],
    ["an empty client ID", (a: string) => withParam(a, "client_id", "")],
    [
      "white space in its client ID",
      (a: string) => withParam(a, "client_id", "a client"),
    ],
    [
      "a line break in its client ID",
      (a: string) => withParam(a, "client_id", "client\r\nX-Header: 1"),
    ],
    [
      "a control character in its client ID",
      (a: string) => withParam(a, "client_id", "client\u0000"),
    ],
    [
      "letters beyond ASCII in its client ID",
      (a: string) => withParam(a, "client_id", "cliënt"),
    ],
    [
      "a client ID past any length",
      (a: string) => withParam(a, "client_id", "c".repeat(513)),
    ],
    ["only the code", (a: string) => new URL(a).searchParams.get("code") ?? ""],
    ["only the query", (a: string) => new URL(a).search],
  ])(
    "refuses an address with %s, and leaves the flow for the right one",
    async (_, change) => {
      const who = person();
      const address = vendor.authorize(await start(who));
      await expect(codeOf(finish(who, change(address)))).resolves.toBe(
        "ai_sign_in.address_invalid"
      );
      expect({ sent: vendor.sent, events: await recorded() }).toStrictEqual({
        sent: [],
        events: [event(who, "refused", { reason: "address_invalid" })],
      });
      // With the white space a paste brings.
      await expect(codeOf(finish(who, ` ${address}\n`))).resolves.toBe("ok");
    }
  );

  it("sends a client ID someone made up to the token endpoint alone, as one field", async () => {
    const who = person();
    const madeUp =
      "https://evil.example/?x=1&resource=https://evil.example#&grant_type=other";
    const address = withParam(
      vendor.authorize(await start(who)),
      "client_id",
      madeUp
    );
    await expect(codeOf(finish(who, address))).resolves.toBe(
      "ai_sign_in.refused"
    );
    expect({
      sent: vendor.sent.map(({ url, form }) => ({
        url,
        clientIds: form.getAll("client_id"),
        resources: form.getAll("resource"),
        grants: form.getAll("grant_type"),
      })),
      kept: await kept(who),
      events: await recorded(),
    }).toStrictEqual({
      sent: [
        {
          url: vendor.tokenUrl,
          clientIds: [madeUp],
          resources: ["https://api.openai.com/v1"],
          grants: ["authorization_code"],
        },
      ],
      kept: { signIns: 0, flows: 0 },
      events: [event(who, "refused", { reason: "exchange_failed" })],
    });
  });

  it("ends a flow whose address says the vendor refused", async () => {
    const who = person();
    const address = vendor.authorize(await start(who));
    const state = paramOf(address, "state");
    await expect(
      codeOf(
        finish(
          who,
          `http://127.0.0.1:1455/auth/callback?error=access_denied&state=${state}`
        )
      )
    ).resolves.toBe("ai_sign_in.refused");
    await expect(codeOf(finish(who, address))).resolves.toBe(
      "ai_sign_in.flow_invalid"
    );
    expect({
      sent: vendor.sent,
      kept: await kept(who),
      events: await recorded(),
    }).toStrictEqual({
      sent: [],
      kept: { signIns: 0, flows: 0 },
      events: [
        event(who, "refused", { reason: "vendor_refused" }),
        event(who, "refused", { reason: "flow_invalid" }),
      ],
    });
  });

  it.each([
    ["is down", () => new Response("Down", { status: 503 })],
    ["refuses the code", () => json({ error: "invalid_grant" }, 400)],
    ["redirects", () => Response.redirect("https://evil.example/token", 307)],
  ])(
    "keeps nothing of a vendor that %s, sends it on nowhere, and leaves the earlier sign-in",
    async (_, answer) => {
      const who = person();
      await signIn(who, "earlier");
      const address = vendor.authorize(await start(who), "later");
      vendor.next(async () => await Promise.resolve(answer()));
      await expect(codeOf(finish(who, address))).resolves.toBe(
        "ai_sign_in.refused"
      );
      expect({
        account: await accountOf(who),
        sentTo: vendor.sent.map(({ url }) => url),
        events: await recorded(),
        kept: await kept(who),
      }).toStrictEqual({
        account: "earlier",
        sentTo: [vendor.tokenUrl, vendor.tokenUrl],
        events: [
          event(who, "signed_in"),
          event(who, "refused", { reason: "exchange_failed" }),
        ],
        kept: { signIns: 1, flows: 0 },
      });
    }
  );

  it.each([
    ["no refresh token", { refresh_token: undefined }],
    ["an empty refresh token", { refresh_token: "" }],
    ["a blank refresh token", { refresh_token: " " }],
    ["a blank access token", { access_token: " " }],
    ["no ID token", { id_token: undefined }],
    ["a blank ID token", { id_token: " " }],
    ["no scope", { scope: undefined }],
    [
      "a scope without direct use",
      { scope: "openid profile email offline_access resource.invoke" },
    ],
    [
      "a scope that only starts as direct use",
      { scope: "offline_access chatgpt.tokens.use.direct.read" },
    ],
    ["no lifetime", { expires_in: undefined }],
    ["a lifetime of nothing", { expires_in: 0 }],
    ["a lifetime already over", { expires_in: -1 }],
    ["a lifetime that is no number", { expires_in: "soon" }],
  ])(
    "refuses tokens granted with %s, and leaves the earlier sign-in",
    async (_, changed) => {
      const who = person();
      await signIn(who, "earlier");
      const address = vendor.authorize(await start(who), "later");
      vendor.granting(changed);
      await expect(codeOf(finish(who, address))).resolves.toBe(
        "ai_sign_in.refused"
      );
      expect({
        account: await accountOf(who),
        events: await recorded(),
        kept: await kept(who),
      }).toStrictEqual({
        account: "earlier",
        events: [
          event(who, "signed_in"),
          event(who, "refused", { reason: "answer_incomplete" }),
        ],
        kept: { signIns: 1, flows: 0 },
      });
    }
  );

  it("refuses Grasp's staff, whom nobody would ever sign out, and records it", async () => {
    const staff = { ...person(), staff: true };
    const address =
      "http://127.0.0.1:1455/auth/callback?code=c&state=s&client_id=c";
    const codes = [
      await codeOf(start(staff)),
      await codeOf(finish(staff, address)),
      await codeOf(signOut(staff)),
    ];
    const refused = {
      ...event(staff, "refused", { reason: "role.forbidden" }),
      actor: { type: "staff", userId: staff.userId },
    };
    expect({ codes, events: await recorded() }).toStrictEqual({
      codes: ["role.forbidden", "role.forbidden", "role.forbidden"],
      events: [refused, refused, refused],
    });
  });

  it("takes no request that names more than the person it is from", async () => {
    const who = person();
    const named = { person: who, userId: person().userId };
    await expect(
      Promise.all([
        codeOf(exports.default.startAiSignIn(named)),
        codeOf(exports.default.finishAiSignIn({ ...named, address: "a" })),
        codeOf(exports.default.signOutOfAi(named)),
        codeOf(exports.default.aiSignIn(named)),
        codeOf(exports.default.aiSignIn({ person: { staff: false } })),
      ])
    ).resolves.toStrictEqual(
      Array.from({ length: 5 }, () => "ai_sign_in.invalid")
    );
  });

  it("starts nothing without a vault to seal in", async () => {
    const who = person();
    await expect(
      codeOf(
        startAiSignIn({ ...env, TOKEN_ENCRYPTION_KEY: "" }, { person: who })
      )
    ).resolves.toBe("ai_sign_in.unavailable");
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 0, flows: 0 });
  });
});

describe("keeping the access token fresh", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes only a token that ran out, with the rotated token", async () => {
    const who = person();
    await signIn(who, "mine");
    const first = await tokenForPerson(env, who.userId);
    await expect(tokenForPerson(env, who.userId)).resolves.toBe(first);
    expect(vendor.tokenRequests("refresh_token")).toHaveLength(0);

    expired();
    const second = await tokenForPerson(env, who.userId);
    expired();
    const third = await tokenForPerson(env, who.userId);
    expect({
      distinct: new Set([first, second, third]).size,
      accounts: [second, third].map((token) => vendor.accountOf(token)),
      refreshes: vendor.tokenRequests("refresh_token").length,
    }).toStrictEqual({ distinct: 3, accounts: ["mine", "mine"], refreshes: 2 });
  });

  it("refreshes as the client its own sign-in came back with, whatever address was pasted since", async () => {
    const who = person();
    const address = vendor.authorize(await start(who), "mine");
    await finish(who, address);
    const another = vendor.authorize(await start(who), "another");
    await codeOf(finish(who, withParam(another, "client_id", "made-up")));
    expired();
    await expect(accountOf(who)).resolves.toBe("mine");
    const forms = vendor
      .tokenRequests("refresh_token")
      .map((form) => Object.fromEntries(form));
    expect(forms).toStrictEqual([
      {
        grant_type: "refresh_token",
        client_id: paramOf(address, "client_id"),
        refresh_token: forms[0]?.refresh_token,
        resource: "https://api.openai.com/v1",
      },
    ]);
  });

  it("refreshes once for two calls, the second while the first's refresh is at the vendor", async () => {
    const who = person();
    await signIn(who);
    expired();
    const refresh = vendor.hold();
    const waiting = nextWait();
    const first = tokenForPerson(env, who.userId);
    await refresh.arrived;
    const second = tokenForPerson(env, who.userId);
    await Promise.race([waiting, second]);
    refresh.answer();
    const [one, other] = await Promise.all([first, second]);
    expect({
      same: one === other,
      refreshes: vendor.tokenRequests("refresh_token").length,
      signedIn: await signedIn(who),
    }).toStrictEqual({ same: true, refreshes: 1, signedIn: true });
  });

  it.each([
    ["is down", () => new Response("Down", { status: 503 })],
    ["says the grant is gone", () => json({ error: "invalid_grant" }, 400)],
    [
      "renews it as no use",
      () => json({ access_token: "a", expires_in: accessLifetimeSeconds }),
    ],
  ])(
    "leaves the lease to the refresh that took it since its own lapsed, when the vendor %s",
    async (_, answer) => {
      const who = person();
      await signIn(who);
      expired();
      const slow = vendor.hold();
      const first = codeOf(tokenForPerson(env, who.userId));
      await slow.arrived;
      // Past the first call's own patience too, so it ends with its refresh.
      later(leaseMs + pollMs);
      const current = vendor.hold();
      const second = tokenForPerson(env, who.userId);
      await current.arrived;
      slow.answer(answer());
      await expect(first).resolves.toBe("ai_sign_in.refresh_failed");
      // Had the first let the lease go, or ended the sign-in, the third
      // would send the same refresh token at once, or find nobody signed in.
      const waiting = nextWait();
      const third = tokenForPerson(env, who.userId);
      await Promise.race([waiting, third]);
      const refreshes = vendor.tokenRequests("refresh_token").length;
      current.answer();
      const token = await second;
      expect({
        refreshes,
        third: (await third) === token,
        allRefreshes: vendor.tokenRequests("refresh_token").length,
        events: await recorded(),
      }).toStrictEqual({
        refreshes: 2,
        third: true,
        allRefreshes: 2,
        events: [event(who, "signed_in")],
      });
    }
  );

  it.each([
    ["says the grant is gone", () => json({ error: "invalid_grant" }, 400)],
    [
      "renews it as no use",
      () => json({ access_token: "a", expires_in: accessLifetimeSeconds }),
    ],
  ])(
    "keeps what another refresh stored when its own lease had lapsed, when the vendor %s",
    async (_, answer) => {
      const who = person();
      await signIn(who);
      expired();
      let theirs: string | undefined;
      // The vendor takes longer than the lease: another call refreshes
      // meanwhile, and spends the token this one sent.
      vendor.next(async () => {
        later(leaseMs);
        theirs = await tokenForPerson(env, who.userId);
        return answer();
      });
      const mine = await tokenForPerson(env, who.userId);
      expect({
        mine,
        signedIn: await signedIn(who),
        events: await recorded(),
      }).toStrictEqual({
        mine: theirs,
        signedIn: true,
        events: [event(who, "signed_in")],
      });
    }
  );

  it("stores nothing of a refresh that ends after its person's erasure began", async () => {
    const who = person();
    await signIn(who);
    const stored = async () =>
      await env.DB.prepare(
        "SELECT sealed, access_expires_at, generation FROM ai_sign_ins WHERE user_id = ?"
      )
        .bind(who.userId)
        .first();
    const before = await stored();
    expired();
    vendor.meanwhile(async () => {
      await exports.default.beginErasure({ ownerUserId: who.userId });
    });
    await expect(codeOf(tokenForPerson(env, who.userId))).resolves.toBe(
      "ai_sign_in.signed_out"
    );
    expect(before).not.toBeNull();
    await expect(stored()).resolves.toStrictEqual(before);
    await exports.default.erasePersonal({ ownerUserId: who.userId });
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 0, flows: 0 });
  });

  it("stores nothing of a refresh that ends after its person signed out", async () => {
    const who = person();
    await signIn(who);
    expired();
    vendor.meanwhile(async () => {
      await signOut(who);
    });
    await expect(codeOf(tokenForPerson(env, who.userId))).resolves.toBe(
      "ai_sign_in.signed_out"
    );
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 0, flows: 0 });
  });

  it("never gives a refresh of the account before to the one signed in to since", async () => {
    const who = person();
    await signIn(who, "before");
    expired();
    vendor.meanwhile(async () => {
      await signOut(who);
      await signIn(who, "since");
    });
    await expect(accountOf(who)).resolves.toBe("since");
  });

  it.each([
    ["is down", () => new Response("Down", { status: 503 })],
    [
      "is down and says the grant is gone",
      () => json({ error: "invalid_grant" }, 500),
    ],
    ["asks to slow down", () => json({ error: "invalid_grant" }, 429)],
    ["refuses with a page", () => new Response("<html>", { status: 403 })],
    ["answers with a page", () => new Response("<html>")],
    ["redirects", () => Response.redirect("https://evil.example/token", 307)],
  ])(
    "keeps the sign-in while the vendor %s, and refreshes once it answers",
    async (_, answer) => {
      const who = person();
      await signIn(who);
      expired();
      vendor.next(async () => await Promise.resolve(answer()));
      await expect(codeOf(tokenForPerson(env, who.userId))).resolves.toBe(
        "ai_sign_in.refresh_failed"
      );
      const inStill = await signedIn(who);
      await tokenForPerson(env, who.userId);
      expect({
        inStill,
        sentTo: [...new Set(vendor.sent.map(({ url }) => url))],
        events: await recorded(),
      }).toStrictEqual({
        inStill: true,
        sentTo: [vendor.tokenUrl],
        events: [event(who, "signed_in")],
      });
    }
  );

  it.each([
    ["no refresh token", { refresh_token: undefined }],
    ["a blank refresh token", { refresh_token: " " }],
    ["a blank access token", { access_token: " " }],
    ["no scope", { scope: undefined }],
    ["a scope without direct use", { scope: "openid offline_access" }],
    ["no lifetime", { expires_in: undefined }],
    ["a lifetime of nothing", { expires_in: 0 }],
  ])(
    "ends the sign-in once its grant is renewed with %s, and asks no more",
    async (_, changed) => {
      const who = person();
      await signIn(who);
      expired();
      vendor.granting(changed);
      const codes = [
        await codeOf(tokenForPerson(env, who.userId)),
        await codeOf(tokenForPerson(env, who.userId)),
      ];
      expect({
        codes,
        refreshes: vendor.tokenRequests("refresh_token").length,
        kept: await kept(who),
        events: await recorded(),
      }).toStrictEqual({
        codes: ["ai_sign_in.signed_out", "ai_sign_in.signed_out"],
        refreshes: 1,
        kept: { signIns: 0, flows: 0 },
        events: [
          event(who, "signed_in"),
          {
            ...event(who, "ended", { reason: "answer_incomplete" }),
            actor: { type: "system" },
          },
        ],
      });
    }
  );

  it("ends the sign-in once the vendor says the grant is gone, recorded once", async () => {
    const who = person();
    await signIn(who);
    expired();
    vendor.revokeAll();
    const codes = [
      await codeOf(tokenForPerson(env, who.userId)),
      await codeOf(tokenForPerson(env, who.userId)),
    ];
    expect({
      codes,
      kept: await kept(who),
      events: await recorded(),
    }).toStrictEqual({
      codes: ["ai_sign_in.signed_out", "ai_sign_in.signed_out"],
      kept: { signIns: 0, flows: 0 },
      events: [
        event(who, "signed_in"),
        {
          ...event(who, "ended", { reason: "invalid_grant" }),
          actor: { type: "system" },
        },
      ],
    });
  });
});

describe("ending a person's sign-in", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("signs out for good, recorded once, with the flows they had open", async () => {
    const who = person();
    await signIn(who);
    const open = vendor.authorize(await start(who));
    const answers = [await signOut(who), await signOut(who)];
    expect({
      answers,
      kept: await kept(who),
      finished: await codeOf(finish(who, open)),
      events: await recorded(),
    }).toStrictEqual({
      answers: [{ signedOut: true }, { signedOut: false }],
      kept: { signIns: 0, flows: 0 },
      finished: "ai_sign_in.flow_invalid",
      events: [
        event(who, "signed_in"),
        event(who, "signed_out"),
        event(who, "refused", { reason: "flow_invalid" }),
      ],
    });
  });

  it.each([
    [
      "signed out",
      async (who: Person) => {
        await signOut(who);
      },
    ],
    [
      "was removed",
      async ({ userId }: Person) => {
        await exports.default.disconnectPersonal({
          person: null,
          ownerUserIds: [userId],
        });
      },
    ],
    [
      "was being erased",
      async ({ userId }: Person) => {
        await exports.default.beginErasure({ ownerUserId: userId });
      },
    ],
  ])(
    "keeps nothing of a sign-in that finishes after its person %s",
    async (_, end) => {
      const who = person();
      const address = vendor.authorize(await start(who));
      vendor.meanwhile(async () => {
        await end(who);
      });
      await expect(codeOf(finish(who, address))).resolves.toBe(
        "ai_sign_in.flow_invalid"
      );
      expect({
        kept: await kept(who),
        events: await recorded(),
      }).toStrictEqual({
        kept: { signIns: 0, flows: 0 },
        events: [event(who, "refused", { reason: "flow_invalid" })],
      });
    }
  );

  it("ends with the person's removal, for the admin who removed them, and nobody else's", async () => {
    const admin = someone("admin");
    const [removed, neverIn, stays] = [person(), person(), person()];
    await signIn(removed);
    await signIn(stays);
    await start(removed);
    await exports.default.disconnectPersonal({
      person: admin,
      ownerUserIds: [removed.userId, neverIn.userId],
    });
    expect({
      removed: await kept(removed),
      stays: await signedIn(stays),
      events: await recorded(),
    }).toStrictEqual({
      removed: { signIns: 0, flows: 0 },
      stays: true,
      events: [
        event(removed, "signed_in"),
        event(stays, "signed_in"),
        {
          ...event(removed, "signed_out", { reason: "person.removed" }),
          actor: { type: "person", userId: admin.userId },
        },
      ],
    });
  });

  it("ends with the person's erasure, and no sign-in of theirs starts after it", async () => {
    const who = person();
    await signIn(who);
    await exports.default.beginErasure({ ownerUserId: who.userId });
    await expect(codeOf(tokenForPerson(env, who.userId))).resolves.toBe(
      "ai_sign_in.signed_out"
    );
    await exports.default.erasePersonal({ ownerUserId: who.userId });
    await expect(codeOf(start(who))).resolves.toBe("ai_sign_in.flow_invalid");
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 0, flows: 0 });
  });
});

describe("what is kept and written of a sign-in", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves no secret in the database, a log line, an audit event or an answer", async () => {
    const lines: unknown[] = [];
    for (const level of ["info", "warn", "error", "log"] as const) {
      vi.spyOn(console, level).mockImplementation((...line: unknown[]) => {
        lines.push(line);
      });
    }
    const who = person();
    const answers: unknown[] = [];
    const tried = async (work: Promise<unknown>): Promise<void> => {
      try {
        answers.push(await work);
      } catch (error) {
        answers.push(
          error instanceof Error
            ? [error.message, Object.entries(error)]
            : error
        );
      }
    };
    const address = vendor.authorize(await start(who));
    await tried(finish(who, address.replace("127.0.0.1", "evil.example")));
    await tried(finish(who, `${address}&client_id=other`));
    await tried(finish(who, address));
    await tried(finish(who, address));
    await tried(exports.default.aiSignIn({ person: who }));
    expired();
    vendor.next(echo);
    await tried(tokenForPerson(env, who.userId));
    const refused = vendor.authorize(await start(who));
    vendor.next(echo);
    await tried(finish(who, refused));
    await start(who);
    const rows = await env.DB.batch([
      env.DB.prepare("SELECT * FROM ai_sign_ins"),
      env.DB.prepare("SELECT * FROM oauth_flows"),
      env.DB.prepare("SELECT * FROM audit_outbox"),
    ]);
    vendor.granting({ scope: "openid" });
    await tried(tokenForPerson(env, who.userId));
    await tried(signOut(who));

    const written = JSON.stringify([
      lines,
      answers,
      rows.map(({ results }) => results),
      await recorded(),
    ]);
    expect(vendor.secrets.length).toBeGreaterThan(5);
    expect(lines.length).toBeGreaterThan(0);
    expect(
      vendor.secrets.filter((secret) => written.includes(secret))
    ).toStrictEqual([]);
  });

  it("doesn't open for another person when their row is moved", async () => {
    const who = person();
    const other = person();
    await signIn(who);
    await signIn(other);
    await env.DB.prepare(
      "UPDATE ai_sign_ins SET sealed = (SELECT sealed FROM ai_sign_ins WHERE user_id = ?) WHERE user_id = ?"
    )
      .bind(who.userId, other.userId)
      .run();
    await expect(tokenForPerson(env, other.userId)).rejects.toThrow(VaultError);
  });

  it("outlives a rotated key, the sign-in under way too, and ends what doesn't open", async () => {
    // One run seals a batch: none of it may be other tests' sign-ins.
    await env.DB.prepare("DELETE FROM ai_sign_ins").run();
    const who = person();
    const broken = person();
    await signIn(who, "mine");
    await signIn(broken);
    const open = vendor.authorize(await start(who), "next");
    await env.DB.prepare(
      "UPDATE ai_sign_ins SET sealed = substr(sealed, 1, length(sealed) - 4) || 'AAAA' WHERE user_id = ?"
    )
      .bind(broken.userId)
      .run();
    const rotating = {
      ...env,
      TOKEN_ENCRYPTION_KEY: btoa("a-new-token-key-of-exactly-32-b!"),
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
    };
    await resealAiSignIns(rotating);
    await resealFlows(rotating);
    const rotated = { ...rotating, TOKEN_ENCRYPTION_KEY_PREVIOUS: "" };

    const before = await accountOf(who, rotated);
    await finishAiSignIn(rotated, { person: who, address: open });
    const after = await accountOf(who, rotated);
    const events = await recorded();
    expect({
      accounts: [before, after],
      broken: await signedIn(broken),
      ended: events.filter(({ target }) => target?.id === broken.userId),
    }).toStrictEqual({
      accounts: ["mine", "next"],
      broken: false,
      ended: [
        event(broken, "signed_in"),
        {
          ...event(broken, "ended", { reason: "unreadable" }),
          actor: { type: "system" },
        },
      ],
    });
  });

  it("sweeps a flow nobody finished", async () => {
    const who = person();
    await start(who);
    later(10 * minute);
    await runMaintenance();
    await expect(kept(who)).resolves.toStrictEqual({ signIns: 0, flows: 0 });
  });
});
