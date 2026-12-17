import { createFileRoute, redirect } from "@tanstack/react-router";

import { TeamPage } from "../teammates/page.tsx";

const Page = () => {
  const { identity } = Route.useRouteContext();
  return <TeamPage identity={identity} />;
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
