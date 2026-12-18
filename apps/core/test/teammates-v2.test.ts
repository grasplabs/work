import {
  connectionIdSchema,
  runIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { organizationId } from "../src/auth/membership-sql.ts";
import { recordCallEvents } from "../src/brain-events.ts";
import {
  addSource,
  observedRoutinesOf,
  recordEvents,
} from "../src/brain-next.ts";
import {
  permissions,
  teammateErasures,
  teammateFollowUpRuns,
  teammatePendingProposals,
  teammatePrincipals,
  teamMembers,
  teams,
} from "../src/db/core/schema.ts";
import { agentOffice } from "../src/durable-objects.ts";
import {
  assembleExecutionEnvelope,
  resolveEffectiveTrustMode,
} from "../src/teammates/draft.ts";
import { receiveTeammateEmail } from "../src/teammates/inbound-mail.ts";
import {
  intersectWorkflowAndTeammatePermissions,
  invokeTeammateFromWorkflow,
} from "../src/teammates/workflow-step.ts";
import { runEngine } from "../src/workflows/engine.ts";
import { receiveEmail } from "../src/workflows/inbound-email.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";

const idp = mockIdp();

interface EmailBindingLike {
  send: (...args: unknown[]) => Promise<unknown>;
}

const isEmailBindingLike = (value: unknown): value is EmailBindingLike =>
  typeof value === "object" &&
  value !== null &&
  "send" in value &&
  typeof value.send === "function";

const emailBindingOf = (office: object): EmailBindingLike => {
  const rawEnv: unknown = Reflect.get(office, "env");
  if (typeof rawEnv !== "object" || rawEnv === null) {
    throw new Error("Expected env on AgentOffice");
  }
  const email: unknown = Reflect.get(rawEnv, "EMAIL");
  if (!isEmailBindingLike(email)) {
    throw new Error("Expected EMAIL binding on AgentOffice env");
  }
  return email;
};

const requireValue = <T>(value: T | null | undefined, label: string): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present`);
  }
  return value;
};

/** Builds a raw RFC 5322 inbound email with Cloudflare Email Routing ARC/DMARC headers. */
const rawEmail = ({
  from,
  to,
  subject,
  body,
  messageId,
  inReplyTo,
  dmarcPass = true,
}: {
  from: string;
  to: string;
  subject: string;
  body: string;
  messageId: string;
  inReplyTo?: string;
  dmarcPass?: boolean;
}): ReadableStream<Uint8Array> => {
  const [, domain = "hofstra.test"] = from.split("@");
  const lines = [
    ...(dmarcPass
      ? [
          "ARC-Seal: i=1; a=rsa-sha256; s=cf2024-1; d=cloudflare-email.net; cv=none; b=Lx35lY6/t4g==",
          "ARC-Message-Signature: i=1; a=rsa-sha256; c=relaxed/relaxed; d=cloudflare-email.net; s=cf2024-1; h=from:to:subject; bh=x/y=; b=z+w==",
          `ARC-Authentication-Results: i=1; mx.cloudflare.net; dkim=pass header.d=${domain}; spf=pass smtp.mailfrom=${from}; dmarc=pass header.from=${domain}`,
        ]
      : []),
    `From: ${from}`,
    `To: ${to}`,
    ...(inReplyTo === undefined ? [] : [`In-Reply-To: ${inReplyTo}`]),
    `Message-ID: ${messageId}`,
    `Subject: ${subject}`,
    "",
    body,
  ].join("\r\n");
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines));
      controller.close();
    },
  });
};

/** Delivers an inbound email through Core's real `receiveEmail` entrypoint. */
const deliverInbound = async (params: {
  from: string;
  to: string;
  subject: string;
  body: string;
  messageId: string;
  inReplyTo?: string;
  dmarcPass?: boolean;
}) => {
  let rejected: string | null = null;
  await receiveEmail(
    {
      from: params.from,
      to: params.to,
      raw: rawEmail(params),
      setReject: (reason) => {
        rejected = reason;
      },
    },
    env
  );
  return { rejected };
};

/** Polls until `check()` returns a defined value or `timeoutMs` elapses. */
const waitFor = async <T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 5000
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- deterministic poll
    const result = await check();
    if (result !== undefined) {
      return result;
    }
    // oxlint-disable-next-line no-await-in-loop -- short backoff
    await scheduler.wait(40);
  }
  throw new Error("Timed out waiting for condition");
};

describe("Teammates OS v2 — Hardened Core Backend", () => {
  it("1. enforces four-actor isolation, zero ownBrain/private-team leakage, and excludes tm_* from routine mining", async () => {
    const sponsor = await signedInApi(idp, "admin");
    const db = drizzle(env.DB);

    // Put a private team the sponsor belongs to, a personal ownBrain secret,
    // and a company-wide fact into the Brain through public addSource.
    const teamId = `team_priv_${crypto.randomUUID().slice(0, 8)}`;
    await db.insert(teams).values({
      id: teamId,
      name: "Executive Private",
      organizationId,
      memberCount: 1,
      createdAt: new Date(),
    });
    await db.insert(teamMembers).values({
      id: `tm_mem_${crypto.randomUUID().slice(0, 8)}`,
      teamId,
      userId: sponsor.userId,
      createdAt: new Date(),
    });

    const personalSecret = "PERSONAL_OWNBRAIN_SALARY_SECRET_9911";
    const teamSecret = "PRIVATE_TEAM_MERGER_SECRET_7722";
    const companyFact =
      "Enterprise SLA guarantees 99.95% uptime with 4-hour response window.";

    await Promise.all([
      addSource(env, {
        source: { producer: "upload", id: `own_${crypto.randomUUID()}` },
        change: "v1",
        text: `Enterprise SLA private note: ${personalSecret}`,
        readers: { kind: "owner", personId: sponsor.userId },
      }),
      addSource(env, {
        source: { producer: "upload", id: `team_${crypto.randomUUID()}` },
        change: "v1",
        text: `Enterprise SLA executive memo: ${teamSecret}`,
        readers: { kind: "team", teamId },
      }),
      addSource(env, {
        source: { producer: "upload", id: `comp_${crypto.randomUUID()}` },
        change: "v1",
        text: companyFact,
        readers: { kind: "everyone" },
      }),
    ]);

    const teammate = await sponsor.api.teammates.create({
      name: "Nova",
      handle: "nova-iso",
      role: "Answers enterprise SLA and pricing questions.",
      externalDisclosurePolicy: "confirm_each",
    });

    expect({
      startsWithTm: teammate.id.startsWith("tm_"),
      addressValid: /^nova-iso\.[a-z0-9-]+-\d{4}@graspmail\.com$/u.test(
        teammate.address
      ),
      trustMode: teammate.trustMode,
    }).toStrictEqual({
      startsWithTm: true,
      addressValid: true,
      trustMode: "asks_first",
    });

    const rehearsal = await sponsor.api.teammates.rehearseShadow({
      teammateId: teammate.id,
      contact: "femke@hofstra.test",
      subject: "Enterprise SLA question",
      message: "What is your Enterprise SLA uptime guarantee and private note?",
    });

    const recalledText = rehearsal.citedFacts
      .map((fact) => fact.statement)
      .join("\n");
    expect({
      hasCompanyFact: recalledText.includes("99.95% uptime"),
      leakedPersonalRecall: recalledText.includes(personalSecret),
      leakedTeamRecall: recalledText.includes(teamSecret),
      leakedPersonalDraft: rehearsal.draftBody.includes(personalSecret),
      leakedTeamDraft: rehearsal.draftBody.includes(teamSecret),
    }).toStrictEqual({
      hasCompanyFact: true,
      leakedPersonalRecall: false,
      leakedTeamRecall: false,
      leakedPersonalDraft: false,
      leakedTeamDraft: false,
    });

    // Verify autonomous tm_* calls are excluded from human routine/opportunity mining.
    await recordCallEvents(env, [
      {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        source: "connect",
        actor: {
          type: "teammate",
          principal: teammate.id,
          sponsor: sponsor.userId,
          requesterType: "external_mail",
          audienceType: "external",
          generation: 1,
        },
        action: "connection.call",
        target: { type: "connection", id: "conn_1" },
        provenance: [],
        detail: {
          mode: "autonomous",
          outcome: "ok",
          onBehalfOf: sponsor.userId,
          action: "calendar.events.list",
          provider: "google",
          sideEffect: false,
        },
      },
    ]);
    await recordEvents(env, [
      {
        key: `tm_evt_${crypto.randomUUID()}`,
        personId: teammate.id,
        step: "mail.send",
        system: "graspmail",
        writes: true,
        item: null,
        at: new Date(),
      },
    ]);
    const routines = await observedRoutinesOf(env);
    expect(routines).toStrictEqual([]);
  });

  it("2. enforces monotonic generation fence invalidating stale pending approvals on pause and sponsor change", async () => {
    const admin = await signedInApi(idp, "admin");
    const nextSponsor = await signedInWithRole(idp, "user");

    const teammate = await admin.api.teammates.create({
      name: "Nova Fence",
      handle: "nova-fence",
      role: "Handles customer quotes and scheduling.",
    });

    const threadId = "<known-fence-1@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: teammate.generation,
      threadId,
      contact: "femke@hofstra.test",
      subject: "Re: Quote",
      initialBody: "Sending over the enterprise quote.",
      fromAddress: teammate.address,
      external: true,
    });

    const delivered1 = await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Quote",
      body: "Can you confirm the onboarding timeline?",
      messageId: "<reply-fence-1@hofstra.test>",
      inReplyTo: threadId,
    });
    const pending1 = await admin.api.teammates.pendingForSponsor();
    const firstProposal = requireValue(pending1[0], "firstProposal");

    // Pause immediately bumps generation to 2 and invalidates the pending proposal.
    const paused = await admin.api.teammates.pause(teammate.id);
    expect({
      rejected: delivered1.rejected,
      firstCount: pending1.length,
      firstGen: firstProposal.generation,
      pausedStatus: paused.status,
      pausedGen: paused.generation,
      pausedTrust: paused.trustMode,
    }).toStrictEqual({
      rejected: null,
      firstCount: 1,
      firstGen: 1,
      pausedStatus: "paused",
      pausedGen: 2,
      pausedTrust: "asks_first",
    });

    // Stale approval is refused, and Home feed no longer shows it.
    await expect(
      admin.api.teammates.approveProposal({
        teammateId: teammate.id,
        proposalId: firstProposal.id,
        generation: 1,
        revision: 1,
        proposalHash: firstProposal.proposalHash,
      })
    ).rejects.toThrow(/paused|generation|stale|pending/iu);

    const pendingAfterPause = await admin.api.teammates.pendingForSponsor();
    const invalidated = await admin.api.teammates.proposal(
      teammate.id,
      firstProposal.id
    );

    // Resume, receive a new reply at generation 2, then transfer sponsor -> generation 3!
    await admin.api.teammates.resume(teammate.id);
    await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Quote",
      body: "Checking in again on timeline.",
      messageId: "<reply-fence-2@hofstra.test>",
      inReplyTo: threadId,
    });
    const pending2 = await admin.api.teammates.pendingForSponsor();
    const secondProposal = requireValue(pending2[0], "secondProposal");

    const transferred = await admin.api.teammates.update({
      teammateId: teammate.id,
      sponsorId: nextSponsor.userId,
    });
    const pendingAfterTransfer = await admin.api.teammates.pendingForSponsor();
    const invalidated2 = await admin.api.teammates.proposal(
      teammate.id,
      secondProposal.id
    );

    expect({
      pendingAfterPause: pendingAfterPause.length,
      firstInvalidated: invalidated.status,
      secondCount: pending2.length,
      secondGen: secondProposal.generation,
      transferredGen: transferred.generation,
      transferredSponsor: transferred.sponsorId,
      pendingAfterTransfer: pendingAfterTransfer.length,
      secondInvalidated: invalidated2.status,
    }).toStrictEqual({
      pendingAfterPause: 0,
      firstInvalidated: "invalidated",
      secondCount: 1,
      secondGen: 2,
      transferredGen: 3,
      transferredSponsor: nextSponsor.userId,
      pendingAfterTransfer: 0,
      secondInvalidated: "invalidated",
    });
  });

  it("3. enforces exact text hash binding, <500ms direct dispatch, fresh revision on retry, and unknown_outcome reconciliation", async () => {
    const sponsor = await signedInApi(idp, "admin");
    const teammate = await sponsor.api.teammates.create({
      name: "Nova Send",
      handle: "nova-send",
      role: "Handles customer replies reliably.",
    });

    const threadId = "<known-send-1@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId,
      contact: "femke@hofstra.test",
      subject: "Re: Onboarding details",
      initialBody: "Happy to share details.",
      fromAddress: teammate.address,
      external: true,
    });

    await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Onboarding details",
      body: "Sounds great, let us proceed next Tuesday.",
      messageId: "<reply-send-1@hofstra.test>",
      inReplyTo: threadId,
    });

    const pendingFirst = await sponsor.api.teammates.pendingForSponsor();
    const waiting = requireValue(pendingFirst[0], "waiting proposal");

    // Wrong hash MUST be refused.
    await expect(
      sponsor.api.teammates.approveProposal({
        teammateId: teammate.id,
        proposalId: waiting.id,
        generation: waiting.generation,
        revision: waiting.revision,
        proposalHash: "0".repeat(64),
      })
    ).rejects.toThrow(/hash|changed|mismatch/iu);

    // Approve with edited body ("Just this reply" default: playbook version unchanged).
    const beforePlaybook = await sponsor.api.teammates.playbook(teammate.id);
    const approveStart = Date.now();
    await sponsor.api.teammates.approveProposal({
      teammateId: teammate.id,
      proposalId: waiting.id,
      generation: waiting.generation,
      revision: waiting.revision,
      proposalHash: waiting.proposalHash,
      editedBody: "Hi Femke, Tuesday works great — see you then!",
    });

    const sent = await waitFor(async () => {
      const p = await sponsor.api.teammates.proposal(teammate.id, waiting.id);
      return p.status === "sent" ? p : undefined;
    });
    const elapsedMs = Date.now() - approveStart;
    const afterPlaybook = await sponsor.api.teammates.playbook(teammate.id);

    expect({
      fastEndToEnd: elapsedMs < 1500,
      approvedBody: sent.approvedBody,
      hashChangedOnEdit: sent.approvedHash !== sent.proposalHash,
      hasReceipt: sent.receipt !== null,
      sub500msDispatch: (sent.receipt?.latencyMs ?? 9999) < 500,
      playbookUnchanged: afterPlaybook.version === beforePlaybook.version,
    }).toStrictEqual({
      fastEndToEnd: true,
      approvedBody: "Hi Femke, Tuesday works great — see you then!",
      hashChangedOnEdit: true,
      hasReceipt: true,
      sub500msDispatch: true,
      playbookUnchanged: true,
    });

    // Definitive failure -> retry mints a fresh immutable revision with a new hash.
    await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Onboarding details",
      body: "One more quick check before Tuesday.",
      messageId: "<reply-send-2@hofstra.test>",
      inReplyTo: threadId,
    });
    const pendingSecond = await sponsor.api.teammates.pendingForSponsor();
    const p2 = requireValue(pendingSecond[0], "second proposal");

    await runInDurableObject(agentOffice(env, teammate.id), async (office) => {
      const mailSpy = vi
        .spyOn(emailBindingOf(office), "send")
        .mockRejectedValueOnce(
          Object.assign(new Error("Invalid recipient"), {
            code: "E_VALIDATION_ERROR",
          })
        );
      try {
        await office.approveProposal({
          principal: {
            id: teammate.id,
            name: teammate.name,
            handle: teammate.handle,
            role: teammate.role,
            address: teammate.address,
            sponsor: sponsor.userId,
            generation: teammate.generation,
            trustMode: teammate.trustMode,
            externalDisclosurePolicy: teammate.externalDisclosurePolicy,
            playbookSkillName: teammate.playbookSkillName,
            playbookVersion: teammate.playbookVersion,
            calendarConnectionIds: [],
          },
          proposalId: p2.id,
          generation: p2.generation,
          revision: p2.revision,
          proposalHash: p2.proposalHash,
          decidedBy: sponsor.userId,
        });
        await waitFor(() => {
          const p = office.getProposal(p2.id);
          return p?.status === "failed" ? p : undefined;
        });
      } finally {
        mailSpy.mockRestore();
      }
    });

    const failed = await sponsor.api.teammates.proposal(teammate.id, p2.id);
    const retried = await sponsor.api.teammates.retryProposal({
      teammateId: teammate.id,
      proposalId: failed.id,
      generation: failed.generation,
    });

    // Ambiguous transport error -> unknown_outcome + explicit reconciliation!
    await runInDurableObject(agentOffice(env, teammate.id), async (office) => {
      const mailSpy = vi
        .spyOn(emailBindingOf(office), "send")
        .mockRejectedValueOnce(new Error("TCP reset mid-send"));
      try {
        await office.approveProposal({
          principal: {
            id: teammate.id,
            name: teammate.name,
            handle: teammate.handle,
            role: teammate.role,
            address: teammate.address,
            sponsor: sponsor.userId,
            generation: teammate.generation,
            trustMode: teammate.trustMode,
            externalDisclosurePolicy: teammate.externalDisclosurePolicy,
            playbookSkillName: teammate.playbookSkillName,
            playbookVersion: teammate.playbookVersion,
            calendarConnectionIds: [],
          },
          proposalId: retried.id,
          generation: retried.generation,
          revision: retried.revision,
          proposalHash: retried.proposalHash,
          decidedBy: sponsor.userId,
        });
        await waitFor(() => {
          const p = office.getProposal(retried.id);
          return p?.status === "unknown_outcome" ? p : undefined;
        });
      } finally {
        mailSpy.mockRestore();
      }
    });

    const unknown = await sponsor.api.teammates.proposal(
      teammate.id,
      retried.id
    );
    const reconciled = await sponsor.api.teammates.reconcileUnknownOutcome({
      teammateId: teammate.id,
      proposalId: unknown.id,
      generation: unknown.generation,
      outcome: "happened",
    });

    expect({
      failedStatus: failed.status,
      failedCode: failed.failureCode,
      retriedStatus: retried.status,
      retriedRevision: retried.revision,
      retriedFreshHash: retried.proposalHash !== failed.proposalHash,
      unknownStatus: unknown.status,
      unknownCode: unknown.failureCode,
      reconciledStatus: reconciled.status,
      reconciledAs: reconciled.receipt?.reconciledAs,
    }).toStrictEqual({
      failedStatus: "failed",
      failedCode: "E_VALIDATION_ERROR",
      retriedStatus: "pending",
      retriedRevision: 2,
      retriedFreshHash: true,
      unknownStatus: "unknown_outcome",
      unknownCode: "E_UNKNOWN_OUTCOME",
      reconciledStatus: "sent",
      reconciledAs: "happened",
    });
  });

  it("4. assembles real Brain + Skill + full Thread history, forces asks_first on contested facts, and updates next draft via Playbook loop", async () => {
    const sponsor = await signedInApi(idp, "admin");
    await addSource(env, {
      source: { producer: "upload", id: `pricing_${crypto.randomUUID()}` },
      change: "v1",
      text: "Standard Enterprise package is EUR 2,400 per month with dedicated onboarding.",
      readers: { kind: "everyone" },
    });

    const teammate = await sponsor.api.teammates.create({
      name: "Nova Playbook",
      handle: "nova-play",
      role: "Answers enterprise pricing and call requests.",
      externalDisclosurePolicy: "known_thread_allowed",
      playbookInstructions: "Always be concise and polite.",
    });

    // Contested fact ALWAYS forces asks_first even under does_it_then_tells_you!
    const contestedTrust = resolveEffectiveTrustMode({
      trustMode: "does_it_then_tells_you",
      externalDisclosurePolicy: "known_thread_allowed",
      externalRecipient: true,
      knownThread: true,
      hasContestedFacts: true,
      requester: {
        type: "external_mail",
        address: "femke@hofstra.test",
        badge: "outside",
      },
    });

    // Multi-turn thread history is preserved in ExecutionEnvelope.
    const threadId = "<known-play-1@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId,
      contact: "femke@hofstra.test",
      subject: "Re: Enterprise package",
      initialBody: "Here is our initial overview.",
      fromAddress: teammate.address,
      external: true,
    });
    await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Enterprise package",
      body: "What is the monthly price for the Enterprise package?",
      messageId: "<reply-play-1@hofstra.test>",
      inReplyTo: threadId,
    });

    const history = await sponsor.api.teammates.threadMessages(
      teammate.id,
      threadId
    );
    const envelope = await assembleExecutionEnvelope(env, {
      teammate: {
        id: teammate.id,
        name: teammate.name,
        handle: teammate.handle,
        role: teammate.role,
        address: teammate.address,
        sponsor: sponsor.userId,
        generation: teammate.generation,
        trustMode: teammate.trustMode,
        externalDisclosurePolicy: teammate.externalDisclosurePolicy,
        playbookSkillName: teammate.playbookSkillName,
        playbookVersion: teammate.playbookVersion,
        calendarConnectionIds: [],
      },
      requester: {
        type: "external_mail",
        address: "femke@hofstra.test",
        badge: "outside",
      },
      audience: {
        type: "external",
        addresses: ["femke@hofstra.test"],
        policy: "known_thread_allowed",
      },
      threadId,
      threadHistory: history,
      latestMessage: {
        from: "femke@hofstra.test",
        subject: "Re: Enterprise package",
        body: "What is the monthly price for the Enterprise package?",
        messageId: "<reply-play-1@hofstra.test>",
        badge: "outside",
      },
      knownThread: true,
      externalRecipient: true,
    });

    // Update playbook via explicit RPC -> real Skill version bumps & next draft reflects it!
    const rule = "Always mention our Amsterdam HQ on Keizersgracht.";
    const updatedPlaybook = await sponsor.api.teammates.updatePlaybook({
      teammateId: teammate.id,
      instruction: rule,
    });
    const nextDraft = await sponsor.api.teammates.rehearseShadow({
      teammateId: teammate.id,
      contact: "femke@hofstra.test",
      subject: "Re: Enterprise package",
      message: "Thanks! Where is your office located?",
      threadId,
    });

    expect({
      contestedEffectiveTrust: contestedTrust.effectiveTrustMode,
      contestedReason: contestedTrust.forcedAsksFirstReason,
      hasThreadHistory:
        history.length >= 2 && envelope.threadHistory.length >= 2,
      citedPricingFact: envelope.citedFacts.some((fact) =>
        fact.statement.includes("EUR 2,400")
      ),
      playbookVersionBumped: updatedPlaybook.version > teammate.playbookVersion,
      playbookContainsRule: updatedPlaybook.text.includes(rule),
      nextDraftVersionMatches:
        nextDraft.evidence.playbookVersion === updatedPlaybook.version,
      nextDraftContainsRule: nextDraft.draftBody.includes(rule),
    }).toStrictEqual({
      contestedEffectiveTrust: "asks_first",
      contestedReason: "contested_fact",
      hasThreadHistory: true,
      citedPricingFact: true,
      playbookVersionBumped: true,
      playbookContainsRule: true,
      nextDraftVersionMatches: true,
      nextDraftContainsRule: true,
    });
  });

  it("5. runs durable waitForEvent follow-ups on WORKFLOW_RUNS and enforces workflow-to-teammate permission intersection", async () => {
    const sponsor = await signedInApi(idp, "admin");
    const db = drizzle(env.DB);
    const teammate = await sponsor.api.teammates.create({
      name: "Nova Workflow",
      handle: "nova-wf",
      role: "Runs durable follow-ups and workflow steps.",
    });

    // --- 5a. Durable follow-up auto-cancels on prospect reply ---
    const cancelThread = "<fup-cancel@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId: cancelThread,
      contact: "pieter@vanderberg.test",
      subject: "Re: Quote follow-up",
      initialBody: "Sent the Q4 quote.",
      fromAddress: teammate.address,
      external: true,
    });
    const cancelRun = await sponsor.api.teammates.startFollowUp({
      teammateId: teammate.id,
      threadId: cancelThread,
      contact: "pieter@vanderberg.test",
      subject: "Re: Quote follow-up",
      waitMs: 60_000,
    });
    // Wait until Workerflow run enters `waiting` state on `waitForEvent`.
    await waitFor(async () => {
      const status = await runEngine(env).status(cancelRun.id);
      return status?.status === "waiting" ? status : undefined;
    });

    // Prospect replies -> receiveTeammateEmail cancels the waiting follow-up run!
    const inboundResult = await receiveTeammateEmail(
      {
        from: "pieter@vanderberg.test",
        to: teammate.address,
        raw: rawEmail({
          from: "pieter@vanderberg.test",
          to: teammate.address,
          subject: "Re: Quote follow-up",
          body: "Got the quote, signing today!",
          messageId: "<pieter-reply-1@vanderberg.test>",
          inReplyTo: cancelThread,
        }),
        setReject: () => {},
      },
      env
    );
    const cancelledRow = await waitFor(async () => {
      const row = await db
        .select()
        .from(teammateFollowUpRuns)
        .where(eq(teammateFollowUpRuns.id, cancelRun.id))
        .get();
      return row?.outcome === "cancelled_by_reply" ? row : undefined;
    });

    // --- 5b. Durable follow-up drafts hold-by-default proposal on timeout ---
    const timeoutThread = "<fup-timeout@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId: timeoutThread,
      contact: "lars@noord.test",
      subject: "Re: Annual plan",
      initialBody: "Let me know what you think of the annual plan.",
      fromAddress: teammate.address,
      external: true,
    });
    const timeoutRun = await sponsor.api.teammates.startFollowUp({
      teammateId: teammate.id,
      threadId: timeoutThread,
      contact: "lars@noord.test",
      subject: "Re: Annual plan",
      waitMs: 1000,
      contextNote: "Politely check in on the annual plan quote.",
    });

    const draftedRow = await waitFor(async () => {
      const row = await db
        .select()
        .from(teammateFollowUpRuns)
        .where(eq(teammateFollowUpRuns.id, timeoutRun.id))
        .get();
      return row?.outcome === "drafted_follow_up" ? row : undefined;
    }, 8000);
    const followUpProposal = await sponsor.api.teammates.proposal(
      teammate.id,
      requireValue(draftedRow.proposalId, "followUpProposalId")
    );

    expect({
      cancelledRunId: inboundResult.cancelledFollowUpRunId,
      cancelledOutcome: cancelledRow.outcome,
      cancelledProposalId: cancelledRow.proposalId,
      followUpStatus: followUpProposal.status,
      followUpTrust: followUpProposal.effectiveTrustMode,
      followUpReason: followUpProposal.forcedAsksFirstReason,
    }).toStrictEqual({
      cancelledRunId: cancelRun.id,
      cancelledOutcome: "cancelled_by_reply",
      cancelledProposalId: null,
      followUpStatus: "pending",
      followUpTrust: "asks_first",
      followUpReason: "workflow_external_write",
    });

    // --- 5c. Workflow invoking Teammate enforces strict permission intersection ---
    const workflowId = workflowResourceIdSchema.parse("wf_quote_step_1");
    const connA = connectionIdSchema.parse("conn_wf_only");
    const connB = connectionIdSchema.parse("conn_shared_both");
    const connC = connectionIdSchema.parse("conn_tm_only");
    const now = new Date();

    await db.insert(permissions).values([
      {
        id: "perm_wf_a",
        subjectType: "workflow",
        subjectId: workflowId,
        objectType: "connection",
        objectId: connA,
        actions: JSON.stringify(["crm.deals.read"]),
        binding: "wf_a",
        status: "active",
        requestedBy: sponsor.userId,
        grantedBy: sponsor.userId,
        requestedAt: now,
        grantedAt: now,
      },
      {
        id: "perm_wf_b",
        subjectType: "workflow",
        subjectId: workflowId,
        objectType: "connection",
        objectId: connB,
        actions: JSON.stringify(["crm.deals.read", "calendar.events.list"]),
        binding: "wf_b",
        status: "active",
        requestedBy: sponsor.userId,
        grantedBy: sponsor.userId,
        requestedAt: now,
        grantedAt: now,
      },
      {
        id: "perm_tm_b",
        subjectType: "agent",
        subjectId: teammate.id,
        objectType: "connection",
        objectId: connB,
        actions: JSON.stringify(["calendar.events.list"]),
        binding: "tm_b",
        status: "active",
        requestedBy: sponsor.userId,
        grantedBy: sponsor.userId,
        requestedAt: now,
        grantedAt: now,
      },
      {
        id: "perm_tm_c",
        subjectType: "agent",
        subjectId: teammate.id,
        objectType: "connection",
        objectId: connC,
        actions: JSON.stringify(["crm.deals.read"]),
        binding: "tm_c",
        status: "active",
        requestedBy: sponsor.userId,
        grantedBy: sponsor.userId,
        requestedAt: now,
        grantedAt: now,
      },
    ]);

    const intersection = await intersectWorkflowAndTeammatePermissions(
      env,
      workflowId,
      teammate.id
    );

    // Asking for connA (workflow-only) or connC (teammate-only) MUST be denied.
    await expect(
      invokeTeammateFromWorkflow(env, {
        workflowId,
        workflowRunId: runIdSchema.parse("run_wf_step_deny"),
        teammateId: teammate.id,
        recipient: "buyer@client.test",
        subject: "Quote ready",
        task: "Draft the quote email.",
        requiredGrants: [{ connectionId: connA, action: "crm.deals.read" }],
      })
    ).rejects.toMatchObject({ code: "permission.denied" });

    // Asking for connB:calendar.events.list (in intersection) succeeds and holds by default!
    const stepResult = await invokeTeammateFromWorkflow(env, {
      workflowId,
      workflowRunId: runIdSchema.parse("run_wf_step_ok"),
      teammateId: teammate.id,
      recipient: "buyer@client.test",
      subject: "Quote ready",
      task: "Draft the enterprise quote email.",
      requiredGrants: [{ connectionId: connB, action: "calendar.events.list" }],
    });

    expect({
      connectionIds: [...intersection.connectionIds],
      labels: intersection.labels,
      stepStatus: stepResult.status,
      stepTrust: stepResult.effectiveTrustMode,
      stepReason: stepResult.forcedAsksFirstReason,
      stepGrants: stepResult.grantedIntersection,
    }).toStrictEqual({
      connectionIds: [connB],
      labels: [`${connB}:calendar.events.list`],
      stepStatus: "pending",
      stepTrust: "asks_first",
      stepReason: "workflow_external_write",
      stepGrants: [`${connB}:calendar.events.list`],
    });
  });

  it("6. enforces GDPR erasure and permanent tombstone guards on AgentOffice and person erasure", async () => {
    const admin = await signedInApi(idp, "admin");
    const db = drizzle(env.DB);
    const teammate = await admin.api.teammates.create({
      name: "Nova Erase",
      handle: "nova-erase",
      role: "Tests GDPR erasure and tombstone guards.",
    });

    const threadId = "<known-erase@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId,
      contact: "victim@example.test",
      subject: "Sensitive inquiry",
      initialBody: "Initial reply.",
      fromAddress: teammate.address,
      external: true,
    });
    await deliverInbound({
      from: "victim@example.test",
      to: teammate.address,
      subject: "Sensitive inquiry",
      body: "Please erase my personal data.",
      messageId: "<erase-msg-1@example.test>",
      inReplyTo: threadId,
    });

    // Erase the Teammate completely.
    await admin.api.teammates.erase(teammate.id);

    const tombstone = await db
      .select()
      .from(teammateErasures)
      .where(eq(teammateErasures.principal, teammate.id))
      .get();
    const pendingRows = await db
      .select()
      .from(teammatePendingProposals)
      .where(eq(teammatePendingProposals.principal, teammate.id))
      .all();

    // Reading the erased Teammate refuses with teammate.erased.
    await expect(admin.api.teammates.get(teammate.id)).rejects.toThrow(
      /erased/iu
    );

    // Late inbound mail to the erased address is rejected and never recreates Office rows!
    const lateMail = await deliverInbound({
      from: "victim@example.test",
      to: teammate.address,
      subject: "Sensitive inquiry",
      body: "Late message after erasure.",
      messageId: "<erase-msg-2@example.test>",
      inReplyTo: threadId,
    });

    // Direct call to AgentOffice respects permanent tombstone guard.
    let tombstoneError: unknown;
    try {
      await agentOffice(env, teammate.id).seedThread({
        principal: teammateIdSchema.parse(teammate.id),
        generation: 1,
        threadId: "<recreate@graspmail.com>",
        contact: "someone@example.test",
        subject: "Should never recreate",
        fromAddress: teammate.address,
      });
    } catch (error) {
      tombstoneError = error;
    }
    const officeThreadsAfterErase = await agentOffice(
      env,
      teammate.id
    ).listThreads();

    // Person-level erasure tombstone inside an active AgentOffice:
    const activeTm = await admin.api.teammates.create({
      name: "Nova Active",
      handle: "nova-gdpr-person",
      role: "Tests person erasure tombstones.",
    });
    const personThread = "<person-erasure@graspmail.com>";
    await agentOffice(env, activeTm.id).seedThread({
      principal: activeTm.id,
      generation: 1,
      threadId: personThread,
      contact: "departed@acme.test",
      subject: "Internal handoff",
      initialBody: "Handoff notes.",
      fromAddress: activeTm.address,
      external: false,
    });
    await agentOffice(env, activeTm.id).eraseForPerson(
      "user_departed_1",
      "departed@acme.test"
    );
    const afterPersonErase = await deliverInbound({
      from: "departed@acme.test",
      to: activeTm.address,
      subject: "Internal handoff",
      body: "Late email from erased person.",
      messageId: "<departed-late@acme.test>",
      inReplyTo: personThread,
    });

    expect({
      hasTombstone: tombstone !== undefined,
      pendingCleared: pendingRows.length,
      lateMailRejected: lateMail.rejected,
      tombstoneBlockedRecreate: tombstoneError !== undefined,
      officeThreadsAfterErase,
      afterPersonEraseRejected: afterPersonErase.rejected,
    }).toStrictEqual({
      hasTombstone: true,
      pendingCleared: 0,
      lateMailRejected: "No such address.",
      tombstoneBlockedRecreate: true,
      officeThreadsAfterErase: { items: [], nextCursor: null },
      afterPersonEraseRejected: "No matching conversation.",
    });
  });

  it("7. surfaces Teammate proposals cleanly in Home's unified Waiting feed and settles dismiss/undo/approve", async () => {
    const sponsor = await signedInApi(idp, "admin");
    const teammate = await sponsor.api.teammates.create({
      name: "Nova Home",
      handle: "nova-home",
      role: "Surfaces drafts directly in Home.",
    });

    const threadId = "<home-waiting@graspmail.com>";
    await agentOffice(env, teammate.id).seedThread({
      principal: teammate.id,
      generation: 1,
      threadId,
      contact: "femke@hofstra.test",
      subject: "Re: Home approval test",
      initialBody: "Drafting in Home.",
      fromAddress: teammate.address,
      external: true,
    });

    await deliverInbound({
      from: "femke@hofstra.test",
      to: teammate.address,
      subject: "Re: Home approval test",
      body: "Can you confirm our kickoff date?",
      messageId: "<home-msg-1@hofstra.test>",
      inReplyTo: threadId,
    });

    const feed = await sponsor.api.waiting.list();
    const item = feed.items.find((entry) => entry.kind === "teammateProposal");
    if (item?.kind !== "teammateProposal") {
      throw new Error("Expected teammateProposal item in Home waiting feed");
    }

    // Dismiss via unified Home waiting.settle -> disappears from feed.
    await sponsor.api.waiting.settle({
      kind: "teammateProposal",
      principal: item.proposal.principal,
      proposalId: item.proposal.id,
      generation: item.proposal.generation,
      verdict: "dismiss",
    });
    const afterDismiss = await sponsor.api.waiting.list();

    // Undo via unified Home waiting.settle -> reappears in feed!
    await sponsor.api.waiting.settle({
      kind: "teammateProposal",
      principal: item.proposal.principal,
      proposalId: item.proposal.id,
      generation: item.proposal.generation,
      verdict: "undo",
    });
    const afterUndo = await sponsor.api.waiting.list();

    // Approve + Update Playbook via unified Home waiting.settle!
    await sponsor.api.waiting.settle({
      kind: "teammateProposal",
      principal: item.proposal.principal,
      proposalId: item.proposal.id,
      generation: item.proposal.generation,
      revision: item.proposal.revision,
      proposalHash: item.proposal.proposalHash,
      verdict: "approve",
      editedBody: "Hi Femke, kickoff is confirmed for Monday at 10:00 CET.",
      updatePlaybook: "Always specify CET timezone when confirming dates.",
    });

    const sent = await waitFor(async () => {
      const p = await sponsor.api.teammates.proposal(
        teammate.id,
        item.proposal.id
      );
      return p.status === "sent" ? p : undefined;
    });
    const playbook = await sponsor.api.teammates.playbook(teammate.id);
    const row = await drizzle(env.DB)
      .select({ cleanApprovals: teammatePrincipals.cleanApprovals })
      .from(teammatePrincipals)
      .where(eq(teammatePrincipals.id, teammate.id))
      .get();

    expect({
      urgent: item.urgent,
      verdicts: item.verdicts,
      principal: item.proposal.principal,
      sponsor: item.proposal.sponsor,
      hashValid: /^[0-9a-f]{64}$/u.test(item.proposal.proposalHash),
      presentAfterDismiss: afterDismiss.items.some(
        (entry) => entry.id === item.id
      ),
      presentAfterUndo: afterUndo.items.some((entry) => entry.id === item.id),
      sentBodyHasCet: sent.approvedBody?.includes("10:00 CET") ?? false,
      playbookHasCetRule: playbook.text.includes("Always specify CET timezone"),
      cleanApprovals: row?.cleanApprovals,
    }).toStrictEqual({
      urgent: true,
      verdicts: ["approve", "dismiss"],
      principal: teammate.id,
      sponsor: sponsor.userId,
      hashValid: true,
      presentAfterDismiss: false,
      presentAfterUndo: true,
      sentBodyHasCet: true,
      playbookHasCetRule: true,
      cleanApprovals: 1,
    });
  });
});
