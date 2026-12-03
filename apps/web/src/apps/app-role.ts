// Whether a page offers changes to an App: to its builders, by their role
// in that App as core reads it (`ViewedApp.role`), never by their role in
// the organization, which only caps it. Core refuses anyone else all the
// same; this only keeps a page from offering what it would.

/** Whether the viewer changes `app` on its pages. */
export const buildsApp = (app: { role: "user" | "builder" }): boolean =>
  app.role === "builder";

/** Whether the viewer may share `app`: a builder of it, while it isn't archived. */
export const sharesApp = (app: {
  role: "user" | "builder";
  archived: boolean;
}): boolean => buildsApp(app) && !app.archived;
