import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { HirePage } from "../teammates/hire-page.tsx";

export const Route = createFileRoute("/_shell/teammates/hire/$role")({
  beforeLoad: ({ context: { identity }, params }) => {
    if (!isAdmin(identity.role) || params.role !== "sdr") {
      return redirect({ to: "/teammates" });
    }
    return {};
  },
  component: HirePage,
});
