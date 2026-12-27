import { sha256Hex } from "@grasp-os/shared/encoding";
import { redact } from "@grasp-os/shared/redact";
import { guestRole } from "@grasp-os/shared/roles";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { exportSettled } from "../../../packages/brain/test/export-reads.ts";
import { tick } from "../../../packages/brain/test/quiet-host.ts";
import { admitCall } from "../src/apps/functions/call-admission.ts";
import {
  callAppFunction,
  callPageFunction,
} from "../src/apps/functions/functions.ts";
import { addMember, removeMember } from "../src/apps/members.ts";
import {
  guestRefusalOf,
  heldBy as heldByApp,
  holdingsOf,
} from "../src/apps/provenance.ts";
import { eraseRemovedAppData, removeApp } from "../src/apps/removal.ts";
import { setArchived } from "../src/apps/status.ts";
import { sweepReleases } from "../src/apps/versions/release-retention.ts";
import { readBackRelease } from "../src/apps/versions/releases.ts";
import {
  applyVersionSchema,
  resetAppData,
} from "../src/apps/versions/schema.ts";
import { uuidFromHash } from "../src/audit/outbox.ts";
import { appUsersReadBy, appWriteFor } from "../src/brain/app-write-gate.ts";
import {
  codeCardAs,
  codeEntitiesAs,
  isCodeWriteRequest,
  memoriesAs,
  recallAs,
} from "../src/brain/index.ts";
import {
  deleteStore,
  liveStoreOf,
  openStore,
} from "../src/data-stores/data-stores.ts";
import { StoreHost } from "../src/data-stores/host.ts";
import { appObject, inJurisdiction } from "../src/platform/durable-objects.ts";
import { setObjectEnv } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  answerOf,
  appOf,
  brainGranted,
  byAgent,
  eventsOf,
  fact,
  grant,
  holdingFirst,
  idsOf,
  losingFirstReply,
  onPage,
  published,
  rememberedSchema,
  requestOf,
  sealedAppOf,
  storeOf,
  signedIn,
  someText,
  statementsOf,
  table,
  teamOf,
} from "./brain-writing-app.ts";
import type { App, Member } from "./brain-writing-app.ts";
import { racingDb, steppedDb } from "./d1-faults.ts";
import { insertAll } from "./notes-stores.ts";
import { triggerFed } from "./outside-fed.ts";
import { failure as failureOf, person } from "./sealed-apps.ts";
import { unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// An App's code remembering and forgetting in the Brain (GRA-1883; the
// threat model is on the issue): `ctx.brain.remember` and `.forget`, in
// the App's own word, read only through its own code by whoever uses it
// when it reads. How it can fail, and what each test holds it to:
// 1. Someone who may not use the App reads what it remembered: another
//    App's code, a team-mate it isn't shared with, chat recall and the
//    Memories page find nothing; an agent's or Code Mode's call of the
//    App's own code reads none of it.
// 2. A write says what fewer people may read than use the App: a table
//    of owners' or a team's rows, or one only builders read, for someone
//    who builds it, refuses, checked on the version the call runs on, a
//    publish during the call included; so do a team's part of the Brain,
//    a personal connection and another App it can reach.
// 3. A write from where its arguments may hold someone's chat: an
//    agent's and Code Mode's calls are refused, and write nothing.
// 4. A call made again writes again, or keeps an audit event that differs:
//    one memory and one `done`, the same event, by ids alone.
// 5. An action admitted before a reset or deletion may still be reading,
//    already past authorization, or retrying a lost reply. Its remember
//    must not recreate old data, nor may its forget retire a new memory.
//    A call admitted during a reset must not see the old store under the
//    new writer epoch. Other Apps and calls after the reset stay usable.
// The leak harness (brain-leaks.test.ts) probes the same calls with
// marked memories, every way they answer.

/** Signing people in, sealing and granting can be slow on CI. */
const setUpTime = { timeout: 180_000 };

/** The shared store's object, as core reaches it. */
const shared = () => inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/** The entity a remember answered, or none. */
const entityOf = (written: unknown): string =>
  rememberedSchema.safeParse(written).data?.entity ?? "";

describe("an App's code remembers and forgets for its users", setUpTime, () => {
  it("finds open kinds and reads their fields without granting personal writes", async () => {
    const admin = await person("admin");
    const builder = await person("builder");
    const app = await appOf(builder, admin);
    const input = {
      about: {
        kind: "vessel",
        names: ["Aurora"],
        identifiers: [{ type: "ref", value: "fleet:V-42" }],
      },
      attribute: "operating_area",
      value: "North Sea",
      statement: "Aurora operates in the North Sea.",
    };
    const { entity } = rememberedSchema.parse(
      await onPage(app, builder, "remember", input)
    );
    expect(
      idsOf(await onPage(app, builder, "find", { kind: "vessel" }))
    ).toStrictEqual([entity]);
    await expect(
      onPage(app, builder, "get", { entity })
    ).resolves.toMatchObject({
      entity: { kind: "vessel", name: "Aurora" },
      attributes: [
        {
          attribute: input.attribute,
          memories: [{ value: input.value, statement: input.statement }],
        },
      ],
    });
    for (const attribute of ["preference", "instruction"]) {
      expect(
        isCodeWriteRequest("remember", { ...input, attribute })
      ).toBeFalsy();
      expect(
        isCodeWriteRequest("remember", { ...input, type: attribute })
      ).toBeFalsy();
    }
  });

  it("refuses personal identifiers on custom kinds through the App write gate", async () => {
    const admin = await person("admin");
    const builder = await person("builder");
    const app = await appOf(builder, admin);
    const requests = [
      {
        kind: "employee",
        identifiers: [{ type: "email", value: "sam@example.test" }],
      },
      {
        kind: "vessel",
        identifiers: [{ type: "ref", value: "grasp:person:sam" }],
      },
    ];
    const results = await Promise.all(
      requests.map(
        async (about) =>
          await onPage(app, builder, "remember", {
            about,
            statement: "Scheduled for May.",
          })
      )
    );
    expect(results).toStrictEqual([
      { failed: "permission.invalid_args" },
      { failed: "permission.invalid_args" },
    ]);
  });

  it("refuses credential-shaped keys instead of storing them as fields", async () => {
    const appAdmin = await person("admin");
    const builder = await person("builder");
    const app = await appOf(builder, appAdmin);
    const key = "sk-hynix-semiconductor-europe";
    const input = {
      about: { kind: "vessel", names: ["Aurora"] },
      statement: "Aurora sails today.",
      value: "today",
    };
    await expect(
      onPage(app, builder, "remember", { ...input, attribute: key })
    ).resolves.toStrictEqual({ failed: "brain.request_invalid" });
    await expect(
      onPage(app, builder, "remember", {
        ...input,
        about: { ...input.about, kind: key },
        attribute: "departure",
      })
    ).resolves.toStrictEqual({ failed: "brain.request_invalid" });
  });

  it("remembers for the App's users, read back through its own code; nothing else finds it; forgets only its own; and a call made again is one memory and one event", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const [bob, cara, dan] = await Promise.all([
      person("user"),
      person("user"),
      person("user"),
    ]);
    // Shared with Bob and Cara's team; Dan is in a team with Bob alone.
    const team = await teamOf(bob, cara);
    await teamOf(bob, dan);
    const app = await appOf(ada, admin);
    const other = await appOf(ada, admin);
    await addMember(env, ada, app.app, {
      type: "team",
      id: team,
      role: "user",
    });
    const [asBob, asCara, asDan] = await Promise.all(
      [bob, cara, dan].map(async (member) => await signedIn(member))
    );
    if (asBob === undefined || asCara === undefined || asDan === undefined) {
      throw new Error("No sessions");
    }
    const name = `Acme ${unique()}`;
    const key = `call-${unique()}`;
    // An event kept again with other content is logged as a conflict.
    const warn = vi.spyOn(console, "warn");

    const written = rememberedSchema.parse(
      await onPage(app, asBob, "remember", fact(name), { key })
    );
    // The same call made again: the same memory.
    const again = await onPage(app, asBob, "remember", fact(name), { key });
    const card = await onPage(app, asCara, "get", { entity: written.entity });
    const found = await onPage(app, asCara, "find", { name });
    const recalled = await recallAs(env, bob.userId, {
      question: name,
      budget: { tokens: 2000 },
      personal: true,
    });

    expect({
      again,
      read: statementsOf(card),
      found: idsOf(found),
      // Another App's code, an agent's and Code Mode's call of this one.
      otherApp: await onPage(other, ada, "get", { entity: written.entity }),
      agent: await byAgent(app, asCara, "get", { entity: written.entity }),
      codeMode: await byAgent(
        app,
        asCara,
        "find",
        { name },
        { codeMode: true }
      ),
      // A team-mate it isn't shared with can't call it at all.
      dan: await onPage(app, asDan, "get", { entity: written.entity }),
      // Their own Memories page and chat recall: nothing of the App's.
      pages: await Promise.all(
        [bob, dan].map(async ({ userId }) => {
          const page = await memoriesAs(env, userId, {
            entity: { store: "shared", id: written.entity },
          });
          return page.memories;
        })
      ),
      recalled: recalled.memories.some(({ statement }) =>
        statement.includes(name)
      ),
    }).toStrictEqual({
      again: written,
      read: [`${name} is active`],
      found: [written.entity],
      otherApp: null,
      agent: null,
      codeMode: { entities: [], next: null },
      dan: { failed: "app.not_found" },
      pages: [[], []],
      recalled: false,
    });

    // Another App forgets none of it; its own forgets it, again the same.
    const forgotByOther = await onPage(other, ada, "forget", {
      memory: written.memory,
    });
    const forgetKey = `call-${unique()}`;
    const forgot = await onPage(
      app,
      asCara,
      "forget",
      { memory: written.memory },
      { key: forgetKey }
    );
    // Made again: answers the time the store recorded, so the same event.
    const forgotAgain = await onPage(
      app,
      asCara,
      "forget",
      { memory: written.memory },
      { key: forgetKey }
    );
    expect({
      forgotByOther,
      forgot,
      forgotAgain,
      read: statementsOf(
        await onPage(app, asBob, "get", { entity: written.entity })
      ),
    }).toStrictEqual({
      forgotByOther: false,
      forgot: true,
      forgotAgain: true,
      read: [],
    });

    // One `done` for the memory, the same event whichever call kept it,
    // by ids alone: never what it says.
    const remembered = await eventsOf(
      "brain.memory.remembered",
      written.memory,
      1
    );
    const forgotten = await eventsOf(
      "brain.memory.forgotten",
      written.memory,
      3
    );
    // The change the store recorded as the one that retired it: what its
    // one `done` is named by.
    const retiredBy = await runInDurableObject(shared(), (_i, state) =>
      state.storage.sql
        .exec<{ change: string }>(
          "SELECT retired_change AS change FROM memories WHERE id = ?",
          written.memory
        )
        .one()
    );
    expect({
      remembered: remembered.map(({ actor, target, detail }) => ({
        actor,
        target,
        detail,
      })),
      forgotten: forgotten
        .filter(({ detail }) => detail?.result === "done")
        .map(({ id, at, detail }) => ({ id, at, detail })),
      said: JSON.stringify([...remembered, ...forgotten]).includes(name),
      conflicts: warn.mock.calls.filter((args) =>
        [...remembered, ...forgotten].some(
          ({ id }) =>
            JSON.stringify(args).includes("audit.conflicting_duplicate") &&
            JSON.stringify(args).includes(id)
        )
      ).length,
    }).toStrictEqual({
      remembered: [
        {
          actor: { type: "app", appId: app.app, part: "server" },
          target: { type: "app", id: app.app },
          detail: {
            onBehalfOf: bob.userId,
            outcome: "done",
            memory: written.memory,
            entity: written.entity,
          },
        },
      ],
      // Cara's call and the same call made again: one event.
      forgotten: [
        {
          id: uuidFromHash(
            await sha256Hex(
              JSON.stringify(["brain.memory.forgotten", retiredBy.change])
            )
          ),
          at: someText,
          detail: {
            onBehalfOf: cara.userId,
            memory: written.memory,
            outcome: "done",
            result: "done",
          },
        },
      ],
      said: false,
      conflicts: 0,
    });
  });

  it("keeps what it remembers without the credentials an outside system's answer carried, each text redacted whole, and a call made again answers what it kept; never an identifier that holds one", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    const name = `Acme ${unique()}`;
    const secret = `S3cret${unique()}`;
    const token = `ghp_${"a".repeat(24)}${unique()}`;
    // As code copies a connection's answer into what it remembers.
    const remembered = {
      about: {
        kind: "customer",
        names: [name, `${name} ${token}`],
        identifiers: [{ type: "ref", value: `crm:${unique()}` }],
      },
      attribute: "status",
      value: `active, password=${secret}`,
      statement: `${name} signs in with password: "${secret}" and ${token}`,
    };
    const key = `call-${unique()}`;

    const written = rememberedSchema.parse(
      await onPage(app, ada, "remember", remembered, { key })
    );
    const again = await onPage(app, ada, "remember", remembered, { key });
    const card = await onPage(app, ada, "get", { entity: written.entity });
    const kept = await runInDurableObject(shared(), (_i, state) => ({
      memory: state.storage.sql
        .exec<{ statement: string; value: string | null }>(
          "SELECT statement, value FROM memories WHERE id = ?",
          written.memory
        )
        .one(),
      // Every text kept of the entity, by name or identifier.
      names: state.storage.sql
        .exec<{ value: string }>(
          "SELECT n.value FROM entity_names AS n JOIN entities AS e ON e.row = n.entity WHERE e.id = ? AND n.type = 'name' ORDER BY n.value",
          written.entity
        )
        .toArray()
        .map(({ value }) => value),
    }));
    expect({
      again,
      kept,
      read: statementsOf(card),
      shown: [JSON.stringify(card), JSON.stringify(kept)].some(
        (text) => text.includes(secret) || text.includes(token)
      ),
    }).toStrictEqual({
      again: written,
      kept: {
        memory: {
          statement: redact(remembered.statement),
          value: redact(remembered.value),
        },
        names: remembered.about.names.map((each) => redact(each)).toSorted(),
      },
      read: [redact(remembered.statement)],
      shown: false,
    });
  });

  it("never merges two things whose names redact alike: found by its names, such an entity is refused; given identifiers, each is its own; a plain name still finds its entity", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    /**
     * What remembering `statement` about `about` answers the App's code,
     * under an attribute of many values, so a card shows each fact.
     */
    const remembering = async (
      about: {
        kind: "product" | "customer";
        names: string[];
        identifiers?: { type: "ref"; value: string }[];
      },
      statement: string
    ) => {
      const attribute = about.kind === "product" ? "feature" : "requirement";
      const { result } = await callPageFunction(
        env,
        ada,
        await admitCall(env, ada, app.app),
        requestOf("remember", {
          about,
          attribute,
          value: statement,
          statement,
        }),
        Date.now() + 60_000
      );
      return result.ok
        ? rememberedSchema.parse(result.value)
        : { code: result.error.code, details: result.error.details };
    };
    const tag = unique();
    // Both redact to `Token: [redacted]`.
    const [eth, btc] = [`Token: ETH ${tag}`, `Token: BTC ${tag}`];
    const byName = [
      await remembering({ kind: "product", names: [eth] }, "ETH settles fast"),
      await remembering({ kind: "product", names: [btc] }, "BTC settles slow"),
    ];
    const identified = [
      await remembering(
        {
          kind: "product",
          names: [eth],
          identifiers: [{ type: "ref", value: `coin:eth-${tag}` }],
        },
        "ETH settles fast"
      ),
      await remembering(
        {
          kind: "product",
          names: [btc],
          identifiers: [{ type: "ref", value: `coin:btc-${tag}` }],
        },
        "BTC settles slow"
      ),
    ];
    const plain = `Acme Holdings ${tag}`;
    const plainly = [
      await remembering({ kind: "customer", names: [plain] }, "Acme pays"),
      await remembering({ kind: "customer", names: [plain] }, "Acme grows"),
    ];
    const factsOf = async (written: unknown) =>
      statementsOf(
        await onPage(app, ada, "get", { entity: entityOf(written) })
      ).toSorted();

    expect({
      byName,
      identified: {
        apart: entityOf(identified[0]) !== entityOf(identified[1]),
        eth: await factsOf(identified[0]),
        btc: await factsOf(identified[1]),
      },
      plain: {
        same: entityOf(plainly[0]) === entityOf(plainly[1]),
        facts: await factsOf(plainly[0]),
      },
    }).toStrictEqual({
      byName: byName.map(() => ({
        code: "brain.request_invalid",
        details: {
          issues: [
            "about.names.0: holds what looks like a password, key or token, and an entity with no id or identifier is found by its names. Leave it out of the name, or give the entity its id or an identifier.",
          ],
        },
      })),
      identified: {
        apart: true,
        eth: ["ETH settles fast"],
        btc: ["BTC settles slow"],
      },
      plain: { same: true, facts: ["Acme grows", "Acme pays"] },
    });
  });

  it("files a memory under any ordinary identifier, and refuses only one that is a credential by its own shape, saying which and why", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    const key = `ghp_${"b".repeat(24)}${unique()}`;
    // A ref's system, or a word in its id, that names a credential is no
    // credential: only the id's own shape is.
    const kept = [
      "crm:ACME-1",
      "session:2026-11-17-yoga-morning",
      "stripe:checkout_session:cs_test_a1b2c3",
      "token:ETH",
      "erc20:token:0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
      "cookie:consent-v2",
      "url:https://shop.example.com/cart?item=42",
    ];
    // A key's own format, and a link `redact` signs or grants away. An id
    // shaped like a key (`sk-` and sixteen more) and a link's `code` can't
    // be told from a credential: refused too.
    const refused = [
      `token:${key}`,
      `ref:${key}`,
      "slug:sk-hynix-semiconductor-europe",
      "url:https://shop.example.com/cart?code=WELCOME10",
      "files:https://bucket.example.com/report.pdf?X-Amz-Signature=abc123",
    ];
    /** What remembering a fact filed under `ref` answers the App's code. */
    const filedUnder = async (ref: string) => {
      const { result } = await callPageFunction(
        env,
        ada,
        await admitCall(env, ada, app.app),
        requestOf("remember", {
          about: {
            kind: "customer",
            names: [`Customer ${unique()}`],
            identifiers: [{ type: "ref", value: ref }],
          },
          statement: "Signed up today",
        }),
        Date.now() + 60_000
      );
      return result.ok
        ? "kept"
        : {
            code: result.error.code,
            details: result.error.details,
          };
    };
    const answers = [];
    for (const ref of [...kept, ...refused]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time
      answers.push(await filedUnder(ref));
    }

    const why = [
      "about.identifiers.0: looks like a password, key, token or signed link, which the Brain never keeps as an identifier. Leave it out, or identify the entity another way.",
    ];
    expect({
      answers,
      // The refusal names the field, never what it held.
      said: JSON.stringify(answers).includes(key),
    }).toStrictEqual({
      answers: [
        ...kept.map(() => "kept"),
        ...refused.map(() => ({
          code: "brain.request_invalid",
          details: { issues: why },
        })),
      ],
      said: false,
    });
  });

  it("is refused at its request check when it names a person's own entity", () => {
    const remembered = {
      about: { kind: "person", names: ["Ann Smit"] },
      statement: "Ann leads the Rotterdam depot",
    };

    expect({
      named: isCodeWriteRequest("remember", remembered),
      own: isCodeWriteRequest("remember", {
        ...remembered,
        about: { kind: "person", own: true },
      }),
    }).toStrictEqual({ named: true, own: false });
  });

  it("is refused, writing nothing, when an agent or Code Mode calls the App", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    const name = `Agentco ${unique()}`;

    expect({
      agent: await byAgent(app, ada, "remember", fact(name)),
      codeMode: await byAgent(app, ada, "remember", fact(name), {
        codeMode: true,
      }),
      found: idsOf(await onPage(app, ada, "find", { name })),
      // It declares no recall, yet holds the Brain: it takes no guests
      // (guest-apps.test.ts holds a guest to that).
      held: guestRefusalOf(await heldByApp(env, app.app)),
    }).toStrictEqual({
      agent: { failed: "permission.brain_write_caller" },
      codeMode: { failed: "permission.brain_write_caller" },
      found: [],
      held: "app.guest_sources",
    });
  });

  it("writes only while every table of the version that runs is read by everyone who uses the App: owners', a team's or a person's rows refuse; builders' alone refuse a builder alone; a table nobody reads doesn't", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("user");
    const app = await appOf(ada, admin, { tables: { diary: table("owner") } });
    await addMember(env, ada, app.app, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const tried = async (by: Member) =>
      await onPage(app, by, "remember", fact(`Tableco ${unique()}`));
    const owners = await tried(ada);
    await published(app, 2, {
      diary: table("appMembers", [{ kind: "team", field: "team" }]),
    });
    const teams = await tried(ada);
    await published(app, 3, {
      diary: table("appMembers", [{ kind: "person", field: "assignee" }]),
    });
    const persons = await tried(ada);
    await published(app, 4, { plans: table("appBuilders") });
    const builders = {
      ada: await tried(ada),
      bob: rememberedSchema.safeParse(await tried(bob)).success,
    };
    await published(app, 5, {
      hidden: table("none"),
      notes: table("appMembers"),
      tasks: table("appMembers", [{ kind: "role", role: "user" }]),
    });
    const everyones = rememberedSchema.safeParse(await tried(ada)).success;

    expect({ owners, teams, persons, builders, everyones }).toStrictEqual({
      owners: { failed: "permission.brain_write_table" },
      teams: { failed: "permission.brain_write_table" },
      persons: { failed: "permission.brain_write_table" },
      builders: {
        ada: { failed: "permission.brain_write_builders_table" },
        bob: true,
      },
      everyones: true,
    });
  });

  it("checks the tables of the version the call runs on: a publish during the call that opens its owners' table still refuses it", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, { tables: { diary: table("owner") } });
    // The call's first request held until version 2 is current.
    const reached = Promise.withResolvers<null>();
    const held = Promise.withResolvers<null>();
    const holding = holdingFirst(env.BRAIN_STORE, "findEntities", async () => {
      reached.resolve(null);
      await held.promise;
    });
    const name = `Midco ${unique()}`;
    const during = onPage(app, ada, "both", fact(name), {
      on: { ...env, BRAIN_STORE: holding },
    });
    await reached.promise;
    await published(app, 2, { diary: table("appMembers") });
    held.resolve(null);

    expect({
      during: await during,
      // Version 2 itself writes: only the version that ran refused.
      after: rememberedSchema.safeParse(
        await onPage(app, ada, "remember", fact(`After ${unique()}`))
      ).success,
      found: idsOf(await onPage(app, ada, "find", { name })),
    }).toStrictEqual({
      during: { failed: "permission.brain_write_table" },
      after: true,
      found: [],
    });
  });

  it("writes only while everything the App can reach is everyone's: a team's part of the Brain, a personal connection, a shared one only a team's audience holds, another App and what anyone outside writes to each refuse, for good", async () => {
    const admin = await person("admin");
    const ada = await signedIn(await person("builder"));
    const team = await teamOf(ada);
    const asAda = await signedIn(ada);
    const teamBrain = await appOf(asAda, admin, { teams: [team] });
    const mailbox = await appOf(ada, admin);
    const reaching = await appOf(ada, admin);
    const reached = await appOf(ada, admin);
    const teamShared = await appOf(ada, admin);
    const everyoneShared = await appOf(ada, admin);
    // One reaching an App that can't be placed.
    const cantPlace = await appOf(ada, admin);
    // One a workflow calls that mail to an email trigger's address
    // starts: anyone outside may write what it keeps.
    const mailed = await appOf(ada, admin);
    const { workflow: intake } = await triggerFed(admin, "email");
    // A personal connection, granted and then revoked: it still counts.
    const connection = `connection-mailbox-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?)"
      )
      .bind(connection, ada.userId, now, now)
      .run();
    // Shared connections an admin opened to Ada's team alone, and to
    // everyone (GRA-2322).
    const [teamMail, everyoneMail] = [
      `connection-team-${unique()}`,
      `connection-everyone-${unique()}`,
    ];
    for (const [id, teamId] of [
      [teamMail, team],
      [everyoneMail, null],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two rows each
      await connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'microsoft', 'shared', NULL, 'active', 'native', 'microsoft-365', ?, ?)"
        )
        .bind(id, now, now)
        .run();
      // oxlint-disable-next-line no-await-in-loop -- two rows each
      await env.DB.prepare(
        "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, ?, ?, ?)"
      )
        .bind(id, teamId, admin.userId, now)
        .run();
    }
    const workflow = `workflow_${unique().replaceAll("-", "")}`;
    const unplaced = `workflow_${unique().replaceAll("-", "")}`;
    await env.DB.batch([
      grant(
        "app",
        mailbox.app,
        "connection",
        connection,
        ["mail.read"],
        "revoked"
      ),
      // Reaching starts a workflow that calls the other App's functions.
      grant("app", teamShared.app, "connection", teamMail, ["mail.read"]),
      grant("app", everyoneShared.app, "connection", everyoneMail, [
        "mail.read",
      ]),
      grant("app", reaching.app, "workflow", workflow, ["start"]),
      grant("workflow", workflow, "app", reached.app, ["call"]),
      grant("app", cantPlace.app, "workflow", unplaced, ["start"]),
      grant("workflow", unplaced, "app", crypto.randomUUID(), ["call"]),
      grant("workflow", intake, "app", mailed.app, ["call"]),
    ]);

    const tried = async (app: App) =>
      await onPage(app, asAda, "remember", fact(`Reachco ${unique()}`));
    expect({
      teamBrain: await tried(teamBrain),
      mailbox: await tried(mailbox),
      reaching: await tried(reaching),
      reached: await tried(reached),
      teamShared: await tried(teamShared),
      // Everyone's: written.
      everyoneShared: entityOf(await tried(everyoneShared)) !== "",
      cantPlace: await tried(cantPlace),
      mailed: await tried(mailed),
    }).toStrictEqual({
      teamBrain: { failed: "permission.brain_write_reach" },
      mailbox: { failed: "permission.brain_write_reach" },
      reaching: { failed: "permission.brain_write_reach" },
      reached: { failed: "permission.brain_write_reach" },
      teamShared: { failed: "permission.brain_write_reach" },
      everyoneShared: true,
      // An unresolved source refuses the page before it can call the Brain.
      cantPlace: { failed: "app.unreadable" },
      mailed: { failed: "permission.brain_write_reach" },
    });
  });

  it("writes nothing from an App once shared with a guest, their share ended before it was granted the Brain; one never shared writes", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const asAda = await signedIn(ada);
    const once = await sealedAppOf(ada);
    const never = await sealedAppOf(ada);
    // Someone outside the company, shared the App while it holds
    // nothing (one that holds the Brain takes no guests), who may write
    // to its store through its pages; the share ended since.
    const guest = await person("user");
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(guestRole, guest.userId)
      .run();
    await addMember(env, ada, once.app, {
      type: "person",
      id: guest.userId,
      role: "user",
    });
    await removeMember(env, ada, once.app, {
      type: "person",
      id: guest.userId,
    });
    const [granted, control] = [
      { ...once, permissionId: await brainGranted(once, ada, admin) },
      { ...never, permissionId: await brainGranted(never, ada, admin) },
    ];

    expect({
      once: await onPage(
        granted,
        asAda,
        "remember",
        fact(`Guestco ${unique()}`)
      ),
      never:
        entityOf(
          await onPage(control, asAda, "remember", fact(`Ownco ${unique()}`))
        ) !== "",
    }).toStrictEqual({
      once: { failed: "permission.brain_write_reach" },
      never: true,
    });
  });

  it("records a forget as the one who forgot it, when they did: another's forget of it later forgets nothing", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const [bob, cara] = await Promise.all([person("user"), person("user")]);
    const app = await appOf(ada, admin);
    for (const { userId } of [bob, cara]) {
      // oxlint-disable-next-line no-await-in-loop -- one share at a time
      await addMember(env, ada, app.app, {
        type: "person",
        id: userId,
        role: "user",
      });
    }
    const written = rememberedSchema.parse(
      await onPage(app, bob, "remember", fact(`Twice ${unique()}`))
    );
    const byBob = await onPage(app, bob, "forget", { memory: written.memory });
    const byCara = await onPage(app, cara, "forget", {
      memory: written.memory,
    });
    const outcomes = await eventsOf(
      "brain.memory.forgotten",
      written.memory,
      4
    );
    const done = outcomes.filter(({ detail }) => detail?.outcome === "done");
    const at = (who: string) =>
      done.find(({ detail }) => detail?.onBehalfOf === who)?.at ?? "";
    expect({
      byBob,
      byCara,
      results: done
        .map(({ detail }) => ({
          who: detail?.onBehalfOf === bob.userId ? "bob" : "cara",
          result: detail?.result,
        }))
        .toSorted((one, other) => one.who.localeCompare(other.who)),
      // Cara's is her own event, at her own time, never Bob's.
      caraAfterBob: at(cara.userId) > at(bob.userId),
    }).toStrictEqual({
      byBob: true,
      byCara: true,
      results: [
        { who: "bob", result: "done" },
        { who: "cara", result: "nothing" },
      ],
      caraAfterBob: true,
    });
  });

  it("writes from an App shaped like a seeded one: a board its users read and write, a workflow that calls only back into it; and reads it back", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("user");
    const app = await appOf(ada, admin, {
      tables: { board: table("appMembers") },
    });
    await addMember(env, ada, app.app, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    // Its workflow, as the walk sees its grants: the App starts it, and it
    // calls the App's functions and nothing else.
    const workflow = `workflow_${unique().replaceAll("-", "")}`;
    await env.DB.batch([
      grant("app", app.app, "workflow", workflow, ["start"]),
      grant("workflow", workflow, "app", app.app, ["call"]),
    ]);
    const name = `Seedco ${unique()}`;
    const written = rememberedSchema.parse(
      await onPage(app, bob, "remember", fact(name))
    );
    const { otherApps } = await holdingsOf(env, app.app);
    expect({
      otherApps,
      read: statementsOf(
        await onPage(app, ada, "get", { entity: written.entity })
      ),
    }).toStrictEqual({ otherApps: [], read: [`${name} is active`] });
  });

  it("stops reading what the App remembered for someone taken off it, its history included", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const cara = await person("user");
    const app = await appOf(ada, admin);
    await addMember(env, ada, app.app, {
      type: "person",
      id: cara.userId,
      role: "user",
    });
    const name = `Leaverco ${unique()}`;
    const written = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(name))
    );
    const learned = new Date().toISOString();
    await onPage(app, ada, "forget", { memory: written.memory });
    // History: as of before it was forgotten.
    const before = statementsOf(
      await onPage(app, cara, "get", { entity: written.entity, asOf: learned })
    );
    await removeMember(env, ada, app.app, { type: "person", id: cara.userId });
    expect({
      before,
      after: await onPage(app, cara, "get", {
        entity: written.entity,
        asOf: learned,
      }),
      readsTheApps: await appUsersReadBy(env, {
        app: app.app,
        origin: "page",
        personId: cara.userId,
      }),
    }).toStrictEqual({
      before: [`${name} is active`],
      after: { failed: "app.not_found" },
      readsTheApps: undefined,
    });
  });

  it("refuses someone who doesn't use the App, recording one refusal by ids; and a workflow's call, its outsider as one who can't reach the App", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const [bob, eve] = await Promise.all([person("user"), person("user")]);
    const app = await appOf(ada, admin);
    await addMember(env, ada, app.app, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const name = `Eveco ${unique()}`;
    const refusal = await failureOf(async () => {
      await appWriteFor(
        env,
        {
          app: app.app,
          origin: "page",
          authority: {
            subject: { type: "app", appId: app.app },
            onBehalfOf: eve.userId,
            mode: "interactive",
            appVersion: 1,
          },
          context: { type: "app", appId: app.app },
          permissionId: app.permissionId,
          actor: { type: "app", appId: app.app, part: "server" },
          key: `call-${unique()}`,
          builtInCall: false,
          writerEpoch: 0,
        },
        "remember",
        fact(name)
      );
    });
    // A call as a workflow's step makes one: no page, no agent.
    const asWorkflow = async (by: Member) => {
      const { result } = await callAppFunction(
        env,
        by,
        app.app,
        requestOf("remember", fact(`Wfco ${unique()}`)),
        "workflow",
        { deadline: Date.now() + 60_000 }
      );
      return answerOf(result);
    };
    const all = await allEvents();
    const eves = all.filter(
      ({ action, detail }) =>
        action === "brain.memory.remembered" &&
        detail?.onBehalfOf === eve.userId
    );
    expect({
      refusal,
      eves: eves.map(({ detail }) => detail),
      said: JSON.stringify(eves).includes(name),
      outsider: await asWorkflow(eve),
      user: await asWorkflow(bob),
    }).toStrictEqual({
      refusal: "permission.brain_write_not_user",
      eves: [
        {
          onBehalfOf: eve.userId,
          outcome: "refused",
          reason: "permission.brain_write_not_user",
        },
      ],
      said: false,
      outsider: { failed: "app.not_found" },
      user: { failed: "permission.brain_write_caller" },
    });
  });

  it("refuses a call held between its read and its write once its person is taken off the App, and writes nothing", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("user");
    const app = await appOf(ada, admin);
    await addMember(env, ada, app.app, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const reached = Promise.withResolvers<null>();
    const held = Promise.withResolvers<null>();
    const holding = holdingFirst(env.BRAIN_STORE, "findEntities", async () => {
      reached.resolve(null);
      await held.promise;
    });
    const name = `Goneco ${unique()}`;
    const during = onPage(app, bob, "both", fact(name), {
      on: { ...env, BRAIN_STORE: holding },
    });
    await reached.promise;
    await removeMember(env, ada, app.app, { type: "person", id: bob.userId });
    held.resolve(null);
    expect({
      during: await during,
      found: idsOf(await onPage(app, ada, "find", { name })),
    }).toStrictEqual({ during: { failed: "app.not_found" }, found: [] });
  });

  it("refuses a builder taken down to a user during the call, with a table only builders read: what they read as a builder stays read", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const carl = await person("builder");
    const app = await appOf(ada, admin, {
      tables: { plans: table("appBuilders") },
    });
    await addMember(env, ada, app.app, {
      type: "person",
      id: carl.userId,
      role: "builder",
    });
    const reached = Promise.withResolvers<null>();
    const held = Promise.withResolvers<null>();
    const holding = holdingFirst(env.BRAIN_STORE, "findEntities", async () => {
      reached.resolve(null);
      await held.promise;
    });
    const name = `Demotedco ${unique()}`;
    const during = onPage(app, carl, "both", fact(name), {
      on: { ...env, BRAIN_STORE: holding },
    });
    await reached.promise;
    await removeMember(env, ada, app.app, { type: "person", id: carl.userId });
    await addMember(env, ada, app.app, {
      type: "person",
      id: carl.userId,
      role: "user",
    });
    held.resolve(null);
    expect({
      during: await during,
      // A new call as the user they are now writes.
      after: rememberedSchema.safeParse(
        await onPage(app, carl, "remember", fact(`Userco ${unique()}`))
      ).success,
      found: idsOf(await onPage(app, ada, "find", { name })),
    }).toStrictEqual({
      during: { failed: "permission.brain_write_builders_table" },
      after: true,
      found: [],
    });
  });
});

/** How many memories `writer` wrote that the shared store still holds, hidden ones too. */
const heldBy = async (writer: string): Promise<number> =>
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_instance, state) =>
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM memories WHERE writer = ?",
          writer
        )
        .one().count
  );

/** Runs `work` on store `id`'s host, inside its object. */
const inHost = async <T>(
  id: string,
  work: (host: StoreHost) => Promise<T>
): Promise<T> =>
  await runInDurableObject(
    env.DATA_STORES.getByName(id),
    async (_instance, state) => await work(new StoreHost(state, env))
  );

/**
 * `app`'s store, freed to be deleted as retention frees it: no sealed
 * release bound to it any more, and no receipt left that refers to it.
 */
const freed = async (app: App): Promise<void> => {
  await env.DB.prepare("DELETE FROM app_release_stores WHERE store_id = ?")
    .bind(storeOf(app))
    .run();
  await inHost(storeOf(app), async (host) => {
    await host.sweepReceipts(new Date(Date.now() + 31 * 24 * 3_600_000));
  });
};

/**
 * Every erasure event of what `app`'s code remembered, once every outbox
 * is drained into the log (`allEvents`): exactly those, so a second one
 * kept later is never missed.
 */
const erasuresOf = async (app: string) => {
  const all = await allEvents();
  return all.filter(
    ({ action, target }) =>
      action === "brain.memory.erased" && target?.id === app
  );
};

/** The ID an erasure's event under `change` has: derived from the change. */
const erasureIdOf = async (change: string): Promise<string> =>
  uuidFromHash(
    await sha256Hex(JSON.stringify(["brain.memory.erased", change]))
  );

/**
 * Runs `work` with `vars` in the env of `app`'s store object, then puts it
 * back: so the store's own alarm, which a deletion sets to run at once,
 * meets the fault core's call meets instead of finishing the deletion
 * while the test looks. The env is the test Worker's own, shared by every
 * object of the file and the test itself (`setObjectEnv`): a call the
 * test makes meanwhile meets `vars` too, unless given an env taken before.
 */
const withStoreEnv = async <T>(
  app: App,
  vars: Record<string, unknown>,
  work: () => Promise<T>
): Promise<T> => {
  const restore = await setObjectEnv(
    env.DATA_STORES.getByName(storeOf(app)),
    vars
  );
  try {
    return await work();
  } finally {
    await restore();
  }
};

/**
 * `namespace` with object `name`'s `method` failing, on every call,
 * before it reaches the object: a call that never lands.
 */
const failing = <T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  name: string,
  method: string
): DurableObjectNamespace<T> => {
  const stubOf = (stub: object): object =>
    new Proxy(stub, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          if (property === method) {
            throw new Error("The call failed (a test's)");
          }
          return await Reflect.apply(value, target, args);
        };
      },
    });
  const namespaceOf = (
    of: DurableObjectNamespace<T>
  ): DurableObjectNamespace<T> =>
    new Proxy(of, {
      get: (target, property): unknown => {
        if (property === "jurisdiction") {
          return (jurisdiction: DurableObjectJurisdiction) =>
            namespaceOf(target.jurisdiction(jurisdiction));
        }
        if (property === "getByName") {
          return (named: string) => {
            const stub = target.getByName(named);
            return named === name ? stubOf(stub) : stub;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return namespaceOf(namespace);
};

const demote = async (member: Member) => {
  await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
    .bind(member.userId)
    .run();
};

describe("an App's memories go with its data", setUpTime, () => {
  it("refuses a storeless action that started before the reset, even before its first write", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, { store: false });
    const name = `Before ${unique()}`;
    const holding = holdingFirst(env.BRAIN_STORE, "findEntities", async () => {
      await resetAppData(env, admin, app.app, "Accounts");
    });
    const stale = await onPage(app, ada, "both", fact(name), {
      on: { ...env, BRAIN_STORE: holding },
    });
    const events = await allEvents();
    expect({
      stale,
      held: await heldBy(`app:${app.app}`),
      refused: events
        .filter(
          ({ action, target, detail }) =>
            action === "brain.memory.remembered" &&
            target?.id === app.app &&
            detail?.reason === "permission.brain_write_erased"
        )
        .map(({ detail }) => detail),
    }).toStrictEqual({
      stale: { failed: "permission.brain_write_erased" },
      held: 0,
      refused: [
        {
          onBehalfOf: ada.userId,
          outcome: "refused",
          reason: "permission.brain_write_erased",
        },
      ],
    });
    rememberedSchema.parse(await onPage(app, ada, "remember", fact(name)));
  });

  it("erases what an App remembered when its store is deleted: its users read none of it, the store deletes it, an export taken before is stale, and one event records it", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("user");
    const app = await appOf(ada, admin);
    await addMember(env, ada, app.app, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const name = `Deletedco ${unique()}`;
    const written = rememberedSchema.parse(
      await onPage(app, bob, "remember", fact(name))
    );
    const { id: before } = await shared().startExport("test");
    await expect(exportSettled(shared, before)).resolves.toBe("done");

    // Already authorized, with only the Brain's transaction left.
    const holding = holdingFirst(env.BRAIN_STORE, "addMemories", async () => {
      await freed(app);
      await deleteStore(env, ada, storeOf(app));
    });
    const stale = await onPage(app, bob, "remember", fact(name), {
      on: { ...env, BRAIN_STORE: holding },
    });
    expect(stale).toStrictEqual({ failed: "permission.brain_write_erased" });
    await tick(shared());
    const status = await shared().exportStatus({ id: before });
    const events = await erasuresOf(app.app);
    const found = await codeEntitiesAs(
      env,
      bob.userId,
      "company",
      { name },
      app.app
    );
    expect({
      card: await codeCardAs(
        env,
        bob.userId,
        "company",
        { entity: written.entity },
        app.app
      ),
      found: found.entities,
      held: await heldBy(`app:${app.app}`),
      export: status?.state,
      events: events.map(({ id, actor, detail }) => ({ id, actor, detail })),
    }).toStrictEqual({
      card: null,
      found: [],
      held: 0,
      export: "erased",
      events: [
        {
          id: await erasureIdOf(`app-store-deleted:${storeOf(app)}`),
          actor: { type: "person", userId: ada.userId },
          detail: { cause: "store_deleted", memories: 1 },
        },
      ],
    });
  });

  it("erases what an App remembered when its data is reset; what it remembers afterwards is kept", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    const before = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Resetco ${unique()}`))
    );
    const holding = holdingFirst(env.BRAIN_STORE, "addMemories", async () => {
      await resetAppData(env, admin, app.app, "Accounts");
    });
    const stale = await onPage(
      app,
      ada,
      "remember",
      fact(`Stale ${unique()}`),
      {
        on: { ...env, BRAIN_STORE: holding },
      }
    );
    expect(stale).toStrictEqual({ failed: "permission.brain_write_erased" });
    const afterName = `Afterco ${unique()}`;
    const after = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(afterName))
    );
    await tick(shared());
    const events = await erasuresOf(app.app);
    expect({
      before: await onPage(app, ada, "get", { entity: before.entity }),
      after: statementsOf(
        await onPage(app, ada, "get", { entity: after.entity })
      ),
      held: await heldBy(`app:${app.app}`),
      events: events.map(({ detail }) => detail),
    }).toStrictEqual({
      before: null,
      after: [`${afterName} is active`],
      held: 1,
      events: [{ cause: "data_reset", memories: 1 }],
    });
  });

  it("answers a store read begun after memory erasure with the reset table generation", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, {
      tables: { notes: table("appMembers") },
    });
    const id = storeOf(app);
    const store = env.DATA_STORES.getByName(id);
    const before = await store.generations(id, ["notes"]);
    // The erasure's audit insert is after the Brain advanced the writer
    // epoch and before the store changes a single row.
    // The test and object have different I/O contexts. Each observes a
    // flag because neither can settle the other's promise.
    const gate = { erased: false, reading: false };
    const db = steppedDb([
      [
        /insert into "audit_outbox"/iu,
        async (run, bound) => {
          // Whatever else core records meanwhile goes on: a read begun at
          // that would come before the erasure.
          const recorded = JSON.stringify(bound);
          if (
            !recorded.includes("brain.memory.erased") ||
            !recorded.includes(app.app)
          ) {
            return await run();
          }
          gate.erased = true;
          await vi.waitUntil(() => gate.reading, { timeout: 10_000 });
          return await run();
        },
      ],
    ]);
    await withStoreEnv(app, { DB: db }, async () => {
      // While tests keep local workerd busy, its clock for timers stands
      // still until a timer runs. The 30 s it gives the store's reset would
      // count from then, and be over at the first timer below.
      await scheduler.wait(1);
      const resetting = resetAppData(env, admin, app.app, "Accounts");
      const reading = async () => {
        await vi.waitUntil(() => gate.erased, { timeout: 10_000 });
        const pending = store.generations(id, ["notes"]);
        gate.reading = true;
        return await pending;
      };
      const [, during] = await Promise.all([resetting, reading()]);
      const after = await store.generations(id, ["notes"]);
      expect(after).not.toStrictEqual(before);
      expect(during).toStrictEqual(after);
    });
  });

  it("finishes the erasure of a deletion cut off before the store was marked deleted, on the store's alarm, with one event", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    const written = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Cutco ${unique()}`))
    );
    await freed(app);
    // Erased, then cut off before core's inventory marks it deleted; the
    // store's alarm, set to run at once, can't record it meanwhile. Core's
    // env taken first: what `withStoreEnv` sets, the test's calls see too.
    const cut = {
      ...env,
      DB: racingDb(() => {
        throw new Error("The batch was cut off (a test's)");
      }),
    };
    const beforeAlarm = await withStoreEnv(
      app,
      { BRAIN_STORE: failing(env.BRAIN_STORE, "brain", "eraseWriter") },
      async () => {
        const cutOff = await failureOf(async () => {
          await deleteStore(cut, ada, storeOf(app));
        });
        const marked = await env.DB.prepare(
          "SELECT deleted_at FROM business_stores WHERE id = ?"
        )
          .bind(storeOf(app))
          .first<{ deleted_at: number | null }>();
        const card = await codeCardAs(
          env,
          ada.userId,
          "company",
          { entity: written.entity },
          app.app
        );
        // The alarm will see a removed App, but its erasure started
        // while the App could still remember more.
        rememberedSchema.parse(
          await onPage(app, ada, "remember", fact(`Laterco ${unique()}`))
        );
        await setArchived(env, ada, app.app, true);
        await removeApp(env, ada, app.app);
        return {
          cutOff,
          markedThen: marked?.deleted_at ?? null,
          card,
          beforeRetry: await erasuresOf(app.app),
        };
      }
    );
    // The store's alarm, run here rather than waited for.
    await inHost(storeOf(app), async (host) => {
      await host.runAlarm({});
    });
    const done = await env.DB.prepare(
      "SELECT deleted_at FROM business_stores WHERE id = ?"
    )
      .bind(storeOf(app))
      .first<{ deleted_at: number | null }>();
    const events = await erasuresOf(app.app);
    expect({
      ...beforeAlarm,
      markedNow: done?.deleted_at !== null && done?.deleted_at !== undefined,
      events: events.map(({ detail }) => detail),
    }).toStrictEqual({
      cutOff: "Error: The batch was cut off (a test's)",
      markedThen: null,
      beforeRetry: [],
      markedNow: true,
      card: null,
      events: [{ cause: "store_deleted", memories: 1 }],
    });
    await tick(shared());
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(1);
    await eraseRemovedAppData(env, admin, app.app, "Accounts");
    await tick(shared());
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(0);
  });

  it("erases once for a reset whose erasure's reply was lost, under the same change, and erases nothing more", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin);
    for (const name of [`Lostco ${unique()}`, `Lostco ${unique()}`]) {
      // oxlint-disable-next-line no-await-in-loop -- one memory at a time
      await onPage(app, ada, "remember", fact(name));
    }
    await withStoreEnv(
      app,
      { BRAIN_STORE: losingFirstReply(env.BRAIN_STORE, "eraseWriter") },
      async () => {
        await resetAppData(env, admin, app.app, "Accounts");
      }
    );
    const events = await erasuresOf(app.app);
    expect(events.map(({ detail }) => detail)).toStrictEqual([
      { cause: "data_reset", memories: 2 },
    ]);
  });

  it("keeps records and memories when a publish overtakes a reset, then erases both on retry", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, {
      tables: { notes: table("appMembers") },
    });
    const store = await openStore(env, storeOf(app));
    const { schemaHash } = await store.schemaState();
    const name = `Orderco ${unique()}`;
    const [id] = await insertAll(store, schemaHash ?? "", [{ title: name }]);
    const { entity } = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(name))
    );
    // Reapplying the same version changes only the time it was applied.
    // The version check passes, but the reset read an older schema state.
    const holding = holdingFirst(
      env.DATA_STORES,
      "resetData",
      async () => {
        const release = await readBackRelease(env, app.app, 1);
        await applyVersionSchema(env, ada, release, 1);
      },
      (key) => key === store.id
    );
    const refused = await failureOf(async () => {
      await resetAppData(
        { ...env, DATA_STORES: holding },
        admin,
        app.app,
        "Accounts"
      );
    });
    expect({
      refused,
      record: await store.get("notes", id ?? ""),
      statements: statementsOf(await onPage(app, ada, "get", { entity })),
      erasures: await erasuresOf(app.app),
    }).toMatchObject({
      refused: "migration.busy",
      record: { fields: { title: name } },
      statements: [`${name} is active`],
      erasures: [],
    });

    await resetAppData(env, admin, app.app, "Accounts");
    const events = await erasuresOf(app.app);
    expect({
      record: await store.get("notes", id ?? ""),
      memory: await onPage(app, ada, "get", { entity }),
      erasures: events.map(({ detail }) => detail),
    }).toStrictEqual({
      record: null,
      memory: null,
      erasures: [{ cause: "data_reset", memories: 1 }],
    });
  });

  it("never marks a store deleted while its App's memories can't be erased", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const deleted = await appOf(ada, admin);
    const kept = rememberedSchema.parse(
      await onPage(deleted, ada, "remember", fact(`Orderco ${unique()}`))
    );
    await freed(deleted);
    // Its erasure fails wherever it is tried: in core's call, and in the
    // store's alarm, which the deletion sets to run at once.
    const failingBrain = failing(env.BRAIN_STORE, "brain", "eraseWriter");
    const { erasing, marked, deletedApps } = await withStoreEnv(
      deleted,
      { BRAIN_STORE: failingBrain },
      async () => ({
        erasing: await failureOf(async () => {
          await deleteStore(
            { ...env, BRAIN_STORE: failingBrain },
            ada,
            storeOf(deleted)
          );
        }),
        marked: await env.DB.prepare(
          "SELECT deleted_at FROM business_stores WHERE id = ?"
        )
          .bind(storeOf(deleted))
          .first<{ deleted_at: number | null }>(),
        // Still the deleted App's.
        deletedApps: await codeCardAs(
          env,
          ada.userId,
          "company",
          { entity: kept.entity },
          deleted.app
        ).then((card) => card !== null),
      })
    );
    expect({
      erasing,
      marked: marked?.deleted_at ?? null,
      deletedApps,
    }).toStrictEqual({
      erasing: "Error: The call failed (a test's)",
      marked: null,
      deletedApps: true,
    });
  });

  it("erases what an App without a store remembered when its data is reset, and keeps what it remembered after, unreadable, once it is removed", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    // As production makes an App with no tables: it never gets a store.
    const app = await appOf(ada, admin, { store: false });
    const before = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Storelessco ${unique()}`))
    );
    await resetAppData(env, admin, app.app, "Accounts");
    const afterReset = await codeCardAs(
      env,
      ada.userId,
      "company",
      { entity: before.entity },
      app.app
    );
    await onPage(app, ada, "remember", fact(`Laterco ${unique()}`));
    await setArchived(env, ada, app.app, true);
    await removeApp(env, ada, app.app);
    await tick(shared());
    const events = await erasuresOf(app.app);
    expect({
      afterReset,
      // Kept, as its data would be, and read by no one.
      held: await heldBy(`app:${app.app}`),
      readBy: await appUsersReadBy(env, {
        app: app.app,
        origin: "page",
        personId: ada.userId,
      }),
      events: events.map(({ detail }) => detail),
    }).toStrictEqual({
      afterReset: null,
      held: 1,
      readBy: undefined,
      events: [{ cause: "data_reset", memories: 1 }],
    });

    // Demoted after core read the tombstone, before the host accepts
    // erasure: neither erase a memory nor keep this person as its actor.
    const former = await person("admin");
    const db = steppedDb([
      [
        /join "app_default_stores"/iu,
        async (run) => {
          const result = await run();
          await demote(former);
          return result;
        },
      ],
    ]);
    await expect(
      eraseRemovedAppData({ ...env, DB: db }, former, app.app, "Accounts")
    ).rejects.toMatchObject({ code: "role.forbidden" });
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(1);

    // A cut before the Brain answers, then another admin resumes it.
    const host = appObject(env, app.app);
    const restore = await setObjectEnv(host, {
      BRAIN_STORE: failing(env.BRAIN_STORE, "brain", "eraseWriter"),
    });
    try {
      await expect(
        eraseRemovedAppData(env, admin, app.app, "Accounts")
      ).rejects.toThrow("The call failed");
    } finally {
      await restore();
    }
    await evictDurableObject(host);
    const other = await person("admin");
    await demote(admin);
    await eraseRemovedAppData(env, other, app.app, "Accounts");
    await eraseRemovedAppData(env, other, app.app, "Accounts");
    await tick(shared());
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(0);
    await expect(erasuresOf(app.app)).resolves.toMatchObject([
      { detail: { cause: "data_reset", memories: 1 } },
      {
        actor: { type: "person", userId: admin.userId },
        detail: { cause: "removed_app_data_erased", memories: 1 },
      },
    ]);
  });

  it("finishes auditing a removed App after losing the outbox between erasure and restart", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, { store: false });
    await onPage(app, ada, "remember", fact(`Laterco ${unique()}`));
    await setArchived(env, ada, app.app, true);
    await removeApp(env, ada, app.app);
    const host = appObject(env, app.app);
    const restoreDb = await setObjectEnv(host, {
      DB: racingDb(() => {
        throw new Error("Outbox unavailable");
      }),
    });
    try {
      await expect(
        eraseRemovedAppData(env, admin, app.app, "Accounts")
      ).rejects.toThrow("Outbox unavailable");
    } finally {
      await restoreDb();
    }
    expect({
      held: await heldBy(`app:${app.app}`),
      events: await erasuresOf(app.app),
    }).toStrictEqual({ held: 0, events: [] });
    await evictDurableObject(host);
    await expect(runDurableObjectAlarm(host)).resolves.toBeTruthy();
    await expect(erasuresOf(app.app)).resolves.toMatchObject([
      {
        actor: { type: "person", userId: admin.userId },
        detail: { cause: "removed_app_data_erased", memories: 1 },
      },
    ]);
    await expect(runDurableObjectAlarm(host)).resolves.toBeFalsy();
  });

  it("erases memories across a reset, store deletion and final erasure of a tableless App", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, { store: false });
    const storeless = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Nostoreco ${unique()}`))
    );
    // A version with a table: its seal mints the App's store.
    await published(app, 2, { notes: table("appMembers") });
    await resetAppData(env, admin, app.app, "Accounts");
    const afterReset = await codeCardAs(
      env,
      ada.userId,
      "company",
      { entity: storeless.entity },
      app.app
    );
    const stored = rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Storedco ${unique()}`))
    );
    const store = await liveStoreOf(env, app.app);
    if (store === null) {
      throw new Error("The App got no store");
    }
    await published(app, 3, {});
    await freed({ ...app, store });
    await deleteStore(env, ada, store);
    const events = await erasuresOf(app.app);
    expect({
      afterReset,
      afterDeletion: await codeCardAs(
        env,
        ada.userId,
        "company",
        { entity: stored.entity },
        app.app
      ),
      events: events.map(({ detail }) => detail),
    }).toStrictEqual({
      afterReset: null,
      afterDeletion: null,
      events: [
        { cause: "data_reset", memories: 1 },
        { cause: "store_deleted", memories: 1 },
      ],
    });

    // The tableless version can still write after the store is gone.
    rememberedSchema.parse(
      await onPage(app, ada, "remember", fact(`Laterco ${unique()}`))
    );
    await setArchived(env, ada, app.app, true);
    await removeApp(env, ada, app.app);
    await tick(shared());
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(1);

    await eraseRemovedAppData(env, admin, app.app, "Accounts");
    await eraseRemovedAppData(env, admin, app.app, "Accounts");
    await tick(shared());
    await expect(heldBy(`app:${app.app}`)).resolves.toBe(0);
    await expect(erasuresOf(app.app)).resolves.toMatchObject([
      ...events,
      {
        actor: { type: "person", userId: admin.userId },
        detail: { cause: "removed_app_data_erased", memories: 1 },
      },
    ]);
  });

  it("keeps a removed App's memories with its store, and erases them when an admin deletes that store", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const app = await appOf(ada, admin, {
      tables: { notes: table("appMembers") },
    });
    await onPage(app, ada, "remember", fact(`Removedco ${unique()}`));
    await setArchived(env, ada, app.app, true);
    await removeApp(env, ada, app.app);
    const erase = async () => {
      await eraseRemovedAppData(env, admin, app.app, "Accounts");
    };
    await expect(erase()).rejects.toMatchObject({ code: "data.store_bound" });
    const kept = await heldBy(`app:${app.app}`);
    await sweepReleases(env, new Date());
    await inHost(storeOf(app), async (host) => {
      await host.sweepReceipts(new Date(Date.now() + 31 * 24 * 3_600_000));
    });
    await erase();
    await erase();
    await tick(shared());
    const events = await erasuresOf(app.app);
    expect({
      kept,
      held: await heldBy(`app:${app.app}`),
      events: events.map(({ id, detail }) => ({
        id,
        detail,
      })),
    }).toStrictEqual({
      kept: 1,
      held: 0,
      events: [
        {
          id: await erasureIdOf(`app-store-deleted:${storeOf(app)}`),
          detail: { cause: "store_deleted", memories: 1 },
        },
      ],
    });
  });
});
