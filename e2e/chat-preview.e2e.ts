import { definitionText } from "@grasp-os/runtime/definition";
import { expect } from "@playwright/test";
import type {
  FrameLocator,
  Locator,
  Page,
  WebSocketRoute,
} from "@playwright/test";

import { publishApp } from "../apps/core/test/app-definitions.ts";
import { countingPage } from "../apps/core/test/counting-page.ts";
import { contactsApp } from "./contacts-app.ts";
import { test } from "./csp.ts";
import { writeDraft } from "./draft-writes.ts";
import { mailApp } from "./mail-app.ts";
import { contactsChanged, modelScripts } from "./model-scripts.ts";
import { emptyChat } from "./new-chats.ts";
import { apiOf, peopleIn } from "./people.ts";
import { openSideChat } from "./side-chat.ts";
import { tallyFiles, tallyPage } from "./tally-app.ts";

// A chat builds an App: once its agent writes a draft, the App shows as a
// link above the box, which opens the App's workspace on its draft, this
// chat one press away beside it, and there the draft's preview. It is the
// draft's page, an App of spec 8's layout: its queries, live
// queries and mutations run on the draft's sealed release, on the App's
// preview's one test store, so it reads none of the App's data and
// changes none (the threat model on GRA-662). The local stack reaches no
// model, so the draft is written through core's own write, named for the
// chat as the agent's `tools.buildWrite` leaves it (draft-writes.ts). The
// agent's side of it, and what the preview reports back to it, are core's
// tests (apps/core/test/preview-repairs.test.ts).

/** A real PNG, 8 by 8 pixels: a card picture already kept. */
const cardPicture = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAGUlEQVR42mNkYGhQYGDARCwMCgxYweCUAABobwJednxjlwAAAABJRU5ErkJggg=="
  ),
  (char) => char.codePointAt(0) ?? 0
);

/**
 * Asks `text` in `chat` once its last turn has ended: a turn goes on past
 * its answer while its drafts are checked (core's chat/assistant/builds.ts,
 * `turnCheck`), and the chat takes no question meanwhile. With nothing
 * typed, the box's button says Stop while a turn runs, Send once it
 * ended.
 */
const askOnceIdle = async (chat: Locator, text: string): Promise<void> => {
  await expect(
    chat.getByRole("button", { name: "Send", exact: true })
  ).toBeVisible({ timeout: 30_000 });
  const ask = chat.getByRole("textbox", { name: "Ask for a change" });
  await ask.fill(text);
  await ask.press("Enter");
};

/**
 * The App's own tally page, released and live, once it shows its
 * count. Its first open builds it, which on a loaded machine takes longer
 * than the default 5 seconds.
 */
const openTally = async (page: Page, app: string): Promise<FrameLocator> => {
  await page.goto(`/apps/${app}/full`);
  const appPage = page.frameLocator('iframe[title="App"]');
  await expect(appPage.getByRole("status")).toContainText("in the App", {
    timeout: 20_000,
  });
  return appPage;
};

test("a chat building an App offers its workspace, whose preview changes none of the App's data", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const tag = crypto.randomUUID().slice(0, 8);
  const name = `Tally ${tag}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    const chat = { id: await emptyChat(api, `Build ${tag}`) };
    const page = await pageOf(builder);

    // The App has data of its own: one added through its own page.
    const own = await openTally(page, app.id);
    await own.getByRole("button", { name: "Add one" }).click();
    await expect(own.getByRole("status")).toHaveText("1 in the App");

    // Nothing built yet: the conversation alone.
    await page.goto(`/chats/${chat.id}`);
    const thread = page.getByRole("region", {
      name: `Build ${tag}`,
      exact: true,
    });
    // What the chat builds, on the bar above its box: the App, by name.
    const building = thread.getByRole("link", { name, exact: true });
    await expect(thread).toBeVisible();
    await expect(building).toHaveCount(0);

    // Its agent writes a draft: the App shows on the bar above the box.
    await writeDraft(api, builder.userId, chat.id, app.id, {
      "server/tally.ts":
        tallyFiles("in the preview").files["server/tally.ts"] ?? "",
    });
    // Opened afresh from its link: the address left it once it opened.
    await page.goto(`/chats/${chat.id}`);

    // With the same build live, the link opens the workspace in place.
    await page.evaluate(() => {
      document.documentElement.dataset.marked = "";
    });
    await building.click();
    await expect(page).toHaveURL(
      new RegExp(`/apps/${app.id}\\?env=draft$`, "u")
    );
    const side = await openSideChat(page);
    await expect(page.locator("html")).toHaveAttribute("data-marked", "");
    // The chat is about nothing, so it never becomes the App's, whose own
    // stands beside the draft: the person's is one press away.
    await side.getByRole("button", { name: `Back to Build ${tag}` }).click();
    // The chat's name at its head, renamed where it stands.
    const chatName = side.getByRole("button", {
      name: `Build ${tag}`,
      exact: true,
    });
    await expect(chatName).toBeVisible();
    // There, the draft this chat builds is the preview, not the live App.
    // Shared with nobody yet: Publish is on.
    await expect(
      page.getByRole("button", { name: "Publish", exact: true })
    ).toBeEnabled();
    const preview = page.getByRole("region", { name: `${name}, your version` });
    // Its own store: none of the App's tally, then only what it added,
    // its live query following each mutation.
    const frame = preview.frameLocator("iframe");
    await expect(frame.getByRole("status")).toHaveText("0 in the preview", {
      timeout: 20_000,
    });
    await frame.getByRole("button", { name: "Add one" }).click();
    await expect(frame.getByRole("status")).toHaveText("1 in the preview");
    await frame.getByRole("button", { name: "Add one" }).click();
    await expect(frame.getByRole("status")).toHaveText("2 in the preview");

    // The App's own data is as it was: none of the preview's two.
    const after = await openTally(page, app.id);
    await expect(after.getByRole("status")).toHaveText("1 in the App");
  } finally {
    core[Symbol.dispose]();
  }
});

test("an App's own chat writes its page and server code, and its workspace previews it, taking each write in place once it passes its check, the last that passed kept while the server code doesn't build", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Tally ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    const page = await pageOf(builder);
    await page.goto(`/apps/${app.id}`);
    await expect(
      page.getByRole("heading", { name: "What should this App do?" })
    ).toBeVisible();

    // A version published elsewhere, from another tab: the App shows, as
    // its builders' version, which nothing is changed over yet.
    await publishApp(api, app.id, tallyFiles("in the App"));
    const preview = page.getByRole("region", { name: `${name}, your version` });
    const frame = preview.frameLocator("iframe");
    await expect(frame.getByRole("status")).toHaveText("0 in the App", {
      timeout: 30_000,
    });

    const { opener } = modelScripts.buildsTally;
    const chat = await openSideChat(page);
    await askOnceIdle(chat, opener);
    await expect(chat.getByText("The tally is in the preview.")).toBeVisible({
      timeout: 30_000,
    });

    // The page the agent wrote comes into that frame, on a store of its
    // own.
    await expect(frame.getByRole("status")).toHaveText("0 in the preview", {
      timeout: 30_000,
    });
    await frame.getByRole("button", { name: "Add one" }).click();
    await expect(frame.getByRole("status")).toHaveText("1 in the preview");

    // The agent writes the page again: the preview takes the write, and
    // its store keeps what was added.
    await askOnceIdle(chat, "Rename the button.");
    await expect(chat.getByText("The button is renamed.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      frame.getByRole("button", { name: "Add another" })
    ).toBeVisible({ timeout: 10_000 });
    await expect(frame.getByRole("status")).toHaveText("1 in the preview");

    // The agent writes its server code alone: the frame takes it in
    // place, its live count read again on the new code, on the same test
    // store: the App's preview keeps one store across server code changes,
    // for every builder, until one of them resets it, so the one added
    // before still counts.
    await askOnceIdle(chat, "Count anew.");
    await expect(chat.getByText("It counts anew.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(frame.getByRole("status")).toHaveText("1 counted anew", {
      timeout: 10_000,
    });
    await frame.getByRole("button", { name: "Add another" }).click();
    await expect(frame.getByRole("status")).toHaveText("2 counted anew");

    // Server code that doesn't build, with a write of the page: the App's
    // check refuses the change, and the frame keeps the last build that
    // passed, which the bar says, with the way to have it fixed and no
    // spinner, as nobody works on it once the chat's turn is over.
    await askOnceIdle(chat, "Take more.");
    await expect(chat.getByText("It takes more.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(frame.getByRole("status")).toHaveText("2 counted anew");
    // Said in the bar beside the preview's controls, never over the App.
    const said = "Showing last working version · Fix";
    const broken = page.getByRole("status").filter({ hasText: said });
    await expect(broken).toBeVisible();
    await expect(broken.locator('[data-slot="spinner"]')).toHaveCount(0);
    await expect(preview.getByText(said)).toHaveCount(0);

    // Once it passes, the frame takes it, its data kept.
    await askOnceIdle(chat, "Fix the count.");
    await expect(chat.getByText("The count is fixed.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(frame.getByRole("status")).toHaveText("2 fixed", {
      timeout: 10_000,
    });
    await expect(frame.getByRole("button", { name: "Add more" })).toBeVisible();
    await expect(broken).toHaveCount(0);

    // The Code view shows the draft the preview does, before anything is
    // published: the App's project as the agent wrote it, its last write
    // too.
    await page
      .getByRole("group", { name: "Views" })
      .getByRole("button", { name: "Code" })
      .click();
    await page
      .getByRole("tree", { name: "Files" })
      .getByRole("treeitem", { name: "index.tsx" })
      .click();
    const code = page.getByRole("region", {
      name: "Code of src/routes/index.tsx",
    });
    await expect(code).toContainText("Add more");
  } finally {
    core[Symbol.dispose]();
  }
});

test("a draft that reads mail opens working on made-up data, says so, and sends nothing; published, Live asks for its access", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const tag = crypto.randomUUID().slice(0, 8);
  const name = `Front desk ${tag}`;
  try {
    const app = await api.apps.create({ name });
    const { definition, files } = mailApp();
    await writeDraft(
      api,
      builder.userId,
      await emptyChat(api, `Build ${tag}`),
      app.id,
      files,
      definitionText(definition)
    );
    const page = await pageOf(builder);
    await page.goto(`/apps/${app.id}`);

    // It opens working, with nothing pressed: mail, and meetings to come.
    const preview = page.getByRole("region", { name: `${name}, your version` });
    const frame = preview.frameLocator("iframe");
    const mail = frame.getByRole("region", { name: "Unread mail" });
    const invoice = mail.getByRole("button", {
      name: "Invoice 2044 needs your approval",
    });
    await expect(invoice).toBeVisible({ timeout: 30_000 });
    await expect(
      frame.getByRole("region", { name: "This week" }).getByRole("listitem")
    ).not.toHaveCount(0);
    // The switch says whose data it is, and why Live can't be chosen yet:
    // each reached from the keyboard, one out of use too.
    const version = page.getByRole("group", { name: "App version" });
    const choice = (which: string) =>
      version.getByRole("button", { name: which, exact: true });
    const said = page.getByRole("tooltip");
    await choice("Draft").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(choice("Draft")).toBeFocused();
    await expect(said).toHaveText(
      "Draft runs on made-up data, Live on your own."
    );
    await page.keyboard.press("ArrowRight");
    await expect(choice("Live")).toBeDisabled();
    await expect(said).toHaveText("Publish to use your own data.");

    // The message it lists opens; a reply is refused, never said to be sent.
    // What fails beside it never hides that, nor does having closed it.
    await frame.getByRole("button", { name: "Sum up" }).click();
    await expect(
      preview.getByText("Part of this app only works on Live.")
    ).toBeVisible();
    await invoice.click();
    const reply = frame.getByRole("button", { name: "Reply", exact: true });
    const nothingSent = preview.getByRole("alert").filter({
      hasText: "Nothing was sent or changed: it's a draft.",
    });
    await reply.click();
    await expect(nothingSent).toBeVisible();
    await nothingSent.getByRole("button", { name: "Dismiss" }).click();
    await expect(nothingSent).toHaveCount(0);
    await reply.click();
    await expect(nothingSent).toBeVisible();
    await expect(invoice).toBeVisible();

    // A phone keeps the switch, and a press on it says the same.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(choice("Draft")).toBeInViewport({ ratio: 1 });
    await choice("Draft").click();
    await expect(said).toHaveText(
      "Draft runs on made-up data, Live on your own."
    );
    await expect(said).toBeInViewport({ ratio: 1 });

    // The draft's full page says it over the app, with no switch there.
    await page.goto(`/apps/${app.id}/draft`);
    await expect(
      page.getByText("Draft runs on made-up data, Live on your own.")
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page
        .frameLocator("iframe")
        .getByRole("button", { name: "Invoice 2044 needs your approval" })
    ).toBeVisible({ timeout: 30_000 });

    // What a draft never does, trying again doesn't either.
    await page
      .frameLocator("iframe")
      .getByRole("button", { name: "Sum up" })
      .click();
    await expect(
      page.getByText("Part of this app only works on Live.")
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0
    );

    // Published, it shows nothing made up: it asks for the access it needs.
    await publishApp(api, app.id, mailApp());
    await page.goto(`/apps/${app.id}?env=live`);
    const live = page.getByRole("region", {
      name: `${name}, as your team sees it`,
    });
    await expect(
      live.getByText("Part of this app needs access it doesn't have yet.")
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      live.getByRole("link", { name: "Open Connections" })
    ).toBeVisible();
    await expect(invoice).toHaveCount(0);

    // Its draft needs none of that: it still works, on its made-up data.
    await choice("Draft").click();
    await expect(invoice).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("This app needs access to")).toHaveCount(0);

    // Going to Live says nothing over what it asks for there.
    await choice("Live").click();
    await expect(
      live.getByText("Part of this app needs access it doesn't have yet.")
    ).toBeVisible({ timeout: 30_000 });
    await expect(said).toHaveCount(0);
  } finally {
    core[Symbol.dispose]();
  }
});

/** The tally App's server code, its count labelled `label`. */
const tallyServer = (label: string): string =>
  tallyFiles(label).files["server/tally.ts"] ?? "";

test("an App's workspace previews its draft over the tab's one connection, and takes a write made while that connection was down once it is back, opening it once", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Tally ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    // Its version has its card picture: the workspace takes none, so the
    // preview's frame is the only one to load a document.
    await api.apps.setPicture(app.id, 1, cardPicture);
    const subject = { kind: "app" as const, id: app.id };
    const unwritten = await api.drafts.get(subject);
    const { revision } = await api.drafts.write(subject, unwritten.revision, {
      "server/tally.ts": tallyServer("in the preview"),
    });

    // Every connection the page opens to core, and each preview it opens.
    const sockets: WebSocketRoute[] = [];
    let opens = 0;
    const page = await pageOf(builder);
    await page.routeWebSocket("**/rpc", (socket) => {
      const toCore = socket.connectToServer();
      sockets.push(socket);
      socket.onMessage((message) => {
        if (String(message).includes('"apps","preview","open"')) {
          opens += 1;
        }
        toCore.send(message);
      });
      toCore.onMessage((message) => {
        socket.send(message);
      });
    });
    await page.goto(`/apps/${app.id}`);
    const frame = page
      .getByRole("region", { name: `${name}, your version` })
      .frameLocator("iframe");
    await expect(frame.getByRole("status")).toHaveText("0 in the preview", {
      timeout: 30_000,
    });
    await frame.getByRole("button", { name: "Add one" }).click();
    await expect(frame.getByRole("status")).toHaveText("1 in the preview");
    expect({ sockets: sockets.length, opens }).toStrictEqual({
      sockets: 1,
      opens: 1,
    });

    // The tab's connection drops, and the draft is written meanwhile: once
    // the tab is connected again, the preview follows the draft again and
    // takes the write in place, its count kept, opening nothing again.
    await sockets[0]?.close();
    await api.drafts.write(subject, revision, {
      "server/tally.ts": tallyServer("again"),
    });
    await expect(frame.getByRole("status")).toHaveText("1 again", {
      timeout: 30_000,
    });
    expect({ sockets: sockets.length, opens }).toStrictEqual({
      sockets: 2,
      opens: 1,
    });
  } finally {
    core[Symbol.dispose]();
  }
});

test("an App's open preview takes each write of its draft as core pushes the build, asking core for none, two quick writes ending on the newest", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Tally ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    // Its version has its card picture: the workspace takes none.
    await api.apps.setPicture(app.id, 1, cardPicture);
    const subject = { kind: "app" as const, id: app.id };
    const write = async (button: string): Promise<void> => {
      const { revision } = await api.drafts.get(subject);
      await api.drafts.write(subject, revision, {
        "src/routes/index.tsx": tallyPage(button),
      });
    };
    await write("Count");

    // What the page asks of the App's preview, by method, from the moment
    // its frame shows. The frame's start is told to core once it is under
    // way, without waiting (`started`, preview-host.ts), so its report may
    // pass before the frame shows or after: never counted. Another start
    // would be a frame opened again, and is.
    const asked: string[] = [];
    let showing = false;
    let startTold = false;
    const page = await pageOf(builder);
    await page.routeWebSocket("**/rpc", (socket) => {
      const toCore = socket.connectToServer();
      socket.onMessage((message) => {
        const method = /"apps","preview","(?<method>\w+)"/u.exec(
          String(message)
        )?.groups?.method;
        if (method === "started" && !startTold) {
          startTold = true;
        } else if (showing && method !== undefined) {
          asked.push(method);
        }
        toCore.send(message);
      });
      toCore.onMessage((message) => {
        socket.send(message);
      });
    });
    await page.goto(`/apps/${app.id}`);
    const frame = page
      .getByRole("region", { name: `${name}, your version` })
      .frameLocator("iframe");
    await expect(
      frame.getByRole("button", { name: "Count", exact: true })
    ).toBeVisible({
      timeout: 30_000,
    });
    showing = true;
    await frame.getByRole("button", { name: "Count", exact: true }).click();
    await expect(frame.getByRole("status")).toHaveText("1 in the App");

    // A write: the frame takes it in place, keeping what it holds.
    await write("Count again");
    await expect(
      frame.getByRole("button", { name: "Count again", exact: true })
    ).toBeVisible();
    await expect(frame.getByRole("status")).toHaveText("1 in the App");

    // Two writes one right after the other: the frame ends on the newest.
    await write("Count more");
    await write("Count most");
    await expect(
      frame.getByRole("button", { name: "Count most", exact: true })
    ).toBeVisible();
    await expect(
      frame.getByRole("button", { name: "Count more", exact: true })
    ).toHaveCount(0);
    await expect(frame.getByRole("status")).toHaveText("1 in the App");

    // Of the preview, the page read only whether a write emptied its test
    // data, after each write: no build asked for, no frame opened again.
    expect(
      asked.filter((method) => method !== "testDataEmptied")
    ).toStrictEqual([]);
  } finally {
    core[Symbol.dispose]();
  }
});

test("an App's preview takes a write that adds its page's first chart in place, the kit's chart file loading then, pinned by the frame's import map, and the page keeping what it holds", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Desk ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    // Its version has its card picture: the workspace takes none, so the
    // preview's frame is the only one to load a document.
    await api.apps.setPicture(app.id, 1, cardPicture);
    const subject = { kind: "app" as const, id: app.id };
    const unwritten = await api.drafts.get(subject);
    const { revision } = await api.drafts.write(subject, unwritten.revision, {
      "src/routes/index.tsx": countingPage(false),
    });

    // Each frame document the page loads, and each kit file a frame asks
    // for, with what core answered.
    const page = await pageOf(builder);
    let documents = 0;
    const kitFiles: { url: string; status: number }[] = [];
    page.on("response", (response) => {
      const { pathname } = new URL(response.url());
      if (pathname === "/_grasp/open") {
        documents += 1;
      }
      if (pathname.startsWith("/_kit/")) {
        kitFiles.push({ url: response.url(), status: response.status() });
      }
    });
    await page.goto(`/apps/${app.id}`);
    const frame = page
      .getByRole("region", { name: `${name}, your version` })
      .frameLocator("iframe");
    await expect(frame.getByRole("status")).toHaveText("0 clicked", {
      timeout: 30_000,
    });
    await frame.getByRole("button", { name: "Add one" }).click();
    await frame.getByRole("button", { name: "Add one" }).click();
    await expect(frame.getByRole("status")).toHaveText("2 clicked");
    const loadedFirst = kitFiles.length;

    // The first chart: its kit file, which the frame didn't load, comes
    // in with the write, the frame and its count as they were.
    await api.drafts.write(subject, revision, {
      "src/routes/index.tsx": countingPage(true),
    });
    await expect(frame.locator(".recharts-bar-rectangle")).toBeVisible({
      timeout: 30_000,
    });
    await expect(frame.getByRole("status")).toHaveText("2 clicked");
    // Loaded as the browser checked it against the integrity the frame's
    // import map names: a file that failed it would not run.
    const loadedThen = kitFiles.slice(loadedFirst);
    expect({
      documents,
      loadedThen: loadedThen.length > 0,
      served: loadedThen.every(({ status }) => status === 200),
    }).toStrictEqual({ documents: 1, loadedThen: true, served: true });
  } finally {
    core[Symbol.dispose]();
  }
});

test("an App's chat closes where the window has no room for it beside the App, which it would cover", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Narrow ${crypto.randomUUID().slice(0, 8)}`;
  let appId = "";
  try {
    ({ id: appId } = await api.apps.create({ name }));
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(builder);
  // Wider than a phone, too narrow for the App and its chat side by side.
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto(`/apps/${appId}`);
  const app = page.getByRole("heading", { name: "What should this App do?" });
  await expect(app).toBeVisible();

  // Opened by the card's own button, it lies over the App; its Close and
  // Escape each take it away again.
  const chat = page.getByRole("region", { name: "Chat" });
  const toggle = page.getByRole("button", { name: "Show or hide the chat" });
  await toggle.click();
  await expect(chat).toBeVisible();
  await chat.getByRole("button", { name: "Close" }).click();
  await expect(chat).toBeHidden();
  await expect(app).toBeVisible();
  await toggle.click();
  await expect(chat).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chat).toBeHidden();
  await expect(app).toBeVisible();
});

test("a published App's preview takes its chat's first change in place, and each after it, of its page, its server code and its data model: one frame throughout, keeping what its page holds", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chatPreview");
  const { core, api } = apiOf(builder);
  const name = `Contacts ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    // Published, and nothing changed over it yet: its draft, as the
    // version switch opens it.
    await publishApp(api, app.id, contactsApp);
    await api.apps.setPicture(app.id, 1, cardPicture);
    const page = await pageOf(builder);
    await page.goto(`/apps/${app.id}?env=draft`);
    // The builder's own version, the frame each change must come into.
    const preview = page.getByRole("region", { name: `${name}, your version` });
    const frame = preview.frameLocator("iframe");
    const field = frame.getByLabel("Contact's name");
    await expect(field).toBeVisible({ timeout: 30_000 });

    // The frame element and its document, marked: a frame started afresh
    // is a new document, and a new element a new frame.
    const element = await preview.locator("iframe").elementHandle();
    const document = await element?.contentFrame();
    if (element === null || document === null || document === undefined) {
      throw new Error("The preview has no frame");
    }
    await element.evaluate((node) => {
      node.dataset.marked = "";
    });
    await document.evaluate(() => {
      Reflect.set(globalThis, "marked", true);
    });
    /** Whether the frame is the one marked, its document too. */
    const sameFrame = async (): Promise<boolean> =>
      (await element.evaluate(
        (node) => node.isConnected && Object.hasOwn(node.dataset, "marked")
      )) &&
      (await document.evaluate(
        () => Reflect.get(globalThis, "marked") === true
      ));

    const chat = await openSideChat(page);
    // Its page: the button's new words come in, what was typed stays.
    await field.fill("Ada");
    await askOnceIdle(chat, modelScripts.changesContacts.opener);
    await expect(chat.getByText(contactsChanged.page)).toBeVisible({
      timeout: 30_000,
    });
    const add = frame.getByRole("button", { name: "Add this contact" });
    await expect(add).toBeVisible({ timeout: 10_000 });
    await expect(field).toHaveValue("Ada");
    expect(await sameFrame()).toBe(true);
    await add.click();
    const contacts = frame
      .getByRole("list", { name: "Contacts" })
      .getByRole("listitem");
    await expect(contacts).toHaveText(["Ada"]);

    // Its server code: the list is read again on the new code.
    await field.fill("Grace");
    await askOnceIdle(chat, "Show the names in capitals.");
    await expect(chat.getByText(contactsChanged.server)).toBeVisible({
      timeout: 30_000,
    });
    await expect(contacts).toHaveText(["ADA"], { timeout: 10_000 });
    await expect(field).toHaveValue("Grace");
    expect(await sameFrame()).toBe(true);

    // Its data model: the frame takes it as it is, and adds on it.
    await askOnceIdle(chat, "Give each contact an email.");
    await expect(chat.getByText(contactsChanged.model)).toBeVisible({
      timeout: 30_000,
    });
    await add.click();
    await expect(contacts).toHaveText(["ADA", "GRACE"], { timeout: 10_000 });
    expect(await sameFrame()).toBe(true);
  } finally {
    core[Symbol.dispose]();
  }
});
