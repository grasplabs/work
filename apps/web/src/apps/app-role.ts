// Whether a page offers changes to an App: to its builders, by their role
// in that App as core reads it (`ViewedApp.role`), never by their role in
// the organization, which only caps it. Core refuses anyone else all the
// same; this only keeps a page from offering what it would.

/** Whether the viewer changes `app` on its pages. */
export const buildsApp = (app: { role: "user" | "builder" }): boolean =>
  app.role === "builder";

interface ShareableApp {
  role: "user" | "builder";
  archived: boolean;
}

/** Archiving prevents new shares but still allows access to be withdrawn. */
export const appSharingMode = (
  app: ShareableApp
): "edit" | "remove" | "view" => {
  if (!buildsApp(app)) {
    return "view";
  }
  return app.archived ? "remove" : "edit";
};

/** Whether the viewer may share the App with someone new. */
export const sharesApp = (app: ShareableApp): boolean =>
  appSharingMode(app) === "edit";
