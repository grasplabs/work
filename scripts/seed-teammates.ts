/**
 * `vp run seed:teammates`: seeds a running local dev stack (`vp run dev`) with
 * an active autonomous Teammate (Nova), runs a Shadow-Mode rehearsal, triggers
 * a simulated inbound prospect email so a Brain-backed draft lands in Home's
 * unified Waiting feed, and launches a 4-day durable follow-up run.
 *
 * Only reaches localhost via the local fake IdP (`scripts/seed/local.ts`).
 */
import { sessionOf } from "./seed/local.ts";

const fourDaysMs = 4 * 24 * 60 * 60 * 1000;

const main = async (): Promise<void> => {
  const sponsorEmail = process.env.SEED_SPONSOR_EMAIL ?? "admin@acme.test";
  const session = await sessionOf(sponsorEmail);
  try {
    const listed = await session.api.teammates.list();
    const existing = listed.find(
      (item) => item.handle === "nova" && item.status !== "erased"
    );
    const teammate =
      existing ??
      (await session.api.teammates.create({
        name: "Nova",
        handle: "nova",
        role: "Handles customer quotes, scheduling, and polite follow-ups.",
        externalDisclosurePolicy: "confirm_each",
        playbookInstructions: [
          "Be warm, concise, and factual.",
          "Cite confirmed company pricing and SLA terms only.",
          "Offer two concrete time slots when asked for a call.",
          "Never promise custom discounts without sponsor approval.",
        ].join("\n"),
      }));

    const shadow = await session.api.teammates.rehearseShadow({
      teammateId: teammate.id,
      contact: "femke@hofstra.test",
      subject: "Quick question on Enterprise SLA",
      message:
        "Hi Nova, what is your standard response SLA and can we book a short call next week?",
    });

    const simulated = await session.api.teammates.simulateInbound({
      teammateId: teammate.id,
      kind: "reply",
    });

    const followUp = await session.api.teammates.startFollowUp({
      teammateId: teammate.id,
      threadId: "<quote-followup-seed@graspmail.com>",
      contact: "pieter@vanderberg.test",
      subject: "Re: Q4 enterprise onboarding proposal",
      waitMs: fourDaysMs,
      contextNote:
        "Follow up politely if Pieter has not replied to our Q4 enterprise onboarding proposal.",
    });

    const feed = await session.api.waiting.list();
    const waitingCount = feed.items.filter(
      (item) => item.kind === "teammateProposal"
    ).length;

    console.log(
      JSON.stringify(
        {
          sponsor: sponsorEmail,
          teammate: {
            id: teammate.id,
            name: teammate.name,
            address: teammate.address,
            generation: teammate.generation,
            trustMode: teammate.trustMode,
            playbookSkillName: teammate.playbookSkillName,
          },
          shadowRehearsal: {
            wouldHold: shadow.effectiveTrustMode === "asks_first",
            citedFacts: shadow.citedFacts.length,
            calendarSlots: shadow.calendarSlots.length,
          },
          simulatedProposal: simulated.proposal
            ? {
                id: simulated.proposal.id,
                proposalHash: simulated.proposal.proposalHash,
                status: simulated.proposal.status,
              }
            : null,
          followUpRun: {
            id: followUp.id,
            status: followUp.status,
            waitUntil: followUp.waitUntil,
          },
          homeWaitingTeammateProposals: waitingCount,
        },
        null,
        2
      )
    );
  } finally {
    session.close();
  }
};

await main();
