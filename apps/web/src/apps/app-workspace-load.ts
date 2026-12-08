import { loadedAhead } from "../loaded-ahead.tsx";

// The builders' workspace is a file of its own: someone who only uses an
// App loads the live App alone (app-page.tsx). The App's route loads it
// with the App, for one who builds it (routes/_shell.apps.$app.tsx), so
// the route's first render draws the workspace itself and the page's fade
// lands on it (loaded-ahead.tsx). The page loads it as it shows, where the
// route didn't.

export const { Component: AppWorkspace, ahead: loadAppWorkspace } = loadedAhead(
  async () => {
    const { AppWorkspace: workspace } = await import("./app-workspace.tsx");
    return workspace;
  }
);
