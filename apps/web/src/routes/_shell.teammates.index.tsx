import { createFileRoute, redirect } from "@tanstack/react-router";

// Where the Souls page was: links to it stand in chats, mails and workflows'
// results, so they lead on to the same Soul or draft. Goes with release 27.7.
export const Route = createFileRoute("/_shell/teammates/")({
  beforeLoad: () => {
    // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
    throw redirect({ to: "/souls", search: true, hash: true, replace: true });
  },
});
