import {
  formatTeammateAddress,
  teammateMailDomain,
  teammateRecipientOf,
} from "@grasp-os/shared/inbound-mail";
import { teammateMailDomainForStage } from "@grasp-os/shared/names";
import { authoritySchema } from "@grasp-os/shared/permissions";
import {
  autonomousContextSchema,
  computeProposalHash,
  evaluateTrustEligibility,
  isTeammatePrincipalId,
  teammateIdSchema,
  trustPromotionRequirements,
} from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

describe("Teammates OS v2 shared contract", () => {
  it("formats and parses stage-scoped single-domain managed email addresses without subdomains", () => {
    const address = formatTeammateAddress("nova", "acme", "4821");
    const stagingDomain = teammateMailDomainForStage("staging");
    const stagingAddress = formatTeammateAddress(
      "nova",
      "acme",
      "4821",
      stagingDomain
    );
    expect({
      address,
      stagingAddress,
      parsedProd: teammateRecipientOf(address),
      parsedUpper: teammateRecipientOf("NOVA.ACME-4821@GRASPMAIL.COM"),
      parsedStaging: teammateRecipientOf(stagingAddress, stagingDomain),
      crossStageRejected: teammateRecipientOf(address, stagingDomain),
    }).toStrictEqual({
      address: `nova.acme-4821@${teammateMailDomain}`,
      stagingAddress: "nova.acme-4821@graspmail-staging.com",
      parsedProd: {
        handle: "nova",
        organization: "acme",
        digits: "4821",
        domain: teammateMailDomain,
        address,
      },
      parsedUpper: {
        handle: "nova",
        organization: "acme",
        digits: "4821",
        domain: teammateMailDomain,
        address,
      },
      parsedStaging: {
        handle: "nova",
        organization: "acme",
        digits: "4821",
        domain: stagingDomain,
        address: stagingAddress,
      },
      crossStageRejected: undefined,
    });
    // Rejects subdomains, missing 4 digits, or other domains.
    expect(
      [
        "nova@acme.graspmail.com",
        "nova.acme@graspmail.com",
        "nova.acme-12@graspmail.com",
        "nova.acme-4821@example.com",
      ].map((candidate) => teammateRecipientOf(candidate))
    ).toStrictEqual([undefined, undefined, undefined, undefined]);
  });

  it("validates all four separate actors and autonomous authority boundaries", () => {
    const autonomous = autonomousContextSchema.parse({
      principal: { id: "tm_nova_01", sponsor: "user_sponsor" },
      requester: {
        type: "external_mail",
        address: "femke@hofstra.test",
        badge: "outside",
      },
      audience: {
        type: "external",
        addresses: ["femke@hofstra.test"],
        policy: "confirm_each",
      },
      responsibility: "quote_reply",
      generation: 1,
      trust: "asks_first",
      proposalHash: "a".repeat(64),
    });

    // Autonomous authority requires tm_* subject, autonomous context, and matching sponsor.
    const validAuthority = authoritySchema.safeParse({
      subject: { type: "agent", agentId: "tm_nova_01" },
      onBehalfOf: "user_sponsor",
      mode: "autonomous",
      autonomous,
    });

    // Mismatched sponsor or non-tm_* agent is rejected.
    const invalidAuthority = authoritySchema.safeParse({
      subject: { type: "agent", agentId: "agent_regular" },
      onBehalfOf: "user_sponsor",
      mode: "autonomous",
      autonomous,
    });

    expect({
      isTm: isTeammatePrincipalId(autonomous.principal.id),
      isHumanTm: isTeammatePrincipalId("user_sponsor"),
      validSuccess: validAuthority.success,
      invalidSuccess: invalidAuthority.success,
    }).toStrictEqual({
      isTm: true,
      isHumanTm: false,
      validSuccess: true,
      invalidSuccess: false,
    });
  });

  it("enforces two real trust modes and exact promotion requirements", () => {
    expect({
      tooFew: evaluateTrustEligibility({
        status: "active",
        trustMode: "asks_first",
        cleanApprovals: trustPromotionRequirements.minCleanApprovals - 1,
        recentRejections: 0,
      }).eligible,
      exactMin: evaluateTrustEligibility({
        status: "active",
        trustMode: "asks_first",
        cleanApprovals: trustPromotionRequirements.minCleanApprovals,
        recentRejections: 0,
      }).eligible,
      withRejection: evaluateTrustEligibility({
        status: "active",
        trustMode: "asks_first",
        cleanApprovals: 10,
        recentRejections: 1,
      }).eligible,
      paused: evaluateTrustEligibility({
        status: "paused",
        trustMode: "asks_first",
        cleanApprovals: 10,
        recentRejections: 0,
      }).eligible,
    }).toStrictEqual({
      tooFew: false,
      exactMin: true,
      withRejection: false,
      paused: false,
    });
  });

  it("binds exact text, recipients, generation, revision, and evidence into proposalHash", async () => {
    const base = {
      principal: teammateIdSchema.parse("tm_nova_01"),
      sponsor: "user_sponsor",
      generation: 1,
      revision: 1,
      recipient: "femke@hofstra.test",
      cc: ["sales@acme.test"],
      subject: "Re: Quote",
      body: "Here is your confirmed SLA.",
      threadId: "<t1@graspmail.com>",
      inReplyTo: "<m1@hofstra.test>",
      evidenceHash: "b".repeat(64),
      trustMode: "asks_first" as const,
    };
    const h1 = await computeProposalHash(base);
    const h1Same = await computeProposalHash({
      ...base,
      recipient: "FEMKE@HOFSTRA.TEST",
    });
    expect(h1).toBe(h1Same);

    // Changing body, generation, revision, or recipient changes the hash.
    await expect(
      computeProposalHash({ ...base, body: "Slightly edited text." })
    ).resolves.not.toBe(h1);
    await expect(
      computeProposalHash({ ...base, generation: 2 })
    ).resolves.not.toBe(h1);
    await expect(
      computeProposalHash({ ...base, revision: 2 })
    ).resolves.not.toBe(h1);
    await expect(
      computeProposalHash({ ...base, recipient: "other@hofstra.test" })
    ).resolves.not.toBe(h1);
  });
});
