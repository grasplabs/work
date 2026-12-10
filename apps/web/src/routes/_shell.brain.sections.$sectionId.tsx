import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouteContext,
} from "@tanstack/react-router";

import { listSearchOf } from "../brain/brain-list.tsx";
import type { ListSearch } from "../brain/brain-list.tsx";
import {
  QuestionsList,
  SourcesList,
  TeamsList,
  ToolsList,
  WorkList,
} from "../brain/brain-lists.tsx";
import { BrainNotFound } from "../brain/brain-not-found.tsx";
import { brainSections } from "../brain/brain-sections.ts";

// One of the Brain's lists on its own page: Teams, Pieces of work, Tools,
// Questions or Sources, each as rows with its filter and its search (brain-lists.tsx),
// both kept in the address. The vision has no list: the Vision page holds
// its goals, so its old address goes there.

const SectionPage = () => {
  const { t } = useLingui();
  const { sectionId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { identity } = useRouteContext({ from: "/_shell" });
  const section = brainSections.find(
    (candidate) => candidate.slug === sectionId
  );
  // Typing and choosing replace the address in place: Back leaves the list, as it came.
  const onSearch = (next: ListSearch) => {
    void navigate({ search: next, replace: true });
  };
  const props = { search, onSearch };
  const group = section?.group;
  if (group === "teams") {
    return <TeamsList {...props} />;
  }
  if (group === "candidates") {
    return <WorkList {...props} />;
  }
  if (group === "tools") {
    return <ToolsList {...props} admin={isAdmin(identity.role)} />;
  }
  if (group === "gaps") {
    return <QuestionsList {...props} />;
  }
  if (group === "sources") {
    return <SourcesList {...props} />;
  }
  return <BrainNotFound title={t`Part of the brain not found`} />;
};

export const Route = createFileRoute("/_shell/brain/sections/$sectionId")({
  validateSearch: (search: Record<string, unknown>): ListSearch =>
    listSearchOf(search),
  // The vision's list is gone: its goals are on the Vision page.
  beforeLoad: ({ params }) => {
    if (params.sectionId === "vision") {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's redirect is thrown
      throw redirect({
        to: "/brain/$noteId",
        params: { noteId: "vision" },
        replace: true,
      });
    }
  },
  component: SectionPage,
});
