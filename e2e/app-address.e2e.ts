import { expect } from "@playwright/test";
import type { Frame, FrameLocator, Page } from "@playwright/test";

import { testApp } from "../apps/core/test/app-definitions.ts";
import { keepsNoAppCookie, skipWhereAppFramesCantOpen } from "./app-frames.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, release, signInTo } from "./people.ts";
import type { Person } from "./people.ts";
import { origin } from "./stack.ts";

// Every App, and its draft's preview, at an address of its own (core's
// apps/pages/address-route.ts), each its own origin apart from Grasp's, shown
// in Grasp's frame: as a browser keeps them apart. Run in every engine. The
// frame's own cookie is partitioned, which Chromium, Firefox, Playwright's
// WebKit on macOS and Safari 26.2 or later keep for a frame on another site;
// Playwright's WebKit on Linux doesn't, so the journeys that open an App are
// skipped there (app-frames.ts). The ways it could fail:
//
// - What a published App keeps reaches its draft, or the reverse, or
//   Grasp's own page.
// - The frame reaches Grasp's own address.
// - A frame whose cookie is gone stays broken.
// - What an App kept stays for the next person who opens it in the same
//   browser, a frame closed while it forgot included.
// - An App's short link (`/<link>`) no longer opens it.
// - What a tab kept at an App's address (its `sessionStorage`, its
//   window's name), which an entry in another tab never reaches, shown to
//   the next person who opens the App in that tab.

/**
 * A page that says what this address kept (`kept`), keeps its own address
 * there on a click, in its storage and in a database it then holds open,
 * and writes it back every moment as long as it runs, and says whether it
 * reached Grasp's own address.
 */
const keeping = testApp(
  { tables: {} },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@grasp-os/app-kit/components/button";
import { useState } from "react";

/** The database the page keeps open once it wrote to it. */
let held: IDBDatabase | undefined;

const Keeper = () => {
  const [kept, setKept] = useState(localStorage.getItem("kept") ?? "nothing");
  const [grasp, setGrasp] = useState("not asked");
  const [database, setDatabase] = useState("nothing");
  const [inTab, setInTab] = useState(
    sessionStorage.getItem("kept") ?? "nothing"
  );
  const [named, setNamed] = useState(
    window.name === "" ? "nothing" : window.name
  );
  return (
    <main className="flex flex-col gap-2 p-4">
      <h2 className="text-lg font-medium">Keeper</h2>
      <p role="status" aria-label="Kept">{kept}</p>
      <p role="status" aria-label="Grasp">{grasp}</p>
      <p role="status" aria-label="Database">{database}</p>
      <p role="status" aria-label="In tab">{inTab}</p>
      <p role="status" aria-label="Window name">{named}</p>
      <Button
        onClick={() => {
          localStorage.setItem("kept", location.origin);
          setInterval(() => {
            localStorage.setItem("kept", location.origin);
          }, 20);
          setKept(location.origin);
          const opening = indexedDB.open("keeper", 1);
          opening.onupgradeneeded = () => {
            opening.result.createObjectStore("kept");
          };
          opening.onsuccess = () => {
            held = opening.result;
            const writing = held.transaction("kept", "readwrite");
            writing.objectStore("kept").put(location.origin, "kept");
            writing.oncomplete = () => setDatabase("written");
          };
        }}
      >
        Keep
      </Button>
      <Button
        onClick={() => {
          sessionStorage.setItem("kept", location.origin);
          window.name = location.origin;
          setInTab(location.origin);
          setNamed(location.origin);
        }}
      >
        Mark this tab
      </Button>
      <Button
        onClick={() => {
          void fetch("${origin}/api/auth/get-session").then(
            () => setGrasp("reached"),
            () => setGrasp("refused")
          );
        }}
      >
        Reach Grasp
      </Button>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Keeper });
`,
  }
);

/**
 * A frame, beside the page's own, at App `app`'s published address, whose
 * document `by` opens but never enters (the page's start never comes):
 * one of the address's own origin, which keeps, forgets and runs nothing
 * itself, for the test to read or write what the address keeps in this
 * browser, under Grasp's page as the App's frames are.
 */
const readerAt = async (page: Page, by: Person, app: string) => {
  const { core, api } = apiOf(by);
  let frame: { address: string; code: string };
  try {
    ({ frame } = await api.pages.open(app));
  } finally {
    core[Symbol.dispose]();
  }
  const src = `${frame.address}/_grasp/open?code=${frame.code}&load=reader`;
  await page.evaluate((address) => {
    const reader = document.createElement("iframe");
    reader.src = address;
    document.body.append(reader);
  }, src);
  // Found by its load: its start-up script takes the spent code from its
  // address.
  const isReader = (each: Frame): boolean =>
    each.url().startsWith(frame.address) &&
    new URL(each.url()).searchParams.get("load") === "reader";
  await expect.poll(() => page.frames().some(isReader)).toBeTruthy();
  const reader = page.frames().find(isReader);
  if (reader === undefined) {
    throw new Error("The reader's frame never opened.");
  }
  await reader.waitForLoadState();
  return reader;
};

/** A builder's new App, live with the keeper page. */
const keeperOf = async (builder: Person): Promise<string> => {
  const { core, api } = apiOf(builder);
  try {
    const { id } = await api.apps.create({
      name: `Keeper ${crypto.randomUUID()}`,
      description: "Keeps",
    });
    await release(api, id, keeping);
    return id;
  } finally {
    core[Symbol.dispose]();
  }
};

/** The App's frame on `page`, once its page shows. */
const shown = async (
  frame: FrameLocator,
  timeout = 30_000
): Promise<FrameLocator> => {
  await expect(frame.getByRole("heading", { name: "Keeper" })).toBeVisible({
    timeout,
  });
  return frame;
};

/** The published App, as its builder opens it whole. */
const publishedOn = async (page: Page, app: string): Promise<FrameLocator> => {
  await page.goto(`/apps/${app}/full`);
  return await shown(page.frameLocator('iframe[title="App"]'));
};

/** The App's draft, in its builder's workspace. */
const draftOn = async (page: Page, app: string): Promise<FrameLocator> => {
  await page.goto(`/apps/${app}?env=draft`);
  return await shown(
    page
      .getByRole("region", { name: /, your version$/u })
      .frameLocator("iframe")
  );
};

test("an App and its draft each keep what they keep apart, reach nothing of Grasp's, and open again with their cookie gone", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { builder } = peopleIn("appAddress");
  const app = await keeperOf(builder);
  const page = await pageOf(builder);

  const published = await publishedOn(page, app);
  await published.getByRole("button", { name: "Keep" }).click();
  await expect(published.getByRole("status", { name: "Kept" })).not.toHaveText(
    "nothing"
  );
  const publishedAddress = await published
    .getByRole("status", { name: "Kept" })
    .textContent();
  await published.getByRole("button", { name: "Reach Grasp" }).click();
  await expect(published.getByRole("status", { name: "Grasp" })).toHaveText(
    "refused"
  );

  // Its draft, at an address of its own: nothing of the published App's.
  const draft = await draftOn(page, app);
  await expect(draft.getByRole("status", { name: "Kept" })).toHaveText(
    "nothing"
  );
  // Nor Grasp's own page.
  expect(await page.evaluate(() => localStorage.getItem("kept"))).toBeNull();

  // Grasp's page loaded again: the frame opens with a new code, for the
  // same session, and what it kept is there.
  await publishedOn(page, app);
  await page.reload();
  const reloaded = await shown(page.frameLocator('iframe[title="App"]'));
  await expect(reloaded.getByRole("status", { name: "Kept" })).toHaveText(
    publishedAddress ?? ""
  );

  // Its cookie gone from this browser, as clearing cookies does (Firefox
  // clears an App's, kept for Grasp's page alone, only with all of them):
  // signed in again, the next open gives it one again, and, as the address
  // can't tell whose session kept what it holds, it forgets it first.
  await page.context().clearCookies();
  await signInTo(page.context(), builder);
  const reopened = await publishedOn(page, app);
  await expect(reopened.getByRole("status", { name: "Kept" })).toHaveText(
    "nothing"
  );
  expect(new URL(publishedAddress ?? "").origin).not.toBe(origin);
});

test("what an App kept in a browser never reaches the next person who opens it there, through its short link too", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { builder, user } = peopleIn("appAddress");
  const app = await keeperOf(builder);
  const link = `keeper-${crypto.randomUUID().slice(0, 8)}`;
  const { core, api } = apiOf(builder);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await api.apps.setLink(app, link);
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(builder);
  const published = await publishedOn(page, app);
  await published.getByRole("button", { name: "Keep" }).click();
  await expect(published.getByRole("status", { name: "Kept" })).not.toHaveText(
    "nothing"
  );

  // Signed out on the page, then someone else signs in on the same browser.
  await page.goto("/");
  const person = page.getByRole("button", { name: "Person", exact: true });
  await person.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Log in to Grasp" })
  ).toBeVisible();
  await signInTo(page.context(), user);
  // Through the App's short link, as a person shares it: to the App in
  // Grasp, and its frame at the App's own address.
  await page.goto(`/${link}`);
  await expect(page).toHaveURL(new RegExp(`/apps/${app}$`, "u"));
  const theirs = await shown(page.frameLocator('iframe[title="App"]'));

  await expect(theirs.getByRole("status", { name: "Kept" })).toHaveText(
    "nothing"
  );
});

test("a frame closed before it finished forgetting what the last person kept leaves its address unentered, and the next open forgets it all the same", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { colleague, user } = peopleIn("appAddress");
  const app = await keeperOf(colleague);
  const { core, api } = apiOf(colleague);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(colleague);
  const published = await publishedOn(page, app);
  await published.getByRole("button", { name: "Keep" }).click();
  await expect(published.getByRole("status", { name: "Kept" })).not.toHaveText(
    "nothing"
  );
  // Someone else in this browser. Their frame is closed after it began
  // entering, before it finished forgetting: it never says it is done.
  await signInTo(page.context(), user);
  await page.route("**/_grasp/entered", async (route) => {
    await route.abort();
  });
  await page.goto(`/apps/${app}/full`);
  await expect(
    page.getByRole("heading", { name: "This app couldn't load right now" })
  ).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/_grasp/entered");
  // What it hadn't got to yet is still at the address.
  const reader = await readerAt(page, colleague, app);
  await reader.evaluate(() => {
    localStorage.setItem("kept", "left over");
  });

  // Their next open isn't entered, so it forgets before the App runs.
  const theirs = await publishedOn(page, app);

  await expect(theirs.getByRole("status", { name: "Kept" })).toHaveText(
    "nothing"
  );
});

test("a tab that used an App as one person shows the next one nothing it kept there, though their entry came from another tab", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { colleague, user } = peopleIn("appAddress");
  const app = await keeperOf(colleague);
  const { core, api } = apiOf(colleague);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(colleague);
  const published = await publishedOn(page, app);
  await published.getByRole("button", { name: "Mark this tab" }).click();
  // Opened again in this tab, it finds what it kept in the tab.
  await page.reload();
  const again = await shown(page.frameLocator('iframe[title="App"]'));
  await expect(again.getByRole("status", { name: "In tab" })).not.toHaveText(
    "nothing"
  );

  // Someone else in this browser, who opens the App in another tab first:
  // their entry forgets what the address kept, all but this tab's own.
  // Each engine here clears this tab's too with the entry's
  // `Clear-Site-Data`, which the frame doesn't count on: left out, as a
  // browser that doesn't would.
  await signInTo(page.context(), user);
  const other = await page.context().newPage();
  await other.route("**/_grasp/enter", async (route) => {
    // As the browser asks, which an intercepted request leaves out.
    const response = await route.fetch({
      headers: {
        ...route.request().headers(),
        "sec-fetch-dest": "empty",
        "sec-fetch-site": "same-origin",
      },
    });
    const headers = Object.fromEntries(
      Object.entries(response.headers()).filter(
        ([name]) => name !== "clear-site-data"
      )
    );
    await route.fulfill({ response, headers });
  });
  await publishedOn(other, app);
  // Then in this tab, which their cookie now enters at once.
  await page.reload();
  const theirs = await shown(page.frameLocator('iframe[title="App"]'));

  await expect(theirs.getByRole("status", { name: "In tab" })).toHaveText(
    "nothing"
  );
  await expect(theirs.getByRole("status", { name: "Window name" })).toHaveText(
    "nothing"
  );
});

test("an App opened in a browser that keeps no cookie of its address says the browser blocks what Apps need, rather than break", async ({
  pageOf,
}) => {
  // Runs in every engine. Playwright's WebKit on Linux keeps no cookie of
  // the App's address itself (app-frames.ts), as Safari before 26.2 does;
  // in every other, the entry's last step is answered as before but its
  // cookie never kept, as in a browser set to block every cookie from
  // another site.
  // Someone no test before this one signs out.
  const { colleague } = peopleIn("appAddress");
  const app = await keeperOf(colleague);
  const page = await pageOf(colleague);
  if (!keepsNoAppCookie()) {
    await page.route("**/_grasp/entered", async (route) => {
      await route.fulfill({ status: 200, json: {} });
    });
  }

  await page.goto(`/apps/${app}/full`);

  await expect(
    page.getByRole("heading", { name: "Apps can't open in this browser" })
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  // Stopped: no document of the App's runs on behind the words.
  await expect(page.locator('iframe[title="App"][src]')).toHaveCount(0);
});

test("signing out forgets what an App kept, its open database too, while its frame is still on the page", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  // Made by someone no other test here signs out, for someone signed
  // out by no test before this one, who uses it.
  const { colleague, user } = peopleIn("appAddress");
  const app = await keeperOf(colleague);
  const { core, api } = apiOf(colleague);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(user);
  await page.goto(`/apps/${app}`);
  const frame = await shown(page.frameLocator('iframe[title="App"]'));
  await frame.getByRole("button", { name: "Keep" }).click();
  await expect(frame.getByRole("status", { name: "Database" })).toHaveText(
    "written"
  );
  // Signed out with the App's frame, and its database, still open.
  const person = page.getByRole("button", { name: "Person", exact: true });
  await person.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Log in to Grasp" })
  ).toBeVisible();

  // What the App's address holds now, read at its own origin.
  const reader = await readerAt(page, colleague, app);
  const left = await reader.evaluate(async () => {
    const databases = await indexedDB.databases();
    return {
      databases: databases.map(({ name }) => name),
      storage: localStorage.length,
    };
  });

  expect(left).toStrictEqual({ databases: [], storage: 0 });
});
