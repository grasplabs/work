import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { opportunityOf } from "../brain/opportunity-drafts.ts";
import { SkillsPage } from "../brain/skills-page.tsx";
import type { SkillOpen } from "../brain/skills-page.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// Brain › Skills: the person's own skills, sharing one with the company,
// the company's, and, for admins, the shares waiting for them (GRA-1754).
// The address says what is open over the library in the Artifact
// workspace, so a link opens it: a skill by its key in the library
// (`skill`), the person's own written in place, or a new skill being
// written (`compose`). From an opportunity an admin drafts as a skill
// (`opportunity`, Brain › Opportunities), the editor opens on a new skill
// for it (GRA-1751).

/** What the address says. */
interface SkillsSearch {
  skill?: string;
  compose?: "1";
  opportunity?: string;
}

/** The address's words, the rest left out. */
const skillsSearchOf = (search: Record<string, unknown>): SkillsSearch => ({
  ...(typeof search.skill === "string" ? { skill: search.skill } : {}),
  // A router may read `?compose=1` as the number.
  ...(search.compose === "1" || search.compose === 1
    ? { compose: "1" as const }
    : {}),
  ...(typeof search.opportunity === "string"
    ? { opportunity: search.opportunity }
    : {}),
});

/** What is open, from the address: a new skill (written, or drafted for an opportunity) before a skill of the library. */
const openedOf = (search: SkillsSearch): SkillOpen | undefined => {
  if (search.compose !== undefined || search.opportunity !== undefined) {
    return { kind: "new" };
  }
  return search.skill === undefined
    ? undefined
    : { kind: "skill", key: search.skill };
};

/** The address of what is open; a new skill keeps the opportunity it is drafted for. */
const searchOf = (
  next: SkillOpen | undefined,
  opportunity: string | undefined
): SkillsSearch => {
  if (next === undefined) {
    return {};
  }
  if (next.kind === "skill") {
    return { skill: next.key };
  }
  return opportunity === undefined ? { compose: "1" } : { opportunity };
};

const Skills = () => {
  const { opportunity } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const opened = openedOf(search);
  return (
    <SkillsPage
      onOpen={(next) => {
        void navigate({
          to: "/brain/skills",
          search: searchOf(next, search.opportunity),
          // One skill, or the new one, is one page in the history.
          replace:
            next !== undefined &&
            opened !== undefined &&
            next.kind === opened.kind &&
            (next.kind === "new" ||
              (opened.kind === "skill" && next.key === opened.key)),
        });
      }}
      opened={opened}
      opportunity={opportunity}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/skills")({
  validateSearch: skillsSearchOf,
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
