import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { InterviewLab } from "../interview-lab/lab.tsx";

const LabPage = () => <InterviewLab interview={Route.useSearch().interview} />;

export const Route = createFileRoute("/interview-lab")({
  validateSearch: (search: Record<string, unknown>): { interview?: string } => {
    const id = z.uuid().safeParse(search.interview);
    return id.success ? { interview: id.data } : {};
  },
  component: LabPage,
});
