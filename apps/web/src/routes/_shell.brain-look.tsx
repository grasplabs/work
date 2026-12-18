import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { BrainLookPage } from "../brain-look/brain-look-page.tsx";
import { useAskInChat } from "../chat/global-chat.tsx";

// A preview for this branch alone: the Brain as one calm page, with made-up
// content (brain-look/brain-look-page.tsx). Its view and what is open in it
// are the address, so each can be linked.

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

interface BrainLookSearch {
  view?: "sources" | "skills" | "landscape";
  item?: string;
  fact?: string;
}

const BrainLook = () => {
  const { view = "knowledge", item, fact } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const ask = useAskInChat();
  return (
    <BrainLookPage
      leave={{
        ask: (question) => {
          ask?.(question, question);
        },
        home: () => {
          void navigate({ to: "/" });
        },
        workflows: () => {
          void navigate({ to: "/workflows" });
        },
      }}
      onGo={(next) => {
        void navigate({
          replace: true,
          search: {
            view: next.view === "knowledge" ? undefined : next.view,
            item: next.item,
            fact: next.fact,
          },
        });
      }}
      place={{ view, item, fact }}
    />
  );
};

export const Route = createFileRoute("/_shell/brain-look")({
  validateSearch: (search: Record<string, unknown>): BrainLookSearch => {
    const { view } = search;
    const item = textOf(search.item);
    const fact = textOf(search.fact);
    return {
      ...(view === "sources" || view === "skills" || view === "landscape"
        ? { view }
        : {}),
      ...(item === undefined ? {} : { item }),
      ...(fact === undefined ? {} : { fact }),
    };
  },
  component: BrainLook,
});
