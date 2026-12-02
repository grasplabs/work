import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { withFiles } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { notesFiles } from "./notes-client-app.ts";
import { chatWithDraft, previewOf } from "./previews.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// An App's pages are TanStack Router file routes, named as TanStack names
// them: a route group's folder, a pathless layout, a parameter and a
// route out of its parent's layout. Each is saved under that name, built
// and sealed, and the App's pages open.

const idp = mockIdp();

/** A route at `path` whose page says `text`. */
const route = (path: string, text: string) =>
  `import { createFileRoute } from "@tanstack/react-router";

function Page() {
  return <p>${text}</p>;
}

export const Route = createFileRoute("${path}")({ component: Page });
`;

describe("an App's page routes", { timeout: 120_000 }, () => {
  it("are saved, built and opened however TanStack's file naming names the route", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Routed" });
    const { version } = await commitApp(
      builder.api,
      app,
      withFiles(notesFiles, {
        // A route group: a folder that adds nothing to the address.
        "src/routes/(admin)/settings.tsx": route(
          "/(admin)/settings",
          "Preferences"
        ),
        // A pathless layout, and a route inside it.
        "src/routes/_layout.tsx": `import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_layout")({ component: Outlet });
`,
        "src/routes/_layout.inbox.tsx": route("/_layout/inbox", "Inbox"),
        // A parameter, and a route out of its parent's layout.
        "src/routes/tasks.$taskId.tsx": route("/tasks/$taskId", "Task"),
        "src/routes/tasks_.new.tsx": route("/tasks_/new", "New task"),
      })
    );
    await makeLive(env, await builder.api.whoami(), app, version);

    expect({
      files: Object.keys(
        await builder.api.drafts.files({ kind: "app", id: app })
      ).filter((path) => path.startsWith("src/routes/")),
      // Built and sealed: the App's pages open.
      opens: await outcome(builder.api.pages.open(app)),
    }).toStrictEqual({
      files: [
        "src/routes/(admin)/settings.tsx",
        "src/routes/_layout.inbox.tsx",
        "src/routes/_layout.tsx",
        "src/routes/index.tsx",
        "src/routes/tasks.$taskId.tsx",
        "src/routes/tasks_.new.tsx",
      ],
      opens: "ok",
    });
  });

  it("build, publish and open with a page that still exports where Grasp once showed it, and its draft passes its check", async () => {
    // What a page of an App from before said, which nothing reads now.
    const surfaced = `import { createFileRoute } from "@tanstack/react-router";

const Notes = () => <p>All notes</p>;

export const Route = createFileRoute("/notes")({ component: Notes });

export const surface = { kind: "sidebar", title: "All notes" };
`;
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Surfaced" });
    const app = appIdSchema.parse(id);
    const { version } = await commitApp(
      builder.api,
      app,
      withFiles(notesFiles, { "src/routes/notes.tsx": surfaced })
    );
    await makeLive(env, await builder.api.whoami(), app, version);
    const opens = await outcome(builder.api.pages.open(app));
    const { revision } = await chatWithDraft(builder, app, {
      "src/routes/notes.tsx": surfaced.replace(
        "All notes</p>",
        "Every note</p>"
      ),
    });
    const checked = await previewOf(app).checked(revision);

    expect({ opens, checked: checked.outcome }).toStrictEqual({
      opens: "ok",
      checked: "passed",
    });
  });
});
