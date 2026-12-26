import {
  adminSnapshotPath,
  adminSnapshotSchema,
} from "@grasp-os/shared/admin-snapshot";
import { appRequestsListed } from "@grasp-os/shared/connect";
import { participationNotice } from "@grasp-os/shared/interview-links";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import { onboardingSummaryPurpose } from "@grasp-os/shared/onboarding-summary";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { clockPeriods } from "@grasp-os/workerflow/clock";
import type { ClockTaskState } from "@grasp-os/workerflow/clock";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { adminSummaryOf } from "../src/admin-summary.ts";
import { clock } from "../src/clock-start.ts";
import worker from "../src/index.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  ask,
  askAsConsole,
  bodyAt,
  signatureOf,
  staffEmail,
} from "./admin-snapshot-read.ts";
import { consentCode, tokensFor } from "./connect-providers.ts";
import { failingAuditLog } from "./failing-audit-log.ts";
import {
  backFromProvider,
  connectHubspot,
  connectingAdmin,
  crmWorkflow,
} from "./hubspot-workflow.ts";
import { mockIdp } from "./idp.ts";
import { signedInAs } from "./interview-link.ts";
import { linearFoundOrigin } from "./linear-service.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  coreOrigin,
  keepStaffOut,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { adminCallSecret, connectDb } from "./test-env.ts";

// Grasp's admin's read of a client (src/admin-snapshot.ts): only Grasp's
// staff, through the admin, read it, and what they read has no word
// anyone said in it. The ways it can fail, tried first:
//
// - Anyone but the admin reading it: unsigned, signed with a made-up
//   signature, with the admin's key for another client or for another
//   purpose, sent long ago, too large, malformed, or not through the
//   router.
// - Someone who holds a credential of this client but not the admin's
//   key: a member's session, the company's admin's, a Grasp staff
//   session, or one signed in for their interview.
// - A read the company can't see in its audit log, or one served when the
//   log can't take it.
// - What someone said in their interview reaching the admin.
// - Grasp reading on while the company's admins keep its staff out.

const idp = mockIdp();

/** Words nobody else uses, to look for where they must not be. */
const sentinel = "Periwinkle abacus under the harbour bridge";

/** What the lead said: their words, and facts Stephen wrote from them. */
const progress = (): InterviewProgress => ({
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What does your team do all week?" },
    { from: "person", text: sentinel, typed: true },
  ],
  facts: [
    // Shared with the team as how they work; the next only counted anonymously.
    { id: "f1", tag: "step", text: sentinel, record: sentinel, share: "team" },
    { id: "f2", tag: "wait", text: `${sentinel}, twice`, record: "x" },
    {
      id: "f3",
      tag: "system",
      text: "Their own sheet",
      record: "y",
      out: true,
      share: "team",
    },
    // Only used to know whom to ask: never shared, whatever it says.
    { id: "f4", tag: "who", text: "Sam does it", record: "z", share: "team" },
  ],
  phase: "steps",
  wants: "answer",
  startedAt: Date.now(),
  confirmed: 1,
  adding: false,
  addedAt: 0,
  rating: 4,
});

/**
 * An onboarding running since yesterday: Sales, led by Lea, whose link is
 * out and who is talking now; Sam, whose link waits for her. Some AI used.
 */
const running = async () => {
  const store = onboardingStore(env);
  const id = unique();
  const ids = { lea: `lea-${id}`, sam: `sam-${id}` };
  const roster: Roster = {
    teams: [
      { id: "sales", name: "Sales", lead: ids.lea, does: "", off: false },
    ],
    people: [
      {
        id: ids.lea,
        name: "Lea Lund",
        email: "lea@acme.test",
        team: "sales",
        title: "Head of Sales",
        away: false,
      },
      {
        id: ids.sam,
        name: "Sam Berg",
        email: "",
        team: "sales",
        title: "",
        away: false,
      },
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await store.savePlan(
    { start: yesterday.toISOString().slice(0, 10), days: 14 },
    by
  );
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  // Opened as Lea's account, signed in as the address her interview went to.
  const account = "lea's account";
  await store.openInterview({ account, address: "lea@acme.test" });
  // She takes part before anything she says is kept, as her page has her.
  await store.participate(account, participationNotice.version);
  await store.saveInterview(account, 0, progress());
  await store.meter({
    purpose: "interviews",
    model: `claude-opus-${id}`,
    tokensIn: 1200,
    tokensCached: 300,
    tokensOut: 400,
  });
  // A model of its own, as the store's usage adds up over this file's tests.
  return { ids, model: `claude-opus-${id}` };
};

/** The snapshot reads `events` recorded. */
const snapshotReads = <T extends { action: string }>(events: T[]): T[] =>
  events.filter(({ action }) => action === "admin.snapshot.read");

/** A task of connect's clock that failed `failures` times in a row. */
const failedTask = (name: string, failures: number): ClockTaskState => ({
  name,
  dueAt: Date.now() + clockPeriods.day,
  runs: failures,
  outcome: "failed",
  failures,
  runningSince: null,
});

/** The test's environment, connect's clock answering with `clockTasks`. */
const connectWith = (clockTasks: () => Promise<ClockTaskState[]>): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, name): unknown =>
      name === "clockTasks" ? clockTasks : Reflect.get(target, name),
  }),
});

/** The background jobs `asked` says don't do their work. */
const failingJobsIn = async (asked: Env) => {
  const response = await askAsConsole(asked);
  return adminSnapshotSchema.parse(await response.json()).failingJobs;
};

describe("who reads the admin snapshot", () => {
  it("refuses anyone but the console: unsigned, signed otherwise, sent long ago, too large, malformed, or no request at all", async () => {
    await running();
    const fresh = bodyAt();
    const old = bodyAt(new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const large = JSON.stringify({
      sentAt: new Date().toISOString(),
      staff: { email: staffEmail },
      pad: "x".repeat(2048),
    });
    const noStaff = JSON.stringify({ sentAt: new Date().toISOString() });
    const notEmail = bodyAt(undefined, "not an email");
    const statuses: number[] = [];
    const events = await auditedDuring(async () => {
      const [
        otherCompanySignature,
        onboardingSummarySignature,
        oldSignature,
        largeSignature,
        noStaffSignature,
        notEmailSignature,
        freshSignature,
      ] = await Promise.all([
        signatureOf(fresh, "another-client-auth-secret"),
        signatureOf(fresh, adminCallSecret(), onboardingSummaryPurpose),
        signatureOf(old),
        signatureOf(large),
        signatureOf(noStaff),
        signatureOf(notEmail),
        signatureOf(fresh),
      ]);
      const responses = await Promise.all([
        ask(fresh),
        ask(fresh, { signature: "0".repeat(64) }),
        ask(fresh, { signature: "not hex" }),
        // The admin's key for another client: another auth secret.
        ask(fresh, {
          signature: otherCompanySignature,
        }),
        // The admin's key for the onboarding summary signs nothing here.
        ask(fresh, {
          signature: onboardingSummarySignature,
        }),
        ask(old, { signature: oldSignature }),
        ask(large, { signature: largeSignature }),
        ask(noStaff, { signature: noStaffSignature }),
        ask(notEmail, { signature: notEmailSignature }),
        ask(fresh, { signature: freshSignature, method: "GET" }),
      ]);
      statuses.push(...responses.map(({ status }) => status));
      await Promise.all(responses.map(async (each) => await each.text()));
    });
    expect({ statuses, reads: snapshotReads(events) }).toStrictEqual({
      statuses: [401, 401, 401, 401, 401, 403, 403, 403, 403, 404],
      reads: [],
    });
  });

  it("refuses the console's own signed request when it didn't come through the router", async () => {
    const body = bodyAt();
    const response = await worker.fetch(
      new Request(`${coreOrigin}${adminSnapshotPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [platformUpdateSignatureHeader]: await signatureOf(body),
        },
        body,
      }),
      env,
      createExecutionContext()
    );
    const text = await response.text();
    expect({
      status: response.status,
      named: text.includes("Lea"),
    }).toStrictEqual({
      status: 403,
      named: false,
    });
  });

  it("gives a member, the company's admin, a Grasp staff session and someone signed in for their interview nothing", async () => {
    await running();
    const member = await signedInWithRole(idp, "user");
    const admin = await signedInWithRole(idp, "admin");
    const staff = await signedIn(idp, "grasp-staff", staffPerson());
    // Lea, signed in with the company's sign-in as the address her
    // interview went to.
    const lea = await signedInAs("lea@acme.test");
    const fresh = bodyAt();
    const responses: Response[] = [];
    const events = await auditedDuring(async () => {
      responses.push(
        ...(await Promise.all([
          ask(fresh, { cookie: member.session }),
          ask(fresh, { cookie: admin.session }),
          ask(fresh, { cookie: staff }),
          ask(fresh, { cookie: lea }),
        ]))
      );
    });
    const texts = await Promise.all(
      responses.map(async (each) => await each.text())
    );
    expect({
      statuses: responses.map(({ status }) => status),
      named: texts.some((text) => text.includes("Lea Lund")),
      reads: snapshotReads(events),
    }).toStrictEqual({
      statuses: [401, 401, 401, 401],
      named: false,
      reads: [],
    });
  });
});

describe("the admin snapshot while the company keeps Grasp's staff out", () => {
  it("is refused, nobody's read on record, and answered again once it lets them in", async () => {
    await running();
    const { api: admin } = await signedInApi(idp, "admin");
    await keepStaffOut(admin);

    const responses: Response[] = [];
    const events = await auditedDuring(async () => {
      responses.push(await askAsConsole());
    });
    const [refused] = responses;
    const text = (await refused?.text()) ?? "";
    await admin.orgSettings.updateStaffAccess({ on: true });
    const again = await askAsConsole();
    await again.text();

    expect({
      status: refused?.status,
      named: text.includes("Lea"),
      reads: snapshotReads(events),
      again: again.status,
    }).toStrictEqual({ status: 403, named: false, reads: [], again: 200 });
  });
});

describe("the admin snapshot", () => {
  it("gives the console the company, its people, where each link stands and every interview in numbers, with nothing anyone said", async () => {
    const { ids, model } = await running();
    const { userId } = await signedInWithRole(idp, "admin");

    const response = await askAsConsole();
    const text = await response.text();
    const snapshot = adminSnapshotSchema.parse(JSON.parse(text));

    const today = new Date().toISOString().slice(0, 10);
    expect({
      status: response.status,
      cache: response.headers.get("cache-control"),
      people: snapshot.roster?.people.map(({ id, name }) => [id, name]),
      links: snapshot.links.map(({ person, state }) => [person, state]),
      interviews: snapshot.interviews
        .filter(({ person }) => person === ids.lea)
        .map(({ startedAt, updatedAt, ...rest }) => ({
          ...rest,
          started: startedAt !== null,
          updated: updatedAt.slice(0, 10),
        })),
      agreed: snapshot.agreed,
      member: snapshot.members.some((one) => one.userId === userId),
      usage: snapshot.usage.find(({ day }) => day === today)?.use.interviews?.[
        model
      ],
      unknown: [snapshot.contacts, snapshot.contract],
      works: snapshot.works.works,
    }).toStrictEqual({
      status: 200,
      cache: "no-store",
      people: [
        [ids.lea, "Lea Lund"],
        [ids.sam, "Sam Berg"],
      ],
      // Sam's link waits for Lea, who is talking now.
      links: [
        [ids.lea, "progress"],
        [ids.sam, "waiting"],
      ],
      interviews: [
        {
          person: ids.lea,
          kind: "lead",
          completedAt: null,
          agreed: false,
          phase: "steps",
          stoppedAt: "steps",
          minutes: 0,
          facts: 3,
          out: 1,
          confirmed: 1,
          // Of the three kept in, one shared as how the team works: no word of any.
          shared: 1,
          rating: 4,
          // They wrote nothing with their rating: none.
          feedback: null,
          typed: true,
          interviewer: null,
          started: true,
          updated: today,
        },
      ],
      agreed: true,
      member: true,
      usage: {
        calls: 1,
        tokensIn: 1200,
        kept: 300,
        tokensOut: 400,
        seconds: 0,
      },
      unknown: [null, null],
      // Nobody named the team's work yet.
      works: [],
    });
    expect(text).not.toContain(sentinel);
    expect(text).not.toContain("Their own sheet");
    expect(text).not.toContain("What does your team do all week?");
  });

  it("counts every interview of a large roster, page after page", async () => {
    const store = onboardingStore(env);
    const id = unique();
    // More leads than one page of interviews holds, each talking now.
    const leads = Array.from({ length: 110 }, (_, at) => `lead-${at}-${id}`);
    const roster: Roster = {
      teams: leads.map((lead, at) => ({
        id: `team-${at}`,
        name: `Team ${at}`,
        lead,
        does: "",
        off: false,
      })),
      people: leads.map((lead, at) => ({
        id: lead,
        name: `Lead ${at}`,
        email: `${lead}@acme.test`,
        team: `team-${at}`,
        title: "",
        away: false,
      })),
    };
    const by = { type: "system" } as const;
    await store.setPaused(false, by);
    await store.saveRoster(roster, by);
    await store.savePlan(
      { start: new Date().toISOString().slice(0, 10), days: 14 },
      by
    );
    await store.releaseDue();
    await Promise.all(
      leads.map(async (lead) => {
        const account = `${lead}'s account`;
        await store.openInterview({ account, address: `${lead}@acme.test` });
        await store.participate(account, participationNotice.version);
        await store.saveInterview(account, 0, progress());
      })
    );

    const response = await askAsConsole();
    const snapshot = adminSnapshotSchema.parse(await response.json());

    const counted = snapshot.interviews.filter(({ person }) =>
      leads.includes(person)
    );
    expect({
      interviews: counted.length,
      facts: [...new Set(counted.map(({ facts }) => facts))],
    }).toStrictEqual({ interviews: 110, facts: [3] });
  });

  it("puts every read in the company's audit log, by the staff member the console names", async () => {
    await running();

    const events = await auditedDuring(async () => {
      const response = await askAsConsole();
      await response.text();
    });

    expect(
      snapshotReads(events).map(({ actor, target }) => ({ actor, target }))
    ).toStrictEqual([
      {
        actor: { type: "staff", userId: staffEmail, via: "console" },
        target: { type: "organization", id: "organization" },
      },
    ]);
  });

  it("answers nothing when the audit log can't take the read", async () => {
    await running();

    // The failed request is logged as an error: that's what it is.
    const logged = vi.spyOn(console, "error").mockReturnValue();
    const response = await askAsConsole({
      ...env,
      AUDIT_LOG: failingAuditLog(),
    });
    const text = await response.text();
    const errors = JSON.stringify(logged.mock.calls, (_key, value: unknown) =>
      value instanceof Error ? value.message : value
    );
    logged.mockRestore();

    expect({
      status: response.status,
      named: text.includes("Lea"),
      // It failed for the audit log, and nothing else.
      audit: errors.includes("Unavailable"),
    }).toStrictEqual({
      status: 500,
      named: false,
      audit: true,
    });
  });

  it("says when the kickoff came in and how much of it is known, and nothing it said", async () => {
    await running();
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const saved = await store.saveKickoff(
      {
        transcript: `${sentinel}. We sell boats.`,
        fileName: `${sentinel}.vtt`,
        reading: {
          fields: {
            business: { text: sentinel, quote: sentinel },
            goals: { text: "Fewer handovers", quote: sentinel },
          },
          ask: { pain: `${sentinel}?` },
          teams: [{ name: "Boatyard", does: sentinel }],
        },
      },
      by,
      await onboardingStore(env).purgeMark()
    );
    await store.answerKickoff("pain", sentinel, by);

    const response = await askAsConsole();
    const text = await response.text();
    const snapshot = adminSnapshotSchema.parse(JSON.parse(text));

    expect({
      status: response.status,
      kickoff: snapshot.kickoff,
    }).toStrictEqual({
      status: 200,
      // Business and goals from the reading, pain from the answer: 3 of 10.
      kickoff: { at: saved.transcript?.at, known: 0.3 },
    });
    expect(text).not.toContain(sentinel);
    // The teams it named are words Stephen has to know: the one thing of
    // it the admin sees, as the setup staff steer from there.
    expect(snapshot.setup.suggested.terms).toStrictEqual(["Boatyard"]);
  });
});

/** The snapshot as the admin reads it, and its text as it came. */
const snapshotNow = async () => {
  const response = await askAsConsole();
  const text = await response.text();
  return { text, snapshot: adminSnapshotSchema.parse(JSON.parse(text)) };
};

describe("what the snapshot says the company connected and still needs", () => {
  it("names a workflow bound to an app that isn't connected any more, and one binding no connection serves yet", async () => {
    const by = await connectingAdmin(idp);
    const { id: hubspot, connector } = await connectHubspot(by);
    const workflow = await crmWorkflow(by, hubspot);

    const connected = await snapshotNow();
    await by.connections.disconnect(hubspot);
    const disconnected = await snapshotNow();

    const needsOf = ({ snapshot }: typeof connected) =>
      snapshot.integrations?.needed.filter(
        (need) => need.workflow.id === workflow.id
      );
    expect({
      connected: needsOf(connected),
      disconnected: needsOf(disconnected),
    }).toStrictEqual({
      // Connected, HubSpot serves `crm`; nothing is approved for `mail`.
      connected: [
        {
          workflow: { id: workflow.id, name: workflow.name },
          alias: "mail",
          app: null,
          state: "unbound",
        },
      ],
      disconnected: [
        {
          workflow: { id: workflow.id, name: workflow.name },
          alias: "crm",
          app: { source: "connector", provider: connector },
          state: "missing",
        },
        {
          workflow: { id: workflow.id, name: workflow.name },
          alias: "mail",
          app: null,
          state: "unbound",
        },
      ],
    });
  });

  it("says what the company connected, its people's own counted by app, and carries no token, server URL or account of theirs", async () => {
    const by = await connectingAdmin(idp);
    const { id: hubspot, connector } = await connectHubspot(by);
    // Anna connects her own mailbox.
    const anna = await signedInWithRole(idp, "user");
    const { core } = await openRpc(anna.session);
    const annas = core.authenticate().connections;
    const account = String(anna.person.oid);
    const { url } = await annas.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/connectors",
    });
    const authorization = new URL(url);
    await backFromProvider(anna.session, {
      code: consentCode(authorization, acmeTenant, account),
      state: authorization.searchParams.get("state") ?? "",
    });
    // What connect holds of HubSpot: its account at its server.
    const hubspotAccount = `account-${crypto.randomUUID()}`;
    await connectDb()
      .prepare("UPDATE connections SET account_id = ? WHERE id = ?")
      .bind(hubspotAccount, hubspot)
      .run();

    const { text, snapshot } = await snapshotNow();

    const { connectedAt, ...hubspotRow } =
      snapshot.integrations?.connected.find(
        ({ provider }) => provider === connector
      ) ?? {};
    // Who connected it is named only while they are a member.
    const admin = await signedInApi(idp, "admin");
    await admin.api.members.remove(by.identity.userId);
    const afterwards = await snapshotNow();
    const listed = await admin.api.connections.list();

    expect({
      gone: {
        snapshot: afterwards.snapshot.integrations?.connected.find(
          ({ provider }) => provider === connector
        )?.connectedBy,
        list: listed.find(({ id }) => id === hubspot)?.connectedByName,
      },
      hubspot: hubspotRow,
      connectedToday: connectedAt?.slice(0, 10),
      microsoft: snapshot.integrations?.personal.some(
        ({ provider, people }) => provider === "microsoft" && people > 0
      ),
    }).toStrictEqual({
      gone: { snapshot: null, list: null },
      hubspot: {
        source: "connector",
        provider: connector,
        state: "works",
        hidden: false,
        connectedBy: by.identity.name,
        account: null,
      },
      connectedToday: new Date().toISOString().slice(0, 10),
      microsoft: true,
    });
    const secrets = [
      // Anna's tokens, her account and her address.
      ...tokensFor(account),
      account,
      `${account}@acme.test`,
      // What HubSpot's server knows its connection by, and where it is.
      hubspotAccount,
      "company-app.example",
      "https://",
    ];
    expect(secrets.filter((secret) => text.includes(secret))).toStrictEqual([]);
  });
});

describe("what the snapshot says the company asked Grasp to add", () => {
  it("names each app asked for and when, never why, its link or who asked", async () => {
    const { api } = await signedInApi(idp, "user");
    const name = `Exact Online ${unique()}`;
    const why = `${sentinel}: book the invoices the mailbox gets`;
    const link = `https://exact.example/${unique()}`;
    const request = await api.connections.requestApp({ name, why, url: link });

    const { text, snapshot } = await snapshotNow();

    expect({
      asked: snapshot.asked.filter((app) => app.id === request.id),
      // Who asked is in the entry neither: the members are listed apart.
      leaks: [why, sentinel, link].filter((secret) => text.includes(secret)),
    }).toStrictEqual({
      asked: [{ id: request.id, name, askedAt: request.requestedAt }],
      leaks: [],
    });
  });

  it("lists the latest once there are more than it lists, and its summary counts them all", async () => {
    const { api } = await signedInApi(idp, "user");
    // As many as are listed, all asked for before the one that follows.
    await env.DB.prepare(
      `INSERT INTO app_requests (id, name, name_key, requested_by, requested_at)
       SELECT 'old-' || value, 'Old ' || value, 'old ' || value, 'someone', value
       FROM json_each(?)`
    )
      .bind(
        JSON.stringify(
          Array.from({ length: appRequestsListed }, (_, index) => index + 1)
        )
      )
      .run();
    const request = await api.connections.requestApp({
      name: `Latest ${unique()}`,
      why: "Asked last",
    });

    const { snapshot } = await snapshotNow();
    const summary = await adminSummaryOf(env, new Date());

    expect({
      listed: snapshot.asked.length,
      last: snapshot.asked.at(-1)?.id,
      all: (summary.asked ?? 0) > appRequestsListed,
    }).toStrictEqual({
      listed: appRequestsListed,
      last: request.id,
      all: true,
    });
  });
});

let found: Promise<{ id: string; name: string; address: string }> | undefined;

/**
 * The server at {@link linearFoundOrigin} as a connector, added once a file
 * by `admin` (connect refuses its URL again): its ID, name and address.
 */
const foundServer = async (admin: Awaited<ReturnType<typeof signedInApi>>) => {
  found ??= (async () => {
    const name = `Issues ${unique()}`;
    const address = `${linearFoundOrigin}/mcp`;
    const { id } = await admin.api.connections.addConnector({
      name,
      url: address,
      auth: { kind: "oauth" },
    });
    return { id, name, address };
  })();
  return await found;
};

/**
 * What `api`'s catalog says of suggesting connector `id`: when it was
 * suggested and the address it sends, each only where the entry has it.
 */
const suggestionIn = async (
  api: Awaited<ReturnType<typeof signedInApi>>["api"],
  id: string
) => {
  const { entries } = await api.connections.catalog();
  const entry = entries.find((each) => each.id === id);
  if (entry === undefined) {
    return "unlisted";
  }
  return {
    ...(Object.hasOwn(entry, "suggestedAt") && {
      suggestedAt: entry.suggestedAt,
    }),
    ...(Object.hasOwn(entry, "address") && { address: entry.address }),
  };
};

describe("what the snapshot says the company suggested to Grasp's catalog", () => {
  it("names each server an admin suggested by its name, address and when alone, nothing before or once withdrawn, and offers it only to an admin of a core Grasp's admin reads", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { id, name, address } = await foundServer(admin);
    // The same admin on a core Grasp's admin can't call: on its own premises.
    const { core } = await openRpc(admin.session, {
      coreEnv: { ...env, ADMIN_CALL_SECRET: "" },
    });
    const onPremises = core.authenticate();
    const before = await snapshotNow();

    const refused: Record<string, string> = {};
    const events = await auditedDuring(async () => {
      refused.member = await outcome(
        member.api.connections.setSuggested(id, true)
      );
      refused.memberWithdraws = await outcome(
        member.api.connections.setSuggested(id, false)
      );
      refused.onPremises = await outcome(
        onPremises.connections.setSuggested(id, true)
      );
      refused.notAConnector = await outcome(
        admin.api.connections.setSuggested("not a connector", true)
      );
    });
    const unsuggested = await snapshotNow();
    // What the admin's dialog shows before they suggest it.
    const shown = await suggestionIn(admin.api, id);
    const { suggestedAt } = await admin.api.connections.setSuggested(id, true);
    const suggested = await snapshotNow();
    const offered = {
      admin: await suggestionIn(admin.api, id),
      member: await suggestionIn(member.api, id),
      onPremises: await suggestionIn(onPremises, id),
    };
    await admin.api.connections.setSuggested(id, false);
    const withdrawn = await snapshotNow();

    expect({
      before: before.snapshot.suggested,
      refused,
      recorded: events
        .filter(({ action }) => action.startsWith("connector.suggest"))
        .map(({ action, detail }) => ({ action, ...detail })),
      unsuggested: unsuggested.snapshot.suggested,
      // As core sent it, before the admin's schema drops anything.
      sent: z
        .object({ suggested: z.unknown() })
        .parse(JSON.parse(suggested.text)).suggested,
      shown,
      offered,
      withdrawn: withdrawn.snapshot.suggested,
    }).toStrictEqual({
      before: [],
      refused: {
        member: "role.forbidden",
        memberWithdraws: "role.forbidden",
        onPremises: "connection.suggestions_unavailable",
        notAConnector: "connection.invalid",
      },
      recorded: [
        {
          action: "connector.suggested",
          outcome: "refused",
          reason: "role.forbidden",
        },
        {
          action: "connector.suggestion_withdrawn",
          outcome: "refused",
          reason: "role.forbidden",
        },
        {
          action: "connector.suggested",
          outcome: "refused",
          reason: "connection.suggestions_unavailable",
        },
        {
          action: "connector.suggested",
          outcome: "refused",
          reason: "connection.invalid",
        },
      ],
      unsuggested: [],
      sent: [{ name, address, suggestedAt }],
      // The very string the snapshot then carries.
      shown: { suggestedAt: null, address },
      offered: { admin: { suggestedAt, address }, member: {}, onPremises: {} },
      withdrawn: [],
    });
  });

  it("says null for the suggested servers while connect doesn't answer, and still answers the rest", async () => {
    const admin = await signedInApi(idp, "admin");
    const { id } = await foundServer(admin);
    await admin.api.connections.setSuggested(id, true);
    const down: Env = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown =>
          name === "suggestedServers"
            ? async () => await Promise.reject(new Error("Connect unavailable"))
            : Reflect.get(target, name),
      }),
    };

    const response = await askAsConsole(down);
    const snapshot = adminSnapshotSchema.parse(await response.json());

    expect({
      status: response.status,
      suggested: snapshot.suggested,
      members: snapshot.members.length > 0,
    }).toStrictEqual({ status: 200, suggested: null, members: true });
  });

  it("names the background jobs that keep failing, core's and connect's, a clock that doesn't answer, and none that work or had a bad minute", async () => {
    await runInDurableObject(clock(env), (_, state) => {
      for (const [name, failures] of [
        ["members.erasures", 6],
        ["brain.sync", 1],
      ] as const) {
        state.storage.sql.exec(
          `INSERT INTO clock_schedule (name, due_at, failures, running_since) VALUES (?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET due_at = excluded.due_at, failures = excluded.failures, running_since = excluded.running_since`,
          name,
          Date.now() + clockPeriods.day,
          failures,
          // Claimed, so an alarm meanwhile leaves them as they are.
          Date.now()
        );
      }
    });
    const both = await failingJobsIn(
      connectWith(
        async () =>
          await Promise.resolve([
            failedTask("oauth.revocations", 9),
            failedTask("oauth.flows", 2),
          ])
      )
    );
    const connectDown = await failingJobsIn(
      connectWith(
        async () => await Promise.reject(new Error("Connect unavailable"))
      )
    );

    expect({ both, connectDown }).toStrictEqual({
      both: [
        { name: "members.erasures", failures: 6 },
        { name: "oauth.revocations", failures: 9 },
      ],
      connectDown: [
        { name: "members.erasures", failures: 6 },
        { name: "connect.clock", failures: 0 },
      ],
    });
  });

  it("carries nothing of a suggested server while the company keeps Grasp's staff out", async () => {
    const admin = await signedInApi(idp, "admin");
    const { id, name } = await foundServer(admin);
    await admin.api.connections.setSuggested(id, true);
    await keepStaffOut(admin.api);

    const refused = await askAsConsole();
    const text = await refused.text();

    expect({
      status: refused.status,
      leaks: [name, linearFoundOrigin].filter((each) => text.includes(each)),
    }).toStrictEqual({ status: 403, leaks: [] });
  });
});
