import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { testApp } from "../apps/core/test/app-definitions.ts";
import type { TestSource } from "../apps/core/test/app-definitions.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, release } from "./people.ts";
import type { Person } from "./people.ts";
import { openSideChat } from "./side-chat.ts";

// An App at /apps/<id>, one address for everyone: as its people use it,
// its one bar with its name, its page under the bar, and no chat; for its
// builders, its workspace there, where they build it with the chat docked
// beside a preview, publish it, and restore it once archived. Its
// settings are a page of their own, and a view of the workspace. Who may
// change what is core's test (apps/core/test/app-settings.test.ts). Once
// it is no longer shared with someone, the page they have open stops.

/** The page at `path` that says which it is, `title`, and links to `other`. */
const pageSaying = (
  path: string,
  title: string,
  other: string
) => `import { createFileRoute, Link } from "@tanstack/react-router";

const Page = () => {
  return (
    <main className="p-4">
      <h2 className="text-lg font-medium">${title}</h2>
      <Link to="${other}">Go to ${other}</Link>
    </main>
  );
};
export const Route = createFileRoute("${path}")({ component: Page });
`;

/**
 * The board, at `/`, saying where the App's router is (its path, search
 * and hash), with links to the list and to card 7.
 */
const boardPage = `import { createFileRoute, Link, useLocation } from "@tanstack/react-router";

const Board = () => {
  const at = useLocation({ select: ({ href }) => href });
  return (
    <main className="p-4">
      <h2 className="text-lg font-medium">The board</h2>
      <p>At {at}</p>
      <Link to="/list">Go to /list</Link>
      <Link to="/cards/$cardId" params={{ cardId: "7" }}>Open card 7</Link>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Board });
`;

/** A card's page, at `/cards/$cardId`, saying which card it is. */
const cardPage = `import { createFileRoute } from "@tanstack/react-router";

const Card = () => {
  const { cardId } = Route.useParams();
  return <h2 className="text-lg font-medium">Card {cardId}</h2>;
};
export const Route = createFileRoute("/cards/$cardId")({ component: Card });
`;

/**
 * The board at `/`, the list at `/list`, and a card at `/cards/$cardId`,
 * and nothing else.
 */
const boardPages = testApp(
  {
    tables: { marks: { fields: { at: "v.number()" } } },
  },
  {
    "src/routes/index.tsx": boardPage,
    "src/routes/list.tsx": pageSaying("/list", "The list", "/"),
    "src/routes/cards/$cardId.tsx": cardPage,
  }
);

/** A new App named `name`, released (so live) with `files` if any. */
const newApp = async (
  person: Person,
  name: string,
  files: TestSource = {}
): Promise<string> => {
  const { core, api } = apiOf(person);
  try {
    const { id } = await api.apps.create({ name, description: "Boards" });
    if (Object.keys(files).length > 0) {
      await release(api, id, files);
    }
    return id;
  } finally {
    core[Symbol.dispose]();
  }
};

/** The App in its frame, once built, on the page saying `title`. */
const pageShowing = async (page: Page, title: string) => {
  const frame = page.frameLocator('iframe[title="App"]');
  // The first open builds the page, which on a loaded machine takes a
  // while (pages.e2e.ts).
  await expect(frame.getByRole("heading", { name: title })).toBeVisible({
    timeout: 20_000,
  });
  return frame;
};

test("someone it is shared with uses the live App and moves between its pages; its builder opens the same address on its workspace", async ({
  pageOf,
}) => {
  const { builder, colleague } = peopleIn("appPage");
  const name = `Boards ${crypto.randomUUID()}`;
  const app = await newApp(builder, name, boardPages);
  const { core, api } = apiOf(builder);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "user",
    });
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(colleague);
  await page.goto(`/apps/${app}`);

  await expect(page.getByRole("heading", { level: 1, name })).toBeAttached();
  // Its first page, `/`, opens first.
  const frame = await pageShowing(page, "The board");
  // A link in the App moves it, and the page's address with it: back
  // goes back to where it was.
  await frame.getByRole("link", { name: "Go to /list" }).click();
  await expect(page).toHaveURL(new RegExp(`/apps/${app}/pages/list$`, "u"));
  await pageShowing(page, "The list");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/apps/${app}$`, "u"));
  await pageShowing(page, "The board");
  // Its address opens it there again.
  await page.goto(`/apps/${app}/pages/list`);
  await pageShowing(page, "The list");
  // A builder's workspace address hands the App none of its search: the
  // App's `/` is the bare `/`.
  await page.goto(`/apps/${app}?view=data`);
  const bare = await pageShowing(page, "The board");
  await expect(bare.getByText("At /", { exact: true })).toBeVisible();

  // The live App is its people's: nothing to share here, none of the
  // workspace's views, and no chat about the App.
  await expect(page.getByRole("button", { name: /^Share/u })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Preview" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Views" })).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Ask for a change" })
  ).toHaveCount(0);

  // Its builder, at the same address, has its workspace: with nothing
  // changed over the live version it opens on that, the App as its team
  // has it, and the version switch turns it to the builder's own.
  const workspace = await pageOf(builder);
  await workspace.goto(`/apps/${app}`);
  await expect(
    workspace.getByRole("heading", { level: 1, name })
  ).toBeAttached();
  const preview = workspace.getByRole("region", {
    name: `${name}, your version`,
  });
  const theirs = workspace.getByRole("region", {
    name: `${name}, as your team sees it`,
  });
  await expect(
    theirs.frameLocator("iframe").getByRole("heading", { name: "The board" })
  ).toBeVisible({ timeout: 20_000 });
  const version = workspace.getByRole("group", { name: "App version" });
  const draft = version.getByRole("button", { name: "Draft" });
  const live = version.getByRole("button", { name: "Live" });
  await draft.click();
  await expect(
    preview.frameLocator("iframe").getByRole("heading", { name: "The board" })
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    workspace.getByRole("region", { name: "Changes only you see" })
  ).toHaveCount(0);
  // The bar names the page the preview shows: a link in the App moves it
  // there, and Open in a new tab opens that route of the builder's own
  // version.
  const controls = workspace.getByRole("group", { name: "Preview" });
  const inApp = preview.frameLocator("iframe");
  const pages = async (shown: string) => {
    await controls.getByRole("button", { name: `Page: ${shown}` }).click();
    return workspace.getByRole("combobox", {
      name: "Find a page or type its address",
    });
  };
  await inApp.getByRole("link", { name: "Go to /list" }).click();
  await expect(
    controls.getByRole("link", { name: "Open in a new tab" })
  ).toHaveAttribute("href", `/apps/${app}/draft/list`);
  // A page picked in the bar moves the App.
  let field = await pages("List");
  await workspace.getByRole("option", { name: /^Home/u }).click();
  await expect(inApp.getByRole("heading", { name: "The board" })).toBeVisible();
  // One that takes a value (a card) is listed too: picked, the field takes
  // the path before the value, and which card is typed.
  field = await pages("Home");
  await workspace.getByRole("option", { name: /^Cards/u }).click();
  await expect(field).toHaveValue("/cards/");
  await field.pressSequentially("7");
  await workspace.getByRole("option", { name: /^Go to Cards/u }).click();
  await expect(inApp.getByRole("heading", { name: "Card 7" })).toBeVisible();
  // An address typed goes there by its page's name; the card the preview
  // went to is listed to go back to.
  field = await pages("Cards");
  await field.fill("/list");
  await workspace.getByRole("option", { name: /^List/u }).click();
  await expect(inApp.getByRole("heading", { name: "The list" })).toBeVisible();
  await pages("List");
  await expect(
    workspace.getByRole("option", { name: /^Cards.*\/cards\/7/u })
  ).toBeVisible();
  await workspace.keyboard.press("Escape");
  // The version switch keeps the route and changes which app the tab opens.
  await draft.focus();
  await draft.press("ArrowRight");
  await expect(live).toBeFocused();
  await live.press("Enter");
  await expect(theirs).toBeVisible();
  await expect(
    controls.getByRole("link", { name: "Open in a new tab" })
  ).toHaveAttribute("href", `/apps/${app}/full/list`);
  await draft.click();
  await expect(
    controls.getByRole("link", { name: "Open in a new tab" })
  ).toHaveAttribute("href", `/apps/${app}/draft/list`);
  await expect(preview).toBeVisible();
  const chat = await openSideChat(workspace);
  await expect(
    chat.getByRole("textbox", { name: "Ask for a change" })
  ).toBeVisible();

  // Its settings are its studio's General view, beside the chat, their
  // sections down its rail.
  await workspace
    .getByRole("group", { name: "Views" })
    .getByRole("button", { name: "General" })
    .click();
  await expect(workspace).toHaveURL(
    new RegExp(
      `/apps/${app}\\?(?:env=draft&)?view=settings(?:&env=draft)?$`,
      "u"
    )
  );
  await expect(workspace.getByLabel("Name", { exact: true })).toHaveValue(name);

  // A link to one of its pages, as someone it is shared with sends it,
  // opens the builder's workspace on that page.
  await workspace.goto(`/apps/${app}/pages/list`);
  await expect(
    theirs.frameLocator("iframe").getByRole("heading", { name: "The list" })
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    controls.getByRole("button", { name: "Page: List" })
  ).toBeVisible();
  // A link to the App's `/` with a search of its own opens the App
  // there, the search the App's: never the workspace's Code.
  await workspace.goto(`/apps/${app}/pages/?view=code`);
  await expect(
    theirs.frameLocator("iframe").getByText("At /?view=code", { exact: true })
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    controls.getByRole("button", { name: "Page: Home" })
  ).toBeVisible();

  // The chat covers the workspace on a phone. Close it to use the toolbar.
  await workspace.setViewportSize({ width: 390, height: 844 });
  await chat.getByRole("button", { name: "Close", exact: true }).click();
  await expect(chat).toBeHidden();
  // Switching versions ignores the app's own search.
  await expect(version).toBeInViewport({ ratio: 1 });
  await draft.click();
  await expect(workspace).toHaveURL(
    new RegExp(`/apps/${app}\\?env=draft$`, "u")
  );
  await expect(preview).toBeVisible();
  await expect(live).toBeInViewport({ ratio: 1 });
  await live.click();
  await expect(workspace).toHaveURL(
    new RegExp(`/apps/${app}\\?env=live$`, "u")
  );
  await expect(theirs).toBeVisible();
});

test("a builder renames an App and says what it is for in its settings, archives it there, and restores it", async ({
  pageOf,
}) => {
  const { builder, user } = peopleIn("appPage");
  const name = `Settings ${crypto.randomUUID()}`;
  const renamed = `Renamed ${crypto.randomUUID()}`;
  const app = await newApp(builder, name, boardPages);
  const page = await pageOf(builder);
  await page.goto(`/apps/${app}/settings`);

  await expect(
    page.getByRole("heading", { level: 1, name: `Settings of ${name}` })
  ).toBeAttached();
  // Saved as the field is left, through core's audited update.
  await page.getByLabel("Name").fill(renamed);
  await page.getByLabel("Name").press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: `Settings of ${renamed}` })
  ).toBeAttached();
  await page.getByLabel("What it is for").fill("Where the boards are kept.");
  await page.getByLabel("What it is for").blur();
  await expect(page.getByLabel("What it is for")).toHaveValue(
    "Where the boards are kept."
  );

  // Archived only once asked, and restored live again at once: it has a
  // live version.
  await page.getByRole("button", { name: "Archive and take offline" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  // Restore once the question has gone, as a person sees it go: while it
  // leaves, the page under it takes no press.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Restore" }).click();
  // Live again once core has put its version back, which takes a while
  // on a loaded machine.
  await expect(page.getByText("Archived", { exact: true })).toHaveCount(0, {
    timeout: 20_000,
  });

  // Its integrations, under Connections: none yet for a new App, which its
  // builder adds to.
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Connections" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/apps/${app}/settings\\?section=connections$`, "u")
  );
  const integrations = page.getByRole("region", {
    name: "Connectors it needs",
  });
  await expect(integrations.getByText("No connectors yet.")).toBeVisible();
  await expect(
    integrations.getByRole("button", { name: "Add a connector" })
  ).toBeVisible();

  // Someone it isn't shared with reads nothing of it.
  const other = await pageOf(user);
  await other.goto(`/apps/${app}/settings`);
  await expect(
    other.getByRole("heading", { name: "App not found" })
  ).toBeVisible();
});

test("an App's page stops once the App is no longer shared with the person", async ({
  pageOf,
}) => {
  const { builder, user } = peopleIn("appUnshared");
  const app = await newApp(
    builder,
    `Boards ${crypto.randomUUID()}`,
    boardPages
  );
  const owner = apiOf(builder);
  try {
    await owner.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  } finally {
    owner.core[Symbol.dispose]();
  }
  const page = await pageOf(user);
  await page.clock.install();
  await page.goto(`/apps/${app}`);
  await pageShowing(page, "The board");

  const again = apiOf(builder);
  try {
    await again.api.apps.members.remove(app, {
      type: "person",
      id: user.userId,
    });
  } finally {
    again.core[Symbol.dispose]();
  }
  // Unshared: the App's version subscription refuses the person, and the
  // page stops its pages, with no timer to wait for: its frame emptied, no
  // code of it running on behind the message.
  await expect(page.locator('main iframe[title="App"]')).not.toHaveAttribute(
    "src",
    { timeout: 20_000 }
  );
});
