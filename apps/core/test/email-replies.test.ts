import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { decode } from "@grasp-os/workerflow/codec";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { approveBinding, revokeBinding } from "../src/binding-approvals.ts";
import {
  emailReplyContract,
  emailReplyType,
  releaseContracts,
} from "../src/release-contracts.ts";
import { ensureReleaseContract } from "../src/workflow-catalog.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { trustedAuthservId } from "../src/workflows/authentication-results.ts";
import { frozenBindingsOf } from "../src/workflows/resource-authority.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { inboxesAdmitted, inboxOf } from "../src/workflows/run-inboxes.ts";
import { allEvents } from "./audit-events.ts";
import { arcSet, deliver } from "./email-triggers.ts";
import { endLiveResourceRuns } from "./json-workflow-apps.ts";
import { aroundEngine, liveStatus, runObject, woken } from "./runs.ts";
import { testInbox } from "./sign-in-config.ts";
import { unique } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Replies to a run's mail, delivered to its inbox (inbound-email.ts,
// `receiveReply`), from the threat model in run-inboxes.ts. Anyone the
// run's mail reached can reply; the ways that can fail, each closed:
//
// - a reply lost because it came before the run waited for it: the run's
//   inbox keeps it, and the wait takes it;
// - a redelivery taken as a second reply: it is the same event, by its
//   Message-ID, whatever its bytes;
// - a mail loop (an auto-reply answering the run's mail): dropped,
//   audited, never bounced;
// - a run that ended, or whose binding's approval went, taking replies:
//   dropped, audited once per run and reason, never bounced;
// - a guessed token, or one core's key no longer derives: rejected at
//   SMTP time, as an address nobody receives at, so nothing bounces later;
// - a forged From, or a forged verdict below Email Routing's: the From is
//   data, and only Email Routing's results are reported;
// - a builder taking a run's replies with an email trigger of that shape:
//   refused, and reply addresses are looked up first.
//
// Each reply goes through core's real email handler, as Email Routing
// delivers it, to a real run of a real published workflow.

const person = async (role: Role): Promise<Identity> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

/** An object value of `fields`, each required, and nothing else. */
const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/**
 * A workflow that waits out its hour (`hold:task`), then waits for a reply
 * to its mail through each of `aliases` (`replies` unless given) in turn
 * (`reply1`, `reply2` …) and returns the subject of the last one it took,
 * each binding approved.
 */
const replyWorkflow = async (aliases: readonly string[] = ["replies"]) => {
  const admin = await person("admin");
  for (const contract of releaseContracts) {
    if (contract.key === emailReplyContract) {
      // oxlint-disable-next-line no-await-in-loop -- one
      await ensureReleaseContract(env, contract, { builtin: "release" });
    }
  }
  const workflow = await createWorkflowResource(
    env,
    admin,
    `replies-${unique()}`
  );
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({}),
      returns: objectSchema({ subject: { kind: "string" } }),
      result: {
        subject: {
          $expr: `reply${aliases.length}.timedOut ? "" : reply${aliases.length}.event.data.subject`,
        },
      },
      bindings: {
        events: Object.fromEntries(
          aliases.map((alias) => [alias, { contract: emailReplyContract }])
        ),
      },
      steps: [
        { id: "hold", type: "wait", for: "1 hour" },
        ...aliases.map((alias, index) => ({
          id: `reply${index + 1}`,
          type: "waitForEvent",
          events: alias,
          eventType: emailReplyType,
          timeout: "5 minutes",
        })),
      ],
    })
  );
  const approvals: string[] = [];
  for (const alias of aliases) {
    // oxlint-disable-next-line no-await-in-loop -- approvals, in turn
    const approval = await approveBinding(
      env,
      admin,
      { type: "workflow", id: workflow.id },
      {
        alias,
        target: { kind: "event" },
        reviewed: { version: 1 },
      }
    );
    approvals.push(approval.id);
  }
  return { admin, workflow, approvals };
};

type ReplyWorkflow = Awaited<ReturnType<typeof replyWorkflow>>;

/**
 * A run of the workflow, holding its hour: the address of its first
 * inbox, and every inbox it has.
 */
const holdingRun = async ({ admin, workflow }: ReplyWorkflow) => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: admin },
    workflow.id,
    { expected: 1, args: {}, key: unique() }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  await vi.waitFor(
    async () => {
      await expect(liveStatus(runId)).resolves.toBe("waiting");
    },
    { timeout: 30_000, interval: 100 }
  );
  const inbox = await inboxOf(env, {
    runId,
    calling: { candidate: undefined },
  });
  const [address] = Object.values(inbox);
  if (address === undefined) {
    throw new Error(`Run ${runId} has no reply address`);
  }
  return { runId, address, inbox };
};

/** How the run ended, once it waited out its hour: what it returned. */
const endedRun = async ({ admin, workflow }: ReplyWorkflow, runId: string) => {
  await woken(runId, "hold:task");
  const run = await vi.waitFor(
    async () => {
      const ended = await resourceRunFor(env, admin, workflow.id, runId);
      expect(ended.endedAt).not.toBeNull();
      return ended;
    },
    { timeout: 30_000, interval: 100 }
  );
  return { status: run.status, output: run.result };
};

/** The events in run `runId`'s inbox, each whether a wait took it. */
const inboxEvents = async (runId: string) => {
  const journal = await runObject(runId).journal();
  return (journal?.events ?? []).map((event) => ({
    taken: event.consumed_by !== null,
  }));
};

const replySchema = z.object({
  source: z.string(),
  data: z.object({
    from: z.object({ name: z.string(), address: z.string() }),
    subject: z.string(),
    text: z.string(),
    stored: z.null(),
    authentication: z.unknown(),
  }),
});

/** The replies in run `runId`'s inbox: where from, and what each says. */
const repliesIn = async (runId: string) => {
  const journal = await runObject(runId).journal();
  return (journal?.events ?? []).map((event) => {
    const { source, data } = replySchema.parse(decode(event.payload));
    return {
      source,
      from: data.from.address,
      subject: data.subject,
      text: data.text.trim(),
      stored: data.stored,
      authentication: data.authentication,
    };
  });
};

/** The audit events of `action` about run `runId`, by their detail. */
const audited = async (action: string, runId: string) => {
  const events = await allEvents();
  return events
    .filter((event) => event.action === action && event.target?.id === runId)
    .map(({ detail }) => detail);
};

/** Why each reply to run `runId` was dropped, as audited. */
const dropReasons = async (runId: string) => {
  const dropped = await audited("workflow.email.reply.dropped", runId);
  return dropped.map((detail) => detail?.reason);
};

/** Today, as the audit log's days are: in UTC. */
const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * What Email Routing found of a message from Ben: all passing, SPF of its
 * envelope sender, `deliver`'s `bounces@acme.test`.
 */
const routingResults = `${trustedAuthservId}; dkim=pass header.d=acme.test header.s=s1 header.b=IRda/jbb; dmarc=pass header.from=acme.test policy.dmarc=reject; spf=pass (${trustedAuthservId}: domain of bounces@acme.test designates 2a00:1440::32e as permitted sender) smtp.mailfrom=bounces@acme.test; arc=none smtp.remote-ip=2a00:1440::32e`;

/** Email Routing's ARC set on a message from Ben, all passing. */
const routingPass = arcSet(1, routingResults);

/** Email Routing's ARC set with its DMARC pass of the From `domain`. */
const judged = (domain: string): string[] =>
  arcSet(1, `${trustedAuthservId}; dmarc=pass header.from=${domain}`);

/** A plain reply, as it goes over the wire. */
const replyMail = ({
  messageId = `${unique()}@acme.test`,
  from = "Ben <ben@acme.test>",
  subject = "Re: Your quote",
  text = "Yes, go ahead.",
  headers = routingPass,
}: {
  messageId?: string;
  /** Its From, or none at all for null. */
  from?: string | null;
  subject?: string;
  text?: string;
  headers?: string[];
} = {}): string =>
  [
    ...headers,
    `Message-ID: <${messageId}>`,
    ...(from === null ? [] : [`From: ${from}`]),
    "To: quotes@acme.test",
    `Subject: ${subject}`,
    "Date: Mon, 28 Sep 2026 08:00:00 +0000",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
    "",
  ].join("\r\n");

const autoReply = () =>
  replyMail({ headers: ["Auto-Submitted: auto-replied", ...routingPass] });

describe("replies to a run's mail", { timeout: 120_000 }, () => {
  let shared: ReplyWorkflow;

  beforeAll(async () => {
    shared = await replyWorkflow();
  });

  afterAll(endLiveResourceRuns);

  it("keeps a reply sent before the run waits for it, for the wait to take, with what Email Routing found", async () => {
    const { runId, address } = await holdingRun(shared);

    // Sent from Microsoft 365, whose own ARC set, below Email Routing's,
    // isn't the grammar's.
    const delivery = await deliver(
      address,
      replyMail({
        headers: [
          ...arcSet(2, routingResults, "pass"),
          ...arcSet(
            1,
            "mx.microsoft.com 1; spf=pass smtp.mailfrom=acme.test; dmarc=pass action=none header.from=acme.test; dkim=pass header.d=acme.test; arc=none"
          ),
        ],
      })
    );
    const before = await inboxEvents(runId);
    const run = await endedRun(shared, runId);
    const received = await audited("workflow.email.reply.received", runId);

    expect({
      delivery,
      before,
      run,
      after: await inboxEvents(runId),
      replies: await repliesIn(runId),
      // Once a day it is delivered: once, unless the day turned.
      received: [
        ...new Set(
          received.map((detail) =>
            JSON.stringify([detail?.workflow, detail?.binding])
          )
        ),
      ],
    }).toStrictEqual({
      delivery: { rejected: undefined },
      before: [{ taken: false }],
      run: { status: "completed", output: { subject: "Re: Your quote" } },
      after: [{ taken: true }],
      replies: [
        {
          source: `urn:grasp:run:${runId}:inbox:replies:email`,
          from: "ben@acme.test",
          subject: "Re: Your quote",
          text: "Yes, go ahead.",
          stored: null,
          authentication: {
            spf: { result: "pass", domain: "acme.test" },
            dkim: { result: "pass", domain: "acme.test" },
            dmarc: { result: "pass", domain: "acme.test" },
          },
        },
      ],
      received: [JSON.stringify([shared.workflow.id, "replies"])],
    });
  });

  it("keeps a forged From as the claim it is, with Email Routing's verdict, never a sender's own", async () => {
    const { runId, address } = await holdingRun(shared);
    const forged = `${trustedAuthservId}; dmarc=pass header.from=bank.test`;

    await deliver(
      address,
      replyMail({
        from: "Boss <boss@bank.test>",
        headers: [
          ...arcSet(
            2,
            `${trustedAuthservId}; dkim=pass header.d=evil.test; dmarc=fail (p=reject) header.from=bank.test; spf=pass smtp.mailfrom=x@evil.test`,
            "pass"
          ),
          ...arcSet(1, forged),
          `Authentication-Results: ${forged}`,
        ],
      }),
      { envelopeFrom: "x@evil.test" }
    );
    // A chain forged full, so no sealer may add a set on top of its own.
    await deliver(
      address,
      replyMail({
        from: "Boss <boss@bank.test>",
        headers: arcSet(50, forged, "pass"),
      }),
      { envelopeFrom: "x@evil.test" }
    );

    const replies = await repliesIn(runId);

    expect(
      replies.map(({ from, authentication }) => ({
        from,
        authentication,
      }))
    ).toStrictEqual([
      {
        from: "boss@bank.test",
        authentication: {
          spf: { result: "pass", domain: "evil.test" },
          dkim: { result: "pass", domain: "evil.test" },
          dmarc: { result: "fail", domain: "bank.test" },
        },
      },
      {
        from: "boss@bank.test",
        authentication: { spf: null, dkim: null, dmarc: null },
      },
    ]);
  });

  it("reports DMARC only when it judged the one From mailbox the run gets", async () => {
    const { runId, address } = await holdingRun(shared);
    // Each with Email Routing's own DMARC pass for acme.test, of the From
    // it judged: which one, the run can't tell, so only a message with one
    // From header holding one mailbox, the one the run gets, at that
    // domain, keeps it. A run gets that mailbox as RFC 5322's grammar
    // reads it, never as a lenient reader would mend it: a message without
    // one gives its run the envelope sender (`bounces@acme.test` unless
    // given), which SPF vouches for. By subject, each case.
    const cases: Record<
      string,
      { from: string | null; headers?: string[]; envelopeFrom?: string }
    > = {
      aligned: { from: "Ben <ben@acme.test>" },
      cased: { from: "Ben <ben@ACME.Test>" },
      // DMARC vouches for the domain: which address at it may send is the
      // domain's own policy.
      sameDomain: { from: "Boss <boss@acme.test>" },
      otherDomain: { from: "Boss <boss@bank.test>" },
      // A From above the one DMARC may have judged (verifiers read From
      // bottom up), the run getting the topmost.
      severalFrom: {
        from: "Ben <ben@acme.test>",
        headers: [...routingPass, "From: Boss <boss@acme.test>"],
      },
      // RFC 5322 4.5's obsolete `From :`, kept apart by postal-mime.
      spacedFrom: {
        from: "Ben <ben@acme.test>",
        headers: [...routingPass, "From : Boss <boss@acme.test>"],
      },
      severalMailboxes: { from: "boss@acme.test, ben@acme.test" },
      group: { from: "Team: boss@acme.test;" },
      // An empty From, which the grammar reads as no mailbox.
      unreadable: { from: "" },
      spacedOnly: {
        from: null,
        headers: [...routingPass, "From : Boss <boss@acme.test>"],
      },
      // Several `@`: which domain it names depends on who reads it.
      severalAt: {
        from: "Boss <boss@bank.test@acme.test>",
      },
      // An address the run gets cut to 256 characters, its quoted local
      // part ending, once cut, at another domain.
      cut: { from: `"${"x".repeat(245)}@bank.test tail"@acme.test` },
      // No From at all: the run gets the envelope sender, which DMARC
      // never judges.
      noFrom: { from: null },
      // Headers RFC 5322's grammar doesn't read, which a lenient reader
      // mends into one mailbox: DMARC names no one domain for them (RFC
      // 7489 6.6.1), whatever a verifier read, and the run gets no guess.
      nameLikeAddress: { from: "boss@bank.test <ben@acme.test>" },
      twoBare: { from: "ben@acme.test boss@bank.test" },
      twoAngles: { from: "<ben@acme.test> <boss@bank.test>" },
      unclosedAngle: { from: "Ben <ben@acme.test" },
      // Among them some an honest sender's software may write: specials
      // unquoted in the name, and the obsolete dotted local parts some
      // old mobile carriers gave out.
      unquotedComma: { from: "Doe, Ben <ben@acme.test>" },
      unquotedBrackets: { from: "Acme [Support] <ben@acme.test>" },
      unquotedAt: { from: "Ben @ Acme <ben@acme.test>" },
      unquotedSemicolon: { from: "Ben; Acme <ben@acme.test>" },
      unquotedBackslash: { from: String.raw`Ben \ Acme <ben@acme.test>` },
      dotEndingLocalPart: { from: "ben.@acme.test" },
      doubleDotLocalPart: { from: "ben..x@acme.test" },
      // Read as written: what looks like an address in a name or comment
      // never is the address.
      quotedNameLikeAddress: { from: '"boss@bank.test" <ben@acme.test>' },
      encodedNameLikeAddress: {
        from: "=?UTF-8?Q?boss=40bank.test?= <ben@acme.test>",
      },
      encodedNameWithComma: {
        from: "=?UTF-8?Q?M=C3=BCller=2C_Ben?= <ben@acme.test>",
      },
      utf8Name: { from: "Zoë Müller <ben@acme.test>" },
      commented: { from: "Ben (CEO) <ben(desk)@acme.test(main)>" },
      commentLikeAddress: { from: "boss@bank.test (ben@acme.test)" },
      folded: { from: "Ben\r\n <ben@acme.test>" },
      longName: { from: `"${"N".repeat(2000)}" <ben@acme.test>` },
      // A quoted local part holding an `@`: its domain is acme.test, but a
      // run reading `from` up to its first `@` would take bank.test.
      quotedLocalPart: { from: '"boss@bank.test"@acme.test' },
      trailingDot: { from: "Ben <ben@acme.test.>" },
      // An international domain, compared by its A-labels, whether the From
      // or Email Routing writes it in U-labels or A-labels. Which Email
      // Routing writes is our assumption, so both are taken.
      aLabel: {
        from: "Ben <ben@xn--bcher-kva.test>",
        headers: judged("xn--bcher-kva.test"),
      },
      uLabel: {
        from: "Ben <ben@bücher.test>",
        headers: judged("xn--bcher-kva.test"),
      },
      // In U-labels with a trailing dot: no verdict, though its A-labels
      // passed. The grammar reads no From, and with no SPF pass there is
      // no envelope sender to give instead.
      uLabelTrailingDot: {
        from: "Ben <ben@bücher.test.>",
        headers: judged("xn--bcher-kva.test"),
      },
      uLabelJudged: {
        from: "Ben <ben@bücher.test>",
        headers: judged("bücher.test"),
      },
      aLabelULabelJudged: {
        from: "Ben <ben@xn--bcher-kva.test>",
        headers: judged("bücher.test"),
      },
      // Forms IDNA's mapping turns into acme.test, which a sender may
      // write: never read as acme.test, whose pass this is.
      fullWidth: { from: "Ben <ben@\uFF41\uFF43\uFF4D\uFF45.test>" },
      kelvin: {
        from: "Ben <ben@\u212Araken.test>",
        headers: judged("kraken.test"),
      },
      // A look-alike in another script is a domain of its own: never
      // acme.test, whose pass this is.
      cyrillic: { from: "Ben <ben@\u0430cme.test>" },
      // Its owner's own pass is of its own A-labels, which is what the
      // run gets as `dmarc.domain`, never equal to acme.test, however
      // alike the From looks.
      lookalikePassedAsItsALabels: {
        from: "Ben <ben@\u0430cme.test>",
        headers: judged("xn--cme-5cd.test"),
      },
      // ß is `ss` to IDNA's transitional processing, itself to IDNA2008:
      // a domain written with it names two, so no verdict is of it.
      sharpS: {
        from: "Ben <ben@straße.test>",
        headers: judged("xn--strae-oqa.test"),
      },
      sharpSJudged: {
        from: "Ben <ben@xn--strae-oqa.test>",
        headers: judged("straße.test"),
      },
      sharpSTransitional: {
        from: "Ben <ben@straße.test>",
        headers: judged("strasse.test"),
      },
    };
    await Promise.all(
      Object.entries(cases).map(
        async ([subject, { from, headers, envelopeFrom }]) =>
          await deliver(address, replyMail({ subject, from, headers }), {
            envelopeFrom,
          })
      )
    );

    const replies = await repliesIn(runId);
    const pass = { result: "pass", domain: "acme.test" };
    const idnPass = { result: "pass", domain: "xn--bcher-kva.test" };

    expect(
      Object.fromEntries(
        replies.map(({ subject, from, authentication }) => [
          subject,
          [from, z.object({ dmarc: z.unknown() }).parse(authentication).dmarc],
        ])
      )
    ).toStrictEqual({
      aligned: ["ben@acme.test", pass],
      cased: ["ben@ACME.Test", pass],
      sameDomain: ["boss@acme.test", pass],
      otherDomain: ["boss@bank.test", null],
      severalFrom: ["bounces@acme.test", null],
      spacedFrom: ["bounces@acme.test", null],
      severalMailboxes: ["bounces@acme.test", null],
      group: ["bounces@acme.test", null],
      unreadable: ["bounces@acme.test", null],
      spacedOnly: ["bounces@acme.test", null],
      cut: [`"${"x".repeat(245)}@bank.test`, null],
      severalAt: ["bounces@acme.test", null],
      noFrom: ["bounces@acme.test", null],
      nameLikeAddress: ["bounces@acme.test", null],
      twoBare: ["bounces@acme.test", null],
      twoAngles: ["bounces@acme.test", null],
      unclosedAngle: ["bounces@acme.test", null],
      unquotedComma: ["bounces@acme.test", null],
      unquotedBrackets: ["bounces@acme.test", null],
      unquotedAt: ["bounces@acme.test", null],
      unquotedSemicolon: ["bounces@acme.test", null],
      unquotedBackslash: ["bounces@acme.test", null],
      dotEndingLocalPart: ["bounces@acme.test", null],
      doubleDotLocalPart: ["bounces@acme.test", null],
      quotedNameLikeAddress: ["ben@acme.test", pass],
      encodedNameLikeAddress: ["ben@acme.test", pass],
      encodedNameWithComma: ["ben@acme.test", pass],
      utf8Name: ["ben@acme.test", pass],
      commented: ["ben@acme.test", pass],
      commentLikeAddress: ["boss@bank.test", null],
      folded: ["ben@acme.test", pass],
      longName: ["ben@acme.test", pass],
      quotedLocalPart: ['"boss@bank.test"@acme.test', null],
      trailingDot: ["bounces@acme.test", null],
      aLabel: ["ben@xn--bcher-kva.test", idnPass],
      uLabel: ["ben@bücher.test", idnPass],
      uLabelTrailingDot: ["", null],
      uLabelJudged: ["ben@bücher.test", idnPass],
      aLabelULabelJudged: ["ben@xn--bcher-kva.test", idnPass],
      fullWidth: ["ben@\uFF41\uFF43\uFF4D\uFF45.test", null],
      kelvin: ["ben@\u212Araken.test", null],
      cyrillic: ["ben@\u0430cme.test", null],
      lookalikePassedAsItsALabels: [
        "ben@\u0430cme.test",
        { result: "pass", domain: "xn--cme-5cd.test" },
      ],
      sharpS: ["ben@straße.test", null],
      sharpSJudged: ["ben@xn--strae-oqa.test", null],
      sharpSTransitional: ["ben@straße.test", null],
    });
  });

  it("gives a run the envelope sender for a From it can't read only when Email Routing's SPF passed it", async () => {
    const { runId, address } = await holdingRun(shared);
    // Email Routing takes mail that passes SPF or DKIM, so a sender
    // signing with their own domain may name anyone as its envelope
    // sender. A From RFC 5322's grammar refuses must not let that address
    // stand in as who sent it. Each the envelope sender `ceo@bank.test`
    // but where it says, a From the grammar refuses, by subject:
    const unreadable = "Doe, X <x@evil.test>";
    const injectedEnvelope = '"x) ; spf=pass smtp.helo=h (y"@bank.test';
    const signedByEvil = `${trustedAuthservId}; dkim=pass header.d=evil.test; dmarc=fail header.from=evil.test`;
    const spfPassOf = (mailFrom: string) =>
      arcSet(1, `${signedByEvil}; spf=pass smtp.mailfrom=${mailFrom}`);
    const cases: Record<
      string,
      { from?: string | null; headers: string[]; envelopeFrom?: string }
    > = {
      // Signed by evil.test, its envelope sender failing SPF.
      forgedEnvelope: {
        headers: arcSet(
          1,
          `${signedByEvil}; spf=fail smtp.mailfrom=ceo@bank.test`
        ),
      },
      // No From at all, as forged.
      forgedNoFrom: {
        from: null,
        headers: arcSet(
          1,
          `${signedByEvil}; spf=softfail smtp.mailfrom=ceo@bank.test`
        ),
      },
      // SPF passed, but for another domain than the envelope sender's.
      otherDomain: {
        headers: arcSet(
          1,
          `${signedByEvil}; spf=pass smtp.mailfrom=bounces@evil.test`
        ),
      },
      // A pass after a fail: only the result Email Routing's is read, as
      // the run's `authentication` reports it.
      passAfterFail: {
        headers: arcSet(
          1,
          `${signedByEvil}; spf=fail smtp.mailfrom=ceo@bank.test; spf=pass smtp.mailfrom=ceo@bank.test`
        ),
      },
      // Another address at the envelope sender's domain.
      otherAddress: {
        headers: arcSet(
          1,
          `${signedByEvil}; spf=pass smtp.mailfrom=boss@bank.test`
        ),
      },
      // An envelope sender whose quoted local part closes Email Routing's
      // comment and adds a pass of its own, which takes the property
      // written after it, were that only the domain.
      injected: {
        headers: arcSet(
          1,
          `${signedByEvil}; spf=fail (${trustedAuthservId}: domain of ${injectedEnvelope} designates 192.0.2.1 as permitted sender) smtp.mailfrom=bank.test`
        ),
        envelopeFrom: injectedEnvelope,
      },
      // SPF passed the host's HELO, which says nothing of the envelope.
      heloOnly: {
        headers: arcSet(1, `${signedByEvil}; spf=pass smtp.helo=bank.test`),
      },
      // A pass the message carries itself: a plain results header, and an
      // ARC set below Email Routing's own.
      forgedResults: {
        headers: [
          ...arcSet(
            2,
            `${signedByEvil}; spf=fail smtp.mailfrom=ceo@bank.test`,
            "pass"
          ),
          ...arcSet(
            1,
            `${trustedAuthservId}; spf=pass smtp.mailfrom=ceo@bank.test`
          ),
          `Authentication-Results: ${trustedAuthservId}; spf=pass smtp.mailfrom=ceo@bank.test`,
        ],
      },
      // An honest sender whose software writes a From the grammar
      // refuses, its envelope sender passing SPF at its own domain.
      honest: { headers: routingPass, envelopeFrom: "bounces@acme.test" },
      // The same, its envelope sender in other capitals than Email
      // Routing wrote: SPF vouches for the domain, whatever the case.
      honestCased: { headers: routingPass, envelopeFrom: "Bounces@ACME.test" },
      // An international domain, by its A-labels, whichever form each
      // side writes.
      honestInternational: {
        headers: spfPassOf("bounces@xn--bcher-kva.test"),
        envelopeFrom: "bounces@bücher.test",
      },
      honestInternationalJudged: {
        headers: spfPassOf("bounces@bücher.test"),
        envelopeFrom: "bounces@xn--bcher-kva.test",
      },
      // Forms IDNA's mapping turns into bank.test, and a look-alike in
      // another script: none is the address SPF passed.
      fullWidth: {
        headers: spfPassOf("ceo@bank.test"),
        envelopeFrom: "ceo@\uFF42\uFF41\uFF4E\uFF4B.test",
      },
      cyrillic: {
        headers: spfPassOf("ceo@bank.test"),
        envelopeFrom: "ceo@b\u0430nk.test",
      },
      sharpS: {
        headers: spfPassOf("ceo@xn--strae-oqa.test"),
        envelopeFrom: "ceo@straße.test",
      },
    };
    await Promise.all(
      Object.entries(cases).map(
        async ([
          subject,
          { from = unreadable, headers, envelopeFrom = "ceo@bank.test" },
        ]) =>
          await deliver(address, replyMail({ subject, from, headers }), {
            envelopeFrom,
          })
      )
    );

    const replies = await repliesIn(runId);

    expect(
      Object.fromEntries(replies.map(({ subject, from }) => [subject, from]))
    ).toStrictEqual({
      forgedEnvelope: "",
      forgedNoFrom: "",
      passAfterFail: "",
      otherAddress: "",
      injected: "",
      otherDomain: "",
      heloOnly: "",
      forgedResults: "",
      honest: "bounces@acme.test",
      honestCased: "Bounces@ACME.test",
      honestInternational: "bounces@bücher.test",
      honestInternationalJudged: "bounces@xn--bcher-kva.test",
      fullWidth: "",
      cyrillic: "",
      sharpS: "",
    });
  });

  it("takes a reply delivered again as the one event it is, whatever its bytes or the day, audited once", async () => {
    const { runId, address } = await holdingRun(shared);
    const messageId = `${unique()}@acme.test`;

    const first = await deliver(address, replyMail({ messageId }));
    const again = await deliver(address, replyMail({ messageId }));
    // Delivered again the next day, relayed on the way.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    const relayed = await deliver(
      address,
      replyMail({
        messageId,
        headers: [
          "Received: from relay.acme.test; Mon, 28 Sep 2026 08:00:05 +0000",
          ...routingPass,
        ],
      })
    ).finally(() => {
      vi.useRealTimers();
    });
    const events = await inboxEvents(runId);
    const received = await audited("workflow.email.reply.received", runId);
    // Each delivery's audit the same event, which the log took as such.
    const { results: refused } = await env.DB.prepare(
      "SELECT id FROM audit_outbox_rejected"
    ).all();
    const anEvent: unknown = expect.any(String);

    expect({
      rejected: [first, again, relayed].map(({ rejected }) => rejected),
      events,
      received,
      refused,
    }).toStrictEqual({
      rejected: [undefined, undefined, undefined],
      events: [{ taken: false }],
      received: [
        {
          workflow: shared.workflow.id,
          binding: "replies",
          event: anEvent,
        },
      ],
      refused: [],
    });
  });

  it("drops an automatic reply, audited, never bounced", async () => {
    const { runId, address } = await holdingRun(shared);

    const before = today();
    const delivery = await deliver(
      address,
      replyMail({
        subject: "Out of office",
        headers: ["Auto-Submitted: auto-replied", ...routingPass],
      })
    );
    const days = [before, today()];
    const [dropped] = await audited("workflow.email.reply.dropped", runId);

    expect({
      delivery,
      events: await inboxEvents(runId),
      dropped,
      onItsDay: days.includes(String(dropped?.day)),
    }).toStrictEqual({
      delivery: { rejected: undefined },
      events: [],
      dropped: {
        workflow: shared.workflow.id,
        binding: "replies",
        reason: "auto_submitted",
        day: dropped?.day,
      },
      onItsDay: true,
    });
  });

  it("audits drops for each of a run's inboxes on their own", async () => {
    const own = await replyWorkflow(["quotes", "approvals"]);
    const { runId, inbox } = await holdingRun(own);

    for (const address of Object.values(inbox)) {
      // oxlint-disable-next-line no-await-in-loop -- one inbox, then the other
      await deliver(address, autoReply());
    }
    const dropped = await audited("workflow.email.reply.dropped", runId);
    const { results: rejected } = await env.DB.prepare(
      "SELECT id FROM audit_outbox_rejected"
    ).all();

    expect({
      inboxes: Object.keys(inbox).toSorted(),
      dropped: dropped.map((detail) => String(detail?.binding)).toSorted(),
      rejected,
    }).toStrictEqual({
      inboxes: ["approvals", "quotes"],
      dropped: ["approvals", "quotes"],
      rejected: [],
    });
  });

  it("drops replies to a run that ended, audited once a day however many come, never bounced, but not one it took", async () => {
    const { runId, address } = await holdingRun(shared);
    const taken = replyMail();
    await deliver(address, taken);
    await runObject(runId).terminate({ rollback: false });
    await vi.waitFor(
      async () => {
        await expect(liveStatus(runId)).resolves.toBe("terminated");
      },
      { timeout: 30_000, interval: 100 }
    );

    const before = today();
    const deliveries = [
      // Its answer lost, the reply the run took comes again.
      await deliver(address, taken),
      await deliver(address, replyMail()),
      await deliver(address, replyMail()),
    ];
    const days = new Set([before, today()]);
    const dropped = await dropReasons(runId);
    const received = await audited("workflow.email.reply.received", runId);

    expect({
      rejected: deliveries.map(({ rejected }) => rejected),
      reasons: [...new Set(dropped)],
      oncePerDay: dropped.length <= days.size,
      received: received.length,
    }).toStrictEqual({
      rejected: [undefined, undefined, undefined],
      reasons: ["run_ended"],
      oncePerDay: true,
      received: 1,
    });
  });

  it("drops a reply to a run an earlier release started, audited, as one to a run that ended", async () => {
    // A run's frozen bindings, as this release froze them: an earlier
    // release's run holds a Knowledge collection's binding beside them,
    // which this release doesn't read.
    const { runId } = await holdingRun(shared);
    const receipt = await env.DB.prepare(
      "SELECT bindings FROM workflow_start_receipts WHERE id = ?"
    )
      .bind(runId)
      .first<{ bindings: string }>();
    const bindings = receipt?.bindings ?? "[]";
    const old = crypto.randomUUID();
    const { userId } = shared.admin;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workflow_start_receipts (id, invoker_type, invoker_id, idempotency_key, workflow_resource_id, workflow_resource_version, manifest_hash, principal_id, authority_generation, input_hash, bindings, created_at) VALUES (?, 'person', ?, ?, ?, 1, 'm', ?, 1, 'h', ?, ?)"
      ).bind(
        old,
        userId,
        `key-${old}`,
        shared.workflow.id,
        userId,
        JSON.stringify([
          ...z.array(z.json()).parse(JSON.parse(bindings)),
          {
            alias: "notes",
            kind: "knowledge",
            contractId: "old/notes@1",
            fingerprint: "f",
            approval: "approval-notes",
            target: { kind: "knowledge", permissionId: "perm-old" },
          },
        ]),
        Date.now()
      ),
      env.DB.prepare(
        "INSERT INTO workflow_resource_runs (id, workflow_resource_id, version, manifest_hash, build_hash, principal_id, status, created_at) VALUES (?, ?, 1, 'm', 'b', ?, 'running', ?)"
      ).bind(old, shared.workflow.id, userId, Date.now()),
    ]);
    // Its inbox, as its start made it.
    const inboxes = await inboxesAdmitted(env, {
      runId: old,
      workflowId: shared.workflow.id,
      bindings: frozenBindingsOf(bindings).values(),
    });
    const [inbox, ...more] = inboxes(sql`1`);
    if (inbox === undefined) {
      throw new Error(`Run ${old} has no inbox to make`);
    }
    await drizzle(env.DB).batch([inbox, ...more]);
    const [address] = Object.values(
      await inboxOf(env, { runId: old, calling: { candidate: undefined } })
    );
    if (address === undefined) {
      throw new Error(`Run ${old} has no reply address`);
    }

    const delivery = await deliver(address, replyMail());

    expect({
      delivery,
      reasons: await dropReasons(old),
      received: await audited("workflow.email.reply.received", old),
    }).toStrictEqual({
      delivery: { rejected: undefined },
      reasons: ["run_ended"],
      received: [],
    });
  });

  it("fails a reply for now while the run's start isn't confirmed, and takes it when delivered again", async () => {
    const { runId, address } = await holdingRun(shared);
    const reply = replyMail();

    const refused = await aroundEngine(
      async (method, call) =>
        method === "sendEvent"
          ? await Promise.resolve("missing")
          : await call(),
      async () => {
        try {
          await deliver(address, reply);
          return "delivered";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      }
    );
    const again = await deliver(address, reply);

    expect({
      refused: refused.includes("hasn't started yet"),
      again,
      events: await inboxEvents(runId),
      dropped: await dropReasons(runId),
    }).toStrictEqual({
      refused: true,
      again: { rejected: undefined },
      events: [{ taken: false }],
      dropped: [],
    });
  });

  it("drops replies past the inbox's share for replies, audited, leaving the rest of the inbox to the run's other senders", async () => {
    const { runId, address } = await holdingRun(shared);
    // Each reply as large as an event's data takes: an eighth of the
    // inbox's bytes holds a few dozen.
    const text = "x".repeat(140 * 1024);
    let sent = 0;
    const rejected: (string | undefined)[] = [];
    while (sent < 64) {
      sent += 1;
      // oxlint-disable-next-line no-await-in-loop -- in order, until the share is full
      const delivery = await deliver(address, replyMail({ text }));
      rejected.push(delivery.rejected);
      // oxlint-disable-next-line no-await-in-loop -- read after each
      const dropped = await dropReasons(runId);
      if (dropped.length > 0) {
        break;
      }
    }
    const events = await inboxEvents(runId);

    expect({
      rejected: [...new Set(rejected)],
      dropped: await dropReasons(runId),
      kept: events.length === sent - 1,
      share: events.length < 64,
    }).toStrictEqual({
      rejected: [undefined],
      dropped: ["event_refused"],
      kept: true,
      share: true,
    });
  });

  it("drops a reply once the binding's approval is revoked, audited, never bounced", async () => {
    const own = await replyWorkflow();
    const { runId, address } = await holdingRun(own);
    await revokeBinding(
      env,
      own.admin,
      { type: "workflow", id: own.workflow.id },
      own.approvals[0]
    );

    const delivery = await deliver(address, replyMail());

    expect({
      delivery,
      events: await inboxEvents(runId),
      dropped: await dropReasons(runId),
    }).toStrictEqual({
      delivery: { rejected: undefined },
      events: [],
      dropped: ["event_denied"],
    });
  });

  it("rejects a token no run has, or one core's key no longer derives, before reading the message", async () => {
    const { runId, address } = await holdingRun(shared);
    const guessed = testInbox.replace("@", `+r-${"ab".repeat(13)}@`);

    const unknown = await deliver(guessed, replyMail());
    const rotated = await deliver(address, replyMail(), {
      changes: {
        BETTER_AUTH_SECRET: "another-auth-secret-of-32-chars-or-more",
      },
    });

    expect({
      unknown,
      rotated,
      events: await inboxEvents(runId),
    }).toStrictEqual({
      unknown: { rejected: "No such address." },
      rotated: { rejected: "No such address." },
      events: [],
    });
  });
});
