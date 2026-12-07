// The builders' workspace is a file of its own: someone who only uses an
// App loads the live App alone (app-page.tsx). The App's route loads it
// with the App, for one who builds it, so the workspace shows as the
// route does (routes/_shell.apps.$app.tsx); the page loads it as it shows,
// where the route didn't.

/** The workspace's file, loaded once; a failed load is tried again on the next ask. */
export const loadAppWorkspace = async () => await import("./app-workspace.tsx");
