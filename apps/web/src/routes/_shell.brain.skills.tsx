import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute } from "@tanstack/react-router";

import { opportunityOf } from "../brain/opportunity-drafts.ts";
import { SkillsPage } from "../brain/skills-page.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";

// Brain › Skills: the person's own skills, sharing one with the company,
// the company's, and, for admins, the shares waiting for them (GRA-1754).
// From an opportunity an admin drafts as a skill (`?opportunity=`, Brain ›
// Opportunities), the editor starts with a skill for it (GRA-1751).

/** What the address says: the opportunity the editor starts with. */
interface SkillsSearch {
  opportunity?: string;
  proposal?: string;
}

const Skills = () => {
  const { opportunity } = Route.useLoaderData();
  const { proposal } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SkillsPage
      proposal={proposal}
      opportunity={opportunity}
      onProposalDone={() => {
        void navigate({ search: {}, replace: true });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/skills")({
  validateSearch: (search: Record<string, unknown>): SkillsSearch => {
    if (typeof search.opportunity === "string") {
      return { opportunity: search.opportunity };
    }
    return typeof search.proposal === "string" &&
      /^[0-9a-f]{64}$/u.test(search.proposal)
      ? { proposal: search.proposal }
      : {};
  },
  loaderDeps: ({ search: { opportunity } }) => ({ opportunity }),
  // Deferred, and only for the organization's admins, who alone read
  // opportunities: the page never waits.
  loader: ({ context: { core, identity }, deps: { opportunity } }) => ({
    opportunity:
      opportunity === undefined || !isAdmin(identity.role)
        ? undefined
        : loadFromCore(
            core,
            async (session) => await opportunityOf(session, opportunity)
          ),
  }),
  component: Skills,
});
