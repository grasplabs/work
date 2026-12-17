import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { TeammatesPage } from "../teammates/page.tsx";

const Page = () => {
  const { identity } = Route.useRouteContext();
  return <TeammatesPage admin={isAdmin(identity.role)} />;
};
export const Route = createFileRoute("/_shell/teammates")({
  component: Page,
  beforeLoad: ({ context: { identity } }) => {
    if (identity.staff || identity.guest) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents" });
    }
  },
});
