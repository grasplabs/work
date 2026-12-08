import { lazyRouteComponent } from "@tanstack/react-router";

// The builders' workspace is a file of its own: someone who only uses an
// App loads the live App alone (app-page.tsx). The App's route loads it
// with the App, for one who builds it (routes/_shell.apps.$app.tsx), so
// the route's first render draws the workspace itself: the router's lazy
// component draws at once once its file is loaded, where React's `lazy`
// waits on its first draw even then, and the page's fade (navigation.ts)
// would land on its loading view. The page loads it as it shows, where
// the route didn't.

/** The workspace, drawn at once once its file is loaded; a failed load is tried again on the next ask. */
export const AppWorkspace = lazyRouteComponent(
  async () => await import("./app-workspace.tsx"),
  "AppWorkspace"
);
