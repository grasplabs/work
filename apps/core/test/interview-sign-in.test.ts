import type { Roster } from "@grasp-os/shared/onboarding";
import { defaultFlow, flowScreens } from "@grasp-os/shared/onboarding-flow";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { adoptDirectoryMember, organizationId } from "../src/auth/auth.ts";
import { memberFromDirectory } from "../src/auth/directory-members.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  interviewRpcAccounting,
  signedOutRpcAccounting,
} from "../src/rpc-target.ts";
import { adminCommands } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { interviewOf, signedInAs } from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import { membershipRead, membershipWritten, steppedDb } from "./racing-db.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  callAuth,
  entraPerson,
  outcome,
  signIn,
  unique,
  whoami,
} from "./sign-in.ts";

// Signing in to open one's own interview while the gate is closed
// (GRA-1790; onboarding/gate.ts, auth/auth.ts, auth/identity.ts). From the
// threat model, the ways it can fail, tried here:
//
// - Someone in the company coming in early on the strength of anyone's
//   invitation: only an address an interview went to comes in, and anyone
//   else is still refused before a user is made.
// - The interview's session reaching anything but the interview: its
//   connection hands out the interview (`CoreApi.interview`) and nothing
//   else, every route that asks who it is finds nobody, Better Auth's own
//   organization routes refuse it, and it makes no membership. Also for
//   someone who already is a member, whose membership must not count.
// - The session outliving the gate: opening it ends every interview's
//   session; signing in again then makes them a member as anyone. Closing
//   it again ends none.
// - The interviews stopping where the company waits for Grasp's go: its
//   admins held out, an interview's session stays, and a new one is made.
// - The company's audit log learning who opened their interview, and when.

const idp = mockIdp();

const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * An onboarding running since yesterday, its gate closed, with one person
 * whose interview went out to their own address: who, and the address.
 */
const invited = async () => {
  const store = onboardingStore(env);
  const person = `oli-${unique()}`;
  const address = `person-${unique()}@acme.test`;
  const roster: Roster = {
    teams: [{ id: "ops", name: "Ops", lead: null, does: "", off: false }],
    people: [
      {
        id: person,
        name: "Oli Olsen",
        team: "ops",
        email: address,
        title: "",
        away: false,
      },
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan({ start: isoDay(Date.now() - dayMs), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  await adminCommands().close();
  return { person, address };
};

/**
 * The interview of whoever `cookie` signs in, opened over core's
 * connection as the page opens it: "ok", or the code it was refused with.
 */
const opening = async (cookie: string): Promise<string> =>
  await outcome(interviewOf({ cookie }).open());

/**
 * Whether the interview of `device` answered a call `length` long, rather
 * than its connection being ended.
 */
const answered = async (device: Device, length: number): Promise<boolean> => {
  const code = await outcome(
    interviewOf(device).giveFeedback("x".repeat(length))
  );
  return code.startsWith("interview.");
};

/** How many memberships the user signed in as `address` has. */
const membershipsOf = async (address: string): Promise<number> => {
  const row = await env.DB.prepare(
    `SELECT count(*) AS count FROM members m JOIN users u ON u.id = m.user_id
     WHERE lower(u.email) = lower(?)`
  )
    .bind(address)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/**
 * `namespace`, whose objects fail their first call of `method` and answer
 * every other as they would.
 */
const failingOnce = <T extends object>(namespace: T, method: string): T => {
  const failed = { once: false };
  const stubOf = (stub: object): object =>
    new Proxy(stub, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        return async (...given: unknown[]): Promise<unknown> => {
          if (name === method && !failed.once) {
            failed.once = true;
            throw new Error("The onboarding is out of reach.");
          }
          return await Reflect.apply(member, target, given);
        };
      },
    });
  const namespaceOf = <U extends object>(of: U): U =>
    new Proxy(of, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        return (...given: unknown[]): unknown => {
          const made: unknown = Reflect.apply(member, target, given);
          if (typeof made !== "object" || made === null) {
            return made;
          }
          if (name === "jurisdiction") {
            return namespaceOf(made);
          }
          return name === "get" || name === "getByName" ? stubOf(made) : made;
        };
      },
    });
  return namespaceOf(namespace);
};

/**
 * The user Better Auth made for the Entra sign-in of `oid`, beside the
 * member the directory made for it: whoever an interview-only session is.
 */
const signedInUserOf = async (oid: string): Promise<string> =>
  (await env.DB.prepare(
    "SELECT user_id FROM accounts WHERE oid = ? AND provider_id != 'entra-directory'"
  )
    .bind(oid)
    .first<string>("user_id")) ?? "";

/** `db`, whose first batch fails, every other call answered as it would. */
const batchFailingOnce = (db: D1Database): D1Database => {
  const failed = { once: false };
  return new Proxy(db, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") {
        return member;
      }
      return (...given: unknown[]): unknown => {
        if (name === "batch" && !failed.once) {
          failed.once = true;
          return Promise.reject(new Error("The database is out of reach."));
        }
        return Reflect.apply(member, target, given);
      };
    },
  });
};

describe("signing in for an interview while the gate is closed", () => {
  // Every test leaves the deployment open, as it found it.
  afterEach(async () => {
    await adminCommands().open();
  });

  it("lets in the address an interview went to, for that interview alone: no membership, nobody to every other route, and kept through staff closing the gate again", async () => {
    const { address } = await invited();
    const cookie = await signedInAs(address);
    const interview = await opening(cookie);
    await adminCommands().close();
    const closedAgain = await opening(cookie);
    const teams = await callAuth("/organization/create-team", cookie, {
      name: "Interviews",
      organizationId,
    });
    expect({
      interview,
      closedAgain,
      rpc: await outcome(whoami(cookie)),
      organization: teams.status,
      memberships: await membershipsOf(address),
    }).toStrictEqual({
      interview: "ok",
      closedAgain: "ok",
      rpc: "auth.unauthenticated",
      organization: 403,
      memberships: 0,
    });
  });

  it("takes as long a message on an interview's connection as an interview sends, which one that isn't signed in may not send, and no longer", async () => {
    const { address } = await invited();
    const cookie = await signedInAs(address);
    const long = 2 * signedOutRpcAccounting.maxMessageBytes;
    expect({
      interview: await answered({ cookie }, long),
      signedOut: await answered({ cookie: "" }, long),
      tooLong: await answered(
        { cookie },
        interviewRpcAccounting.maxMessageBytes + 1
      ),
    }).toStrictEqual({ interview: true, signedOut: false, tooLong: false });
  });

  it("keeps the interviews going where the company's Grasp opens only on Grasp's go and its admins finished: their sessions end, an interview's stays", async () => {
    const { address } = await invited();
    const commands = adminCommands();
    const onGo = { ...defaultFlow, opens: "go" as const };
    await commands.setFlow(onGo);
    const before = await signedInAs(address);
    await onboardingStore(env).finishSteps(flowScreens(onGo), {
      type: "system",
    });
    // Staff setting the flow again on the finished onboarding holds its admins out.
    await commands.setFlow(onGo);
    const kept = await opening(before);
    const fresh = await opening(await signedInAs(address));
    await commands.setFlow(null);
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.sql.exec("UPDATE onboarding SET place = NULL");
    });
    expect({ kept, fresh }).toStrictEqual({ kept: "ok", fresh: "ok" });
  });

  it("ends an interview's session twelve hours after it starts", async () => {
    const { address } = await invited();
    // Held, the sign-in's start is one instant (sessions.test.ts).
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      await signedInAs(address);
    } finally {
      vi.useRealTimers();
    }
    const session = await env.DB.prepare(
      "SELECT sessions.created_at AS createdAt, sessions.expires_at AS expiresAt, sessions.interview AS interview FROM sessions JOIN users ON users.id = sessions.user_id WHERE users.email = ?"
    )
      .bind(address)
      .first<{ createdAt: number; expiresAt: number; interview: number }>();

    expect(session).toStrictEqual({
      createdAt: start,
      expiresAt: start + 12 * 60 * 60 * 1000,
      interview: 1,
    });
  });

  it("still refuses anyone no interview went to, before a user is made for them", async () => {
    await invited();
    const stranger = entraPerson(acmeTenant);
    const refused = await signIn(idp, "microsoft", stranger);
    const users = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(stranger.email)
      .all();
    expect({
      session: refused.session,
      error: new URL(refused.location ?? "", "https://x.test").searchParams.get(
        "error"
      ),
      users: users.results.length,
    }).toStrictEqual({
      session: undefined,
      error: "not_open_yet",
      users: 0,
    });
  });

  it("gives a member of the company no more than their interview while the gate is closed", async () => {
    const { address } = await invited();
    // A member from before the gate closed: closing it ended their session.
    await adminCommands().open();
    const before = await signedInAs(address);
    const wasMember = await membershipsOf(address);
    await adminCommands().close();
    const cookie = await signedInAs(address);
    const interview = await opening(cookie);
    // Made an admin while holding the interview's session: the role, which
    // would let them make a team, still reaches nothing from it.
    await env.DB.prepare(
      "UPDATE members SET role = 'admin' WHERE user_id = (SELECT id FROM users WHERE email = ?)"
    )
      .bind(address)
      .run();
    const teams = await callAuth("/organization/create-team", cookie, {
      name: "Interviews",
      organizationId,
    });
    expect({
      wasMember,
      before: await outcome(whoami(before)),
      interview,
      rpc: await outcome(whoami(cookie)),
      organization: teams.status,
    }).toStrictEqual({
      wasMember: 1,
      before: "auth.unauthenticated",
      interview: "ok",
      rpc: "auth.unauthenticated",
      organization: 403,
    });
  });

  it("ends as the gate opens; signed in again, they are a member, and their interview still opens for them", async () => {
    const { address } = await invited();
    const cookie = await signedInAs(address);
    await opening(cookie);
    await adminCommands().open();
    const ended = await opening(cookie);
    const again = await signedInAs(address);
    const interview = await opening(again);
    const { userId } = await whoami(again);
    expect({
      ended,
      interview,
      member: userId !== "",
      memberships: await membershipsOf(address),
    }).toStrictEqual({
      ended: "interview.sign_in",
      interview: "ok",
      member: true,
      memberships: 1,
    });
  });

  it("makes nobody a member whose removal lands between the sign-in's check and its join", async () => {
    const { address } = await invited();
    await signedInAs(address);
    await adminCommands().open();
    const userId = await env.DB.prepare(
      "SELECT id FROM users WHERE lower(email) = lower(?)"
    )
      .bind(address)
      .first<string>("id");
    // Core's database, with an admin's removal of them landing just
    // before their membership is written.
    const removal = env.DB.prepare(
      "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ?2 WHERE id = ?1"
    ).bind(userId, Date.now());
    const racing = steppedDb([
      [
        membershipWritten,
        async (run) => {
          await removal.run();
          return await run();
        },
      ],
    ]);

    const signingIn = await outcome(
      signedInAs(address, { ...env, DB: racing })
    );
    // Sent back as anyone removed is.
    const refusedWith = new URL(
      signingIn.split("Sign-in refused: ")[1] ?? "",
      "https://x.test"
    ).searchParams.get("error");
    expect({
      refusedWith,
      memberships: await membershipsOf(address),
    }).toStrictEqual({
      refusedWith: "unable to create session",
      memberships: 0,
    });
  });

  it("makes them one member when they sign in from two tabs at once as the gate opens", async () => {
    const { address } = await invited();
    await signedInAs(address);
    await adminCommands().open();
    // Both tabs past the read that finds them no member before either
    // join is written: the first join waits at the database until the
    // second tab has read.
    const read = { count: 0, twice: Promise.withResolvers<boolean>() };
    const joined = { count: 0 };
    const crossing = steppedDb([
      [
        membershipRead,
        async (run) => {
          const result = await run();
          read.count += 1;
          if (read.count === 2) {
            read.twice.resolve(true);
          }
          return result;
        },
      ],
      [
        membershipWritten,
        async (run) => {
          joined.count += 1;
          if (joined.count === 1) {
            await read.twice.promise;
          }
          return await run();
        },
      ],
    ]);
    const coreEnv = { ...env, DB: crossing };
    const tabs = await Promise.all([
      signedInAs(address, coreEnv),
      signedInAs(address, coreEnv),
    ]);
    const who = await Promise.all(tabs.map(async (tab) => await whoami(tab)));
    expect({
      memberships: await membershipsOf(address),
      people: new Set(who.map(({ userId }) => userId)).size,
      roles: who.map(({ role }) => role),
    }).toStrictEqual({ memberships: 1, people: 1, roles: ["user", "user"] });
  });

  it("adopts no member the directory made when they sign in for their interview, and records nothing of it; once the gate opens they are that member, and their interview is theirs", async () => {
    const { address } = await invited();
    const oid = `entra-oid-${address}`;
    const member = await memberFromDirectory(env, oid, {
      id: oid,
      name: "Oli Olsen",
      email: address,
      department: "",
      title: "",
      manager: null,
    });
    let opened = "";
    const events = await auditedDuring(async () => {
      opened = await opening(await signedInAs(address));
    });
    await adminCommands().open();
    const again = await signedInAs(address);
    const { userId } = await whoami(again);
    expect({
      opened,
      events: events.map(({ action }) => action),
      member: userId === member,
      reopened: await opening(again),
    }).toStrictEqual({
      opened: "ok",
      events: [],
      member: true,
      reopened: "ok",
    });
  });

  it("keeps their interview theirs when moving it to the member the directory made fails at their first sign-in once the gate opens: signed in again, they are that member, and it opens", async () => {
    const { address } = await invited();
    const oid = `entra-oid-${address}`;
    const member = await memberFromDirectory(env, oid, {
      id: oid,
      name: "Oli Olsen",
      email: address,
      department: "",
      title: "",
      manager: null,
    });
    await opening(await signedInAs(address));
    await adminCommands().open();
    // The onboarding's object fails the move, once, as they sign in.
    const failing = {
      ...env,
      ONBOARDING: failingOnce(env.ONBOARDING, "accountMoved"),
    };
    const first = await signedInAs(address, failing).catch(() => null);
    const again = await signedInAs(address);
    const { userId } = await whoami(again);
    expect({
      first,
      member: userId === member,
      reopened: await opening(again),
    }).toStrictEqual({ first: null, member: true, reopened: "ok" });
  });

  it("moves their interview back to the user their sign-in made when adopting the member the directory made fails after it moved, and adopts at their next sign-in", async () => {
    const { person, address } = await invited();
    const oid = `entra-oid-${address}`;
    const member = await memberFromDirectory(env, oid, {
      id: oid,
      name: "Oli Olsen",
      email: address,
      department: "",
      title: "",
      manager: null,
    });
    await opening(await signedInAs(address));
    const fresh = await signedInUserOf(oid);
    await adminCommands().open();
    const store = onboardingStore(env);
    // The database fails the adoption's batch, after the interview moved.
    const failing = { ...env, DB: batchFailingOnce(env.DB) };
    const adopting = await adoptDirectoryMember(
      failing,
      fresh,
      async (from, to) => {
        await store.accountMoved(from, to);
      }
    ).catch(() => null);
    const held = await store.personOfAccount(fresh);
    const again = await signedInAs(address);
    const { userId } = await whoami(again);
    expect({
      adopting,
      held: held === person,
      member: userId === member,
      reopened: await opening(again),
    }).toStrictEqual({
      adopting: null,
      held: true,
      member: true,
      reopened: "ok",
    });
  });

  it("moves their interview back to the user their sign-in made when the member the directory made isn't adopted after all", async () => {
    const { person, address } = await invited();
    const oid = `entra-oid-${address}`;
    const member = await memberFromDirectory(env, oid, {
      id: oid,
      name: "Oli Olsen",
      email: address,
      department: "",
      title: "",
      manager: null,
    });
    await opening(await signedInAs(address));
    const fresh = await signedInUserOf(oid);
    await adminCommands().open();
    // Another sign-in of theirs made them a member meanwhile, so the batch
    // adopts nothing.
    const organization = await env.DB.prepare(
      "SELECT organization_id FROM members WHERE user_id = ?"
    )
      .bind(member)
      .first<string>("organization_id");
    await env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'user', ?)"
    )
      .bind(crypto.randomUUID(), organization, fresh, Date.now())
      .run();
    const store = onboardingStore(env);
    const adopted = await adoptDirectoryMember(env, fresh, async (from, to) => {
      await store.accountMoved(from, to);
    });
    expect({
      adopted: adopted === fresh,
      held: (await store.personOfAccount(fresh)) === person,
      member: await store.personOfAccount(member ?? ""),
    }).toStrictEqual({ adopted: true, held: true, member: null });
  });

  it("records nothing of who signed in for an interview, or opened one, in the company's audit log", async () => {
    const { person, address } = await invited();
    let account = "";
    const events = await auditedDuring(async () => {
      await opening(await signedInAs(address));
      const users = await env.DB.prepare(
        "SELECT id FROM users WHERE lower(email) = lower(?)"
      )
        .bind(address)
        .first<{ id: string }>();
      account = users?.id ?? "";
    });
    const text = JSON.stringify(events);
    expect({
      account: account !== "",
      named: [account, person, address].filter((each) => text.includes(each)),
    }).toStrictEqual({ account: true, named: [] });
  });
});
