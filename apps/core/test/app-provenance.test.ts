import { connectionOwnersMax } from "@grasp-os/shared/connections";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  mayReadWorkflowData,
  runsWithReadableSources,
  sourceWalkDepth,
  sourcesOfApps,
} from "../src/apps/provenance.ts";
import { newTeam } from "./admin-teams.ts";
import { outlook, published, requestGranted } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { triggerFed } from "./outside-fed.ts";
import { person as directPerson } from "./sealed-apps.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";
import { storedGrant, storedTrigger } from "./stored-grants.ts";
import { connectDb } from "./test-env.ts";

// Provenance on sharing: an App keeps what it reads, so sharing it must
// reach nobody who couldn't read that where it comes from. The ways this
// could go wrong, tried below: sharing an App that read someone's mailbox
// with someone who can't read it, directly or through a team; the App
// keeping its data after its grant is revoked; and a source the App is
// granted after it was shared. Who reads a team's Brain content an App
// read: app-provenance-teams.test.ts.
// An App owner or an admin outside a source's audience could otherwise
// read retained data directly, through an indirect grant, or as part of
// a team. Check each recipient, then check again on every read. Managing
// the App must remain possible when a source becomes unavailable.
// A manager without source access must not be able to grant or upgrade
// shares, or infer whose mailbox the App holds from a refusal.

const idp = mockIdp();

/**
 * Numbers in turn: what each ID and binding name the tests here make
 * themselves ends in, so no two are ever the same. A random suffix isn't
 * enough: one App here holds hundreds of grants, each binding name unique
 * to its App (`permissions_live_binding_idx`), and `unique()`'s eight hex
 * digits drew one twice now and then.
 */
let made = 0;
const own = (): number => {
  made += 1;
  return made;
};

type Person = Awaited<ReturnType<typeof signedInApi>>;

const personApi = async (role: Role): Promise<Person> =>
  await signedInApi(idp, role);

const newApp = async (owner: Person): Promise<string> => {
  const { id } = await owner.api.apps.create({ name: `Desk ${own()}` });
  await published(id);
  return id;
};

/** A personal connection of `owner`'s, such as their mailbox. */
const mailboxOf = async (owner: Person): Promise<string> => {
  const id = `connection-mailbox-${own()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?)"
    )
    .bind(id, owner.userId, now, now)
    .run();
  return id;
};

/** Grants `app` `connectionId`, asked for by `owner`. Returns its ID. */
const grantConnection = async (
  owner: Person,
  app: string,
  connectionId: string
): Promise<string> =>
  await requestGranted(idp, owner, {
    ...outlook(app, `MAIL_${own()}`),
    object: { type: "connection", connectionId },
  });

/** Apps enough that checking each on its own would add up. */
const manyApps = 30;

const refusalSchema = z.object({
  code: z.literal("app.share_unreadable"),
  details: z.object({
    sources: z.array(z.string()),
    people: z.array(z.string()),
  }),
});

/** Why sharing `app` with `member` was refused, or "ok". */
const shareRefusal = async (
  owner: Person,
  app: string,
  member: { type: "person" | "team"; id: string }
) => {
  try {
    await owner.api.apps.members.add(app, { ...member, role: "user" });
    return "ok";
  } catch (error) {
    if (
      z
        .object({
          code: z.literal("app.unreadable"),
          details: z.undefined().optional(),
        })
        .safeParse(error).success
    ) {
      return "app.unreadable";
    }
    const { details } = refusalSchema.parse(error);
    return details;
  }
};

describe("sharing an App", () => {
  it("is refused, with why, when the App read a mailbox they can't read, and audited", async () => {
    const owner = await personApi("builder");
    const [anna, admin] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
    ]);
    const app = await newApp(owner);
    const mailbox = await mailboxOf(owner);
    await grantConnection(owner, app, mailbox);

    let refused: unknown;
    const events = await auditedDuring(async () => {
      refused = await shareRefusal(owner, app, {
        type: "person",
        id: anna.userId,
      });
    });
    expect(refused).toStrictEqual({
      sources: [`connection:${mailbox}`],
      people: [anna.userId],
    });
    expect(
      events.map(({ action, provenance, detail }) => ({
        action,
        provenance,
        detail,
      }))
    ).toStrictEqual([
      {
        action: "app.member.refused",
        provenance: [`connection:${mailbox}`],
        detail: {
          memberType: "person",
          member: anna.userId,
          role: "user",
          reason: "app.share_unreadable",
        },
      },
    ]);
    await expect(owner.api.apps.members.list(app)).resolves.toStrictEqual([]);

    // An admin in the team still cannot read the owner's mailbox.
    const team = await newTeam(admin, [owner, admin]);
    await expect(
      shareRefusal(owner, app, { type: "team", id: team })
    ).resolves.toStrictEqual({
      sources: [`connection:${mailbox}`],
      people: [admin.userId],
    });
  });

  it("keeps retained personal data with its owner during sign-in and closes it on disconnect", async () => {
    const [owner, admin] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
    ]);
    const app = await newApp(owner);
    const mailbox = await mailboxOf(owner);
    await grantConnection(owner, app, mailbox);
    const accessAfter = async (status: "needs_reauth" | "disconnected") => {
      await connectDb()
        .prepare("UPDATE connections SET status = ? WHERE id = ?")
        .bind(status, mailbox)
        .run();
      return await Promise.all(
        [owner, admin].map(
          async (person) => await outcome(person.api.apps.contents(app))
        )
      );
    };
    await expect(accessAfter("needs_reauth")).resolves.toStrictEqual([
      "ok",
      "app.unreadable",
    ]);
    await expect(accessAfter("disconnected")).resolves.toStrictEqual([
      "app.unreadable",
      "app.unreadable",
    ]);
  });

  it("stays refused once the App's grant is revoked: it may still hold what it read", async () => {
    const [owner, anna, admin] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("admin"),
    ]);
    const app = await newApp(owner);
    const mailbox = await mailboxOf(owner);
    const granted = await grantConnection(owner, app, mailbox);
    await admin.api.permissions.revoke(granted);

    await expect(
      shareRefusal(owner, app, { type: "person", id: anna.userId })
    ).resolves.toMatchObject({ people: [anna.userId] });
  });

  it("counts every connection the App was granted, however many, and one connect doesn't know as nobody's", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const app = await newApp(owner);
    const mailbox = await mailboxOf(owner);
    const gone = `connection-gone-${own()}`;
    // More shared ones than connect answers for at once, which everyone
    // may read (an admin opened each to everyone), then the mailbox and
    // one connect never had.
    const now = Date.now();
    const shared = Array.from(
      { length: connectionOwnersMax + 1 },
      () => `connection-shared-${own()}`
    );
    await connectDb().batch(
      shared.map((id) =>
        connectDb()
          .prepare(
            "INSERT INTO connections (id, provider, scope, status, server_kind, server, created_at, updated_at) VALUES (?, 'mcp_00000000000000000000000000000000', 'shared', 'active', 'connector', 'mcp_00000000000000000000000000000000', ?, ?)"
          )
          .bind(id, now, now)
      )
    );
    await env.DB.batch(
      shared.map((id) =>
        env.DB.prepare(
          "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, NULL, 'test-admin', ?)"
        ).bind(id, now)
      )
    );
    for (const [index, connectionId] of [...shared, mailbox, gone].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time
      await storedGrant(
        { type: "app", id: app },
        { type: "connection", id: connectionId },
        ["users.messages.list"],
        `MAIL_${index}`
      );
    }

    await expect(
      shareRefusal(owner, app, { type: "person", id: anna.userId })
    ).resolves.toBe("app.unreadable");
  });

  it("reaches a shared connection's audience alone: a team's members, nobody while it is nobody's, anyone while it is everyone's, and someone left out from their next call", async () => {
    const [owner, member, outsider, admin] = await Promise.all([
      personApi("builder"),
      personApi("user"),
      personApi("user"),
      personApi("admin"),
    ]);
    const app = await newApp(owner);
    const mail = await appConnection([], ["mail.send"], {
      audience: "nobody",
    });
    await grantConnection(owner, app, mail.id);
    const [finance, mixed] = await Promise.all([
      newTeam(admin, [owner, member]),
      newTeam(admin, [member, outsider]),
    ]);
    const refused = [`connection:${mail.id}`];

    const nobodys = await shareRefusal(owner, app, {
      type: "person",
      id: member.userId,
    });
    await chooseAudience(admin.api, mail.id, { kind: "team", teamId: finance });
    const teams = {
      outsider: await shareRefusal(owner, app, {
        type: "person",
        id: outsider.userId,
      }),
      mixedTeam: await shareRefusal(owner, app, { type: "team", id: mixed }),
      member: await shareRefusal(owner, app, {
        type: "person",
        id: member.userId,
      }),
    };
    const opened = await outcome(member.api.apps.get(app));
    // A provider revocation hides stored data, even from the chosen
    // audience. Only reconnecting that same account restores it.
    await connectDb()
      .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
      .bind(mail.id)
      .run();
    const reconnecting = await outcome(member.api.apps.get(app));
    await connectDb()
      .prepare("UPDATE connections SET status = 'active' WHERE id = ?")
      .bind(mail.id)
      .run();
    const restored = await outcome(member.api.apps.get(app));
    await chooseAudience(admin.api, mail.id, { kind: "nobody" });
    const narrowed = await outcome(member.api.apps.get(app));
    await chooseAudience(admin.api, mail.id, { kind: "everyone" });

    expect({
      nobodys,
      teams,
      opened,
      reconnecting,
      restored,
      narrowed,
      everyone: await shareRefusal(owner, app, {
        type: "person",
        id: outsider.userId,
      }),
    }).toStrictEqual({
      nobodys: "app.unreadable",
      teams: {
        outsider: { sources: refused, people: [outsider.userId] },
        mixedTeam: { sources: refused, people: [outsider.userId] },
        member: "ok",
      },
      opened: "ok",
      reconnecting: "app.unreadable",
      restored: "ok",
      narrowed: "app.unreadable",
      everyone: "ok",
    });
  });

  it("lets owners and admins withdraw but not grant access outside the audience after revocation", async () => {
    const [owner, admin, member] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
      personApi("builder"),
    ]);
    const app = await newApp(owner);
    const recipient = { type: "person", id: member.userId } as const;
    await owner.api.apps.members.add(app, { ...recipient, role: "user" });
    const team = await newTeam(admin, [member]);
    const mail = await appConnection([], ["mail.send"], {
      audience: { teamId: team },
    });
    const grant = await grantConnection(owner, app, mail.id);
    await admin.api.permissions.revoke(grant);
    const mixed = await newTeam(admin, [member, owner]);
    await expect(
      Promise.all([
        shareRefusal(admin, app, { type: "team", id: mixed }),
        outcome(owner.api.apps.members.candidates(app)),
        outcome(admin.api.apps.members.candidates(app)),
        outcome(
          owner.api.apps.members.add(app, { ...recipient, role: "builder" })
        ),
        shareRefusal(admin, app, { type: "team", id: team }),
      ])
    ).resolves.toStrictEqual([
      "app.unreadable",
      "app.unreadable",
      "app.unreadable",
      "app.unreadable",
      "app.unreadable",
    ]);
    await expect(owner.api.apps.members.list(app)).resolves.toMatchObject([
      { ...recipient, role: "user" },
    ]);
    const opens = await Promise.all(
      [owner, admin, member].map(
        async (person) => await outcome(person.api.apps.contents(app))
      )
    );
    await admin.api.apps.members.remove(app, recipient);
    await owner.api.apps.archive(app);
    await admin.api.apps.restore(app);
    expect({
      opens,
      shares: await owner.api.apps.members.list(app),
      restored: await outcome(admin.api.apps.get(app)),
    }).toStrictEqual({
      opens: ["app.unreadable", "app.unreadable", "ok"],
      shares: [],
      restored: "app.unreadable",
    });
  });

  it("hides the App's permissions from someone it reaches once it read what they can't", async () => {
    const [owner, anna, admin] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("admin"),
    ]);
    const app = await newApp(owner);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: anna.userId,
      role: "builder",
    });
    const mail = await appConnection([], ["mail.send"], {
      audience: "everyone",
    });
    const shared = await grantConnection(owner, app, mail.id);
    // An agent's permission names the App too, as its exports'.
    const { id: agents } = await admin.api.permissions.request({
      subject: { type: "agent", agentId: `agent-${own()}` },
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "REPORT",
    });
    const sees = async (person: Person) => {
      const listed = await person.api.permissions.list();
      return [shared, agents].map((wanted) =>
        listed.some(({ id }) => id === wanted)
      );
    };

    const before = await sees(anna);
    const mailbox = await grantConnection(owner, app, await mailboxOf(owner));
    const after = await anna.api.permissions.list();
    const ownerLists = await owner.api.permissions.list();
    expect({
      before,
      after: after.filter(
        ({ subject, object }) =>
          (subject.type === "app" && subject.appId === app) ||
          (object.type === "app" && object.appId === app)
      ),
      owner: await sees(owner),
      ownersMailbox: ownerLists.some(({ id }) => id === mailbox),
    }).toStrictEqual({
      before: [true, true],
      after: [],
      owner: [true, true],
      ownersMailbox: true,
    });
  });

  it("decides the permissions of many Apps shared with someone at once", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const [mail, mailbox] = await Promise.all([
      appConnection([], ["mail.send"], { audience: "everyone" }),
      mailboxOf(owner),
    ]);
    const apps = await Promise.all(
      Array.from({ length: manyApps }, async () => await newApp(owner))
    );
    // Every App reads the shared mail; every other one the owner's mailbox.
    const kept: string[] = [];
    for (const [index, app] of apps.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      await owner.api.apps.members.add(app, {
        type: "person",
        id: anna.userId,
        role: "builder",
      });
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const grant = await storedGrant(
        { type: "app", id: app },
        { type: "connection", id: mail.id },
        ["mail.list"],
        "MAIL"
      );
      if (index % 2 === 0) {
        kept.push(grant);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- one App at a time
        await storedGrant(
          { type: "app", id: app },
          { type: "connection", id: mailbox },
          ["users.messages.list"],
          "MAILBOX"
        );
      }
    }

    const all = await anna.api.permissions.list();
    const listed = all
      .filter(
        ({ subject }) => subject.type === "app" && apps.includes(subject.appId)
      )
      .map(({ id }) => id);
    // Only the Apps that read nothing she can't: their mail, nothing else.
    expect(new Set(listed)).toStrictEqual(new Set(kept));
  });
});

/**
 * A permission row's subject and object types, as permissions/permissions.ts
 * names them.
 */
type SubjectType = "app" | "workflow";
type ObjectType = "connection" | "workflow";

/** The statement inserting a permission row, as an admin's grant writes it. */
const grantStatement = (
  subjectType: SubjectType,
  subject: string,
  objectType: ObjectType,
  object: string,
  actions: string[]
) =>
  env.DB.prepare(
    `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id,
      actions, binding, status, requested_by, requested_at, granted_by, granted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'test', 0, 'test', 0)`
  ).bind(
    crypto.randomUUID(),
    subjectType,
    subject,
    objectType,
    object,
    JSON.stringify(actions),
    `GRANT_${own()}`
  );

/**
 * A permission row as an admin's grant writes it, for a subject the
 * request path would refuse here only for lack of the other resources it
 * checks (a workflow's builders).
 */
const grantRow = async (
  subjectType: SubjectType,
  subject: string,
  objectType: ObjectType,
  object: string,
  actions = ["notes.list"]
): Promise<void> => {
  await grantStatement(subjectType, subject, objectType, object, actions).run();
};

/**
 * Links Apps `a` and `b` both ways, as two Apps that both start one
 * workflow are: what either read may reach the other through its runs.
 * Answers the workflow's ID.
 */
const linked = async (a: string, b: string): Promise<string> => {
  const workflow = `workflow_${own()}`;
  await env.DB.batch([
    grantStatement("app", a, "workflow", workflow, ["start"]),
    grantStatement("app", b, "workflow", workflow, ["start"]),
  ]);
  return workflow;
};

describe("sharing an App that reaches other Apps sealed", () => {
  it("is refused when an App it shares a workflow with read a mailbox, revoked or not, either end", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const [caller, callee, revokedCaller] = await Promise.all([
      newApp(owner),
      newApp(owner),
      newApp(owner),
    ]);
    const mailbox = await mailboxOf(owner);
    await grantConnection(owner, callee, mailbox);
    await linked(caller, callee);
    const revoked = await linked(revokedCaller, callee);
    await env.DB.prepare(
      "UPDATE permissions SET status = 'revoked' WHERE object_id = ?"
    )
      .bind(revoked)
      .run();
    // And the other way: the caller read a mailbox, its calls may carry it.
    const [sender, receiver] = await Promise.all([
      newApp(owner),
      newApp(owner),
    ]);
    const sent = await mailboxOf(owner);
    await grantConnection(owner, sender, sent);
    await linked(sender, receiver);
    const anyone = { type: "person", id: anna.userId } as const;

    await expect(
      Promise.all([
        shareRefusal(owner, caller, anyone),
        shareRefusal(owner, revokedCaller, anyone),
        shareRefusal(owner, receiver, anyone),
      ])
    ).resolves.toStrictEqual([
      { sources: [`connection:${mailbox}`], people: [anna.userId] },
      { sources: [`connection:${mailbox}`], people: [anna.userId] },
      { sources: [`connection:${sent}`], people: [anna.userId] },
    ]);
  });

  it("fails closed for a workflow it shares with an App that doesn't exist", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const app = await newApp(owner);
    const ghost = `app_${own()}`;
    await linked(app, ghost);

    await expect(
      shareRefusal(owner, app, { type: "person", id: anna.userId })
    ).resolves.toBe("app.unreadable");
  });
});

/** Ways an App `a` comes to hold what an App `b` read, both sealed. */
const links = [
  [
    "a workflow both start",
    async (a: string, b: string) => {
      await linked(a, b);
    },
  ],
  [
    "a workflow that called both Apps before its grants were revoked",
    async (a: string, b: string) => {
      const workflow = { type: "workflow", id: `workflow_${own()}` } as const;
      await storedGrant(workflow, { type: "app", id: a }, ["call"], "FIRST");
      await storedGrant(workflow, { type: "app", id: b }, ["call"], "SECOND");
      await env.DB.prepare(
        "UPDATE permissions SET status = 'revoked' WHERE subject_type = 'workflow' AND subject_id = ?"
      )
        .bind(workflow.id)
        .run();
    },
  ],
] as const;

/** Ways an App comes to hold something that doesn't resolve, and how it is named. */
const dangling = [
  [
    "a workflow it shares with an App that doesn't exist",
    async (app: string) => {
      const ghost = `app_${own()}`;
      await linked(app, ghost);
      return `app:${ghost}`;
    },
  ],
] as const;

describe("who still passes once an App reaches another sealed", () => {
  it.each(links)(
    "limits access to the mailbox owner over %s",
    async (_name, link) => {
      const [owner, anna, ben, admin] = await Promise.all([
        personApi("builder"),
        personApi("builder"),
        personApi("builder"),
        personApi("admin"),
      ]);
      const team = await newTeam(admin, [anna, ben]);
      const [shared, unshared, callee] = await Promise.all([
        newApp(owner),
        newApp(owner),
        newApp(anna),
      ]);
      // Shared with the team before it reaches anything, as in the order
      // that can't be refused up front.
      await owner.api.apps.members.add(shared, {
        type: "team",
        id: team,
        role: "user",
      });
      const mailbox = await mailboxOf(anna);
      await grantConnection(anna, callee, mailbox);
      await link(shared, callee);
      await link(unshared, callee);

      await expect(
        Promise.all([
          shareRefusal(owner, unshared, { type: "person", id: anna.userId }),
          shareRefusal(owner, unshared, { type: "person", id: ben.userId }),
        ])
      ).resolves.toStrictEqual(["app.unreadable", "app.unreadable"]);
      // The batched admission check must follow grants in either direction.
      await expect(outcome(owner.api.apps.contents(shared))).resolves.toBe(
        "app.unreadable"
      );
      await expect(
        Promise.all(
          [anna, ben, admin, owner].map(
            async (person) => await outcome(person.api.apps.get(shared))
          )
        )
      ).resolves.toStrictEqual([
        "ok",
        "app.unreadable",
        "app.unreadable",
        "app.unreadable",
      ]);
    }
  );

  it.each(dangling)(
    "withholds unresolved sources from every reader over %s",
    async (_name, reach) => {
      const [owner, anna, admin] = await Promise.all([
        personApi("builder"),
        personApi("builder"),
        personApi("admin"),
      ]);
      const team = await newTeam(admin, [anna]);
      const [shared, unshared] = await Promise.all([
        newApp(owner),
        newApp(owner),
      ]);
      await owner.api.apps.members.add(shared, {
        type: "team",
        id: team,
        role: "user",
      });
      await reach(shared);
      await reach(unshared);

      await expect(
        Promise.all(
          [anna, admin, owner].map(
            async (person) => await outcome(person.api.apps.get(shared))
          )
        )
      ).resolves.toStrictEqual([
        "app.unreadable",
        "app.unreadable",
        "app.unreadable",
      ]);
      await expect(
        shareRefusal(owner, unshared, { type: "person", id: anna.userId })
      ).resolves.toBe("app.unreadable");
    }
  );
});

describe("how far sharing follows Apps reaching each other", () => {
  it("follows a chain of Apps down to the mailbox, and a cycle without end", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const [a, b, c, x, y] = await Promise.all([
      newApp(owner),
      newApp(owner),
      newApp(owner),
      newApp(owner),
      newApp(owner),
    ]);
    const mailbox = await mailboxOf(owner);
    await grantConnection(owner, c, mailbox);
    // A calls B, which calls C (the mailbox's App).
    await linked(a, b);
    await linked(b, c);
    // And X and Y call each other, X's data from Y's mailbox.
    const other = await mailboxOf(owner);
    await grantConnection(owner, y, other);
    await linked(x, y);
    await linked(y, x);
    const anyone = { type: "person", id: anna.userId } as const;

    await expect(
      Promise.all([
        shareRefusal(owner, a, anyone),
        shareRefusal(owner, x, anyone),
      ])
    ).resolves.toStrictEqual([
      { sources: [`connection:${mailbox}`], people: [anna.userId] },
      { sources: [`connection:${other}`], people: [anna.userId] },
    ]);
  });

  it("follows what a third App holds through an App both share workflows with", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const [writer, middle, caller] = await Promise.all([
      newApp(owner),
      newApp(owner),
      newApp(owner),
    ]);
    const mailbox = await mailboxOf(owner);
    await grantConnection(owner, writer, mailbox);
    // The writer and the caller each share a workflow with middle.
    await linked(writer, middle);
    await linked(caller, middle);
    const anyone = { type: "person", id: anna.userId } as const;

    await expect(
      Promise.all([
        shareRefusal(owner, middle, anyone),
        shareRefusal(owner, caller, anyone),
      ])
    ).resolves.toStrictEqual([
      { sources: [`connection:${mailbox}`], people: [anna.userId] },
      { sources: [`connection:${mailbox}`], people: [anna.userId] },
    ]);
  });

  it("fails closed past the depth it follows, instead of walking on", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const chain = await Promise.all(
      Array.from({ length: 40 }, async () => await newApp(owner))
    );
    await grantConnection(owner, chain.at(-1) ?? "", await mailboxOf(owner));
    for (const [at, from] of chain.entries()) {
      const to = chain[at + 1];
      if (to !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await linked(from, to);
      }
    }

    await expect(
      shareRefusal(owner, chain[0] ?? "", { type: "person", id: anna.userId })
    ).resolves.toBe("app.unreadable");
  });

  it("withholds data past the graph limit from owners even before a team grant", async () => {
    const [owner, admin] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
    ]);
    const chain = await Promise.all(
      Array.from({ length: 40 }, async () => await newApp(owner))
    );
    for (const [at, from] of chain.entries()) {
      const to = chain[at + 1];
      if (to !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await linked(from, to);
      }
    }
    const opened = async () =>
      await owner.api.apps
        .get(chain[0] ?? "")
        .then(() => "opened")
        .catch(
          (error: unknown) => z.object({ code: z.string() }).parse(error).code
        );
    // Unresolved connections alone can make the App private.
    const before = await opened();
    // A grant at the far end names a team, the owner's own: what the walk
    // can't place is closed, to them too (GRA-1842).
    const team = await newTeam(admin, [owner]);
    await env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, granted_by, granted_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', 'TEAM_BRAIN', 'active', 'test', 0, 'test', 0, ?)"
    )
      .bind(crypto.randomUUID(), chain.at(-1) ?? "", JSON.stringify([team]))
      .run();
    expect({ before, after: await opened() }).toStrictEqual({
      before: "app.unreadable",
      after: "app.unreadable",
    });
  });
});

describe("sharing an App granted an independent workflow", () => {
  it("is refused when the workflow it starts or follows read a mailbox, and only the mailbox owner can open it", async () => {
    const [owner, anna, ben, admin] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("builder"),
      personApi("admin"),
    ]);
    const team = await newTeam(admin, [anna, ben]);
    const [starter, follower] = await Promise.all([
      newApp(owner),
      newApp(owner),
    ]);
    // Shared with the team before it reaches anything, as in the order
    // that can't be refused up front.
    await owner.api.apps.members.add(starter, {
      type: "team",
      id: team,
      role: "user",
    });
    const mailbox = await mailboxOf(anna);
    const workflow = `workflow_${own()}`;
    await grantRow("workflow", workflow, "connection", mailbox);
    await grantRow("app", starter, "workflow", workflow, ["start"]);
    await grantRow("app", follower, "workflow", workflow, ["read"]);

    await expect(
      Promise.all([
        shareRefusal(owner, starter, { type: "person", id: ben.userId }),
        shareRefusal(owner, follower, { type: "person", id: ben.userId }),
        shareRefusal(owner, starter, { type: "person", id: anna.userId }),
      ])
    ).resolves.toStrictEqual([
      "app.unreadable",
      "app.unreadable",
      "app.unreadable",
    ]);
    await expect(
      Promise.all(
        [anna, ben, admin, owner].map(
          async (person) => await outcome(person.api.apps.get(starter))
        )
      )
    ).resolves.toStrictEqual([
      "ok",
      "app.unreadable",
      "app.unreadable",
      "app.unreadable",
    ]);
  });
});

describe("sharing an App a trigger's workflow feeds", () => {
  it("is refused for someone who can't read the mailbox a connector trigger hears, when its workflow calls the App; an email address's trigger limits nobody", async () => {
    const [owner, anna, ben] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("builder"),
    ]);
    const [heard, mailed] = await Promise.all([newApp(owner), newApp(owner)]);
    // A connector trigger on Anna's mailbox starts a workflow that calls
    // `heard`: only the trigger holds a grant on the mailbox.
    const mailbox = await mailboxOf(anna);
    const onMail = `workflow_${own()}`;
    const hearing = await storedTrigger("connector");
    await storedGrant(
      { type: "trigger", id: hearing },
      { type: "connection", id: mailbox },
      ["mail.received"],
      "TRIGGER_EVENTS"
    );
    await storedGrant(
      { type: "trigger", id: hearing },
      { type: "workflow", id: onMail },
      ["start"],
      "TRIGGER_START"
    );
    await storedGrant(
      { type: "workflow", id: onMail },
      { type: "app", id: heard },
      ["call"],
      "NOTES"
    );
    // Mail to an email trigger's address, which its builder hands out,
    // starts a workflow that calls `mailed`.
    const { workflow: intake } = await triggerFed(
      await directPerson("admin"),
      "email"
    );
    await storedGrant(
      { type: "workflow", id: intake },
      { type: "app", id: mailed },
      ["call"],
      "NOTES"
    );

    await expect(
      Promise.all([
        shareRefusal(owner, heard, { type: "person", id: ben.userId }),
        shareRefusal(owner, heard, { type: "person", id: anna.userId }),
        shareRefusal(owner, mailed, { type: "person", id: ben.userId }),
      ])
    ).resolves.toStrictEqual(["app.unreadable", "app.unreadable", "ok"]);
  });
});

describe("workflow results checked together", () => {
  it.each(["depth", "width"] as const)(
    "keeps the %s limit for each run even when another starts in its graph",
    async (limit) => {
      const root = "workflow_root";
      const next = "workflow_middle";
      const account = await personApi("builder");
      const count = limit === "depth" ? sourceWalkDepth : 501;
      const ids = [
        root,
        next,
        ...Array.from({ length: count - 1 }, () => `workflow_${own()}`),
      ];
      await env.DB.batch(
        ids
          .slice(1)
          .map((id, i) =>
            grantStatement(
              "workflow",
              limit === "depth" ? (ids[i] ?? root) : root,
              "workflow",
              id,
              ["read"]
            )
          )
      );
      const first = { workflowId: root, app: null };
      const second = { workflowId: next, app: null };
      await expect(
        mayReadWorkflowData(env, root, account.userId)
      ).resolves.toBeFalsy();
      await expect(
        runsWithReadableSources(env, account.userId, [first, second])
      ).resolves.toStrictEqual([second]);
    }
  );
});

/** Workflows enough that two Apps' together pass the walk's cap, one's alone don't. */
const workflowsEach = 300;

describe("deciding many Apps at once past the walk's cap", () => {
  it("still shows each App that passes on its own, and hides the one that doesn't", async () => {
    const [owner, anna] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    const mail = await appConnection([], ["mail.send"], {
      audience: "everyone",
    });
    const shared = await Promise.all(
      Array.from({ length: 3 }, async () => await newApp(owner))
    );
    const mailbox = await mailboxOf(owner);
    const grants: string[] = [];
    for (const [index, app] of shared.entries()) {
      // Shared before it reaches anything, as in the order that can't be
      // refused up front.
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      await owner.api.apps.members.add(app, {
        type: "person",
        id: anna.userId,
        role: "user",
      });
      // Each shared App calls an App of the owner's that follows many
      // workflows of its own: wide, but nothing Anna can't read.
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const wide = await newApp(owner);
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      await linked(app, wide);
      const workflows = Array.from(
        { length: workflowsEach },
        () => `workflow_${own()}`
      );
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      await env.DB.batch(
        workflows.map((workflow) =>
          grantStatement("app", wide, "workflow", workflow, ["read"])
        )
      );
      // But the last one's first workflow read the owner's mailbox.
      if (index === shared.length - 1) {
        // oxlint-disable-next-line no-await-in-loop -- one App at a time
        await grantRow("workflow", workflows[0] ?? "", "connection", mailbox);
      }
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const grant = await storedGrant(
        { type: "app", id: app },
        { type: "connection", id: mail.id },
        ["mail.list"],
        "MAIL"
      );
      grants.push(grant);
    }

    const all = await anna.api.permissions.list();
    const listed = all
      .filter(
        ({ subject }) =>
          subject.type === "app" && shared.includes(subject.appId)
      )
      .map(({ id }) => id);
    expect(new Set(listed)).toStrictEqual(new Set(grants.slice(0, -1)));
  });
});

/** Apps shared at once that all reach one graph wider than the walk's cap. */
const hubApps = 40;
/** Workflows the App they all call follows: past the cap on its own. */
const hubWorkflows = 600;
/**
 * Queries deciding them all may take: a walk again for each, querying the
 * same graph, would take over a dozen apiece.
 */
const maxQueries = 30;

/** `env`, counting the statements prepared on its core database. */
const countingEnv = (): { counted: Env; queries: () => number } => {
  let prepared = 0;
  const db: D1Database = {
    prepare: (query) => {
      prepared += 1;
      return env.DB.prepare(query);
    },
    batch: async (statements) => await env.DB.batch(statements),
    exec: async (query) => await env.DB.exec(query),
    withSession: (constraint) => env.DB.withSession(constraint),
    // oxlint-disable-next-line typescript/no-deprecated -- the type still declares it; nothing calls it
    dump: async () => await Promise.reject(new Error("Not counted")),
  };
  return { counted: { ...env, DB: db }, queries: () => prepared };
};

describe("deciding many Apps that reach one wide graph", () => {
  it("queries each part of the graph once, however many Apps reach it, and still decides each App", async () => {
    const owner = await personApi("builder");
    const [hub, medium, wide, small] = await Promise.all([
      newApp(owner),
      newApp(owner),
      newApp(owner),
      newApp(owner),
    ]);
    const bound = await Promise.all(
      Array.from({ length: hubApps }, async () => await newApp(owner))
    );
    // Every one of `bound` calls `hub`, which follows more workflows than
    // the walk follows: none of them passes, alone or together.
    await Promise.all(
      bound.map(async (app) => {
        await linked(app, hub);
      })
    );
    await env.DB.batch(
      Array.from({ length: hubWorkflows }, () =>
        grantStatement("app", hub, "workflow", `workflow_${own()}`, ["read"])
      )
    );
    // `medium` calls an App following fewer: it passes on its own, once
    // the batch has tripped the cap. `small` reaches nothing.
    await linked(medium, wide);
    await env.DB.batch(
      Array.from({ length: workflowsEach }, () =>
        grantStatement("app", wide, "workflow", `workflow_${own()}`, ["read"])
      )
    );
    const asked = [medium, small, ...bound].map((id) => appIdSchema.parse(id));
    const { counted, queries } = countingEnv();

    const sources = await sourcesOfApps(counted, asked);

    expect(
      Object.fromEntries(
        asked.map((app) => [app, sources.get(app)?.unresolved])
      )
    ).toStrictEqual({
      [medium]: [],
      [small]: [],
      ...Object.fromEntries(bound.map((app) => [app, ["app:*"]])),
    });
    expect(queries()).toBeLessThanOrEqual(maxQueries);
  });
});
