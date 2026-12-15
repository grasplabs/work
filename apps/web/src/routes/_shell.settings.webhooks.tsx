import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Where Webhooks was before it moved to the Workflows, for links and
 * bookmarks: an admin goes on to it, anyone else to their own profile.
 */
export const Route = createFileRoute("/_shell/settings/webhooks")({
  beforeLoad: ({ context: { identity } }) => {
    // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
    throw redirect({
      replace: true,
      to: isAdmin(identity.role) ? "/workflows/webhooks" : "/settings/profile",
    });
  },
});
