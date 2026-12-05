import { expect } from "@playwright/test";
import type { FrameLocator, Page } from "@playwright/test";

import { testApp } from "../apps/core/test/app-definitions.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, release, signInTo } from "./people.ts";
import type { Person } from "./people.ts";
import { origin } from "./stack.ts";

// Every App, and its draft's preview, at an address of its own (core's
// app-hosts.ts), each its own origin apart from Grasp's, shown in Grasp's
// frame: as a browser keeps them apart. Run in every engine: WebKit keeps
// no cookie of another site by default, so there the frame's own works
// with third-party cookies blocked. The ways it could fail:
//
// - What a published App keeps reaches its draft, or the reverse, or
//   Grasp's own page.
// - The frame reaches Grasp's own address.
// - A frame whose cookie is gone stays broken.
// - What an App kept stays for the next person who opens it in the same
//   browser, a frame closed while it forgot included.
// - An App's short link (`/<link>`) no longer opens it.
// - An install's admin can't tell from their browser whether its Apps'
//   address is reached (on its own premises, there is no router of ours).

/**
 * A page that says what this address kept (`kept`), keeps its own address
 * there on a click, in its storage and in a database it then holds open,
 * and writes it back every moment as long as it runs, and says whether it
 * reached Grasp's own address.
 */
const keeping = testApp(
  { name: "Keeper", tables: {} },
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
  return (
    <main className="flex flex-col gap-2 p-4">
      <h2 className="text-lg font-medium">Keeper</h2>
      <p role="status" aria-label="Kept">{kept}</p>
      <p role="status" aria-label="Grasp">{grasp}</p>
      <p role="status" aria-label="Database">{database}</p>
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
  await page.goto(`/apps/${app}`);
  return await shown(
    page
      .getByRole("region", { name: /, your version$/u })
      .frameLocator("iframe")
  );
};

test("an App and its draft each keep what they keep apart, reach nothing of Grasp's, and open again with their cookie gone", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("appPage");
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
  const { builder, user } = peopleIn("appPage");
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
  const person = page.getByRole("button", { name: /^Person /u });
  await person.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(person).toHaveCount(0);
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
  const { colleague, user } = peopleIn("appPage");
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
  const address = new URL(
    page
      .frames()
      .find((each) => each.url().includes("/_grasp/open"))
      ?.url() ?? ""
  ).origin;

  // Someone else in this browser. Their frame is closed after it began
  // entering, before it finished forgetting: it never says it is done.
  await signInTo(page.context(), user);
  await page.route("**/_grasp/entered", async (route) => {
    await route.abort();
  });
  await page.goto(`/apps/${app}/full`);
  await expect(
    page.getByText("This page couldn't open. Try again.", { exact: true })
  ).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/_grasp/entered");
  // What it hadn't got to yet is still at the address.
  await page.evaluate((check) => {
    const reader = document.createElement("iframe");
    reader.src = check;
    document.body.append(reader);
  }, `${address}/_grasp/check`);
  await expect
    .poll(() => page.frames().some((each) => each.url().startsWith(address)))
    .toBeTruthy();
  await page
    .frames()
    .find((each) => each.url().startsWith(address))
    ?.evaluate(() => {
      localStorage.setItem("kept", "left over");
    });

  // Their next open isn't entered, so it forgets before the App runs.
  const theirs = await publishedOn(page, app);

  await expect(theirs.getByRole("status", { name: "Kept" })).toHaveText(
    "nothing"
  );
});

test("signing out forgets what an App kept, its open database too, while its frame is still on the page", async ({
  pageOf,
}) => {
  // Made by someone no other test here signs out, for someone signed
  // out by no test before this one, who uses it.
  const { colleague, user } = peopleIn("appPage");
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
  const address = new URL(
    page
      .frames()
      .find((each) => each.url().includes("/_grasp/open"))
      ?.url() ?? ""
  ).origin;

  // Signed out with the App's frame, and its database, still open.
  const person = page.getByRole("button", { name: /^Person /u });
  await person.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(person).toHaveCount(0);

  // What the App's address holds now, read at its own origin, under
  // Grasp's page as its frames are: its check page reads nothing itself.
  await page.evaluate((check) => {
    const reader = document.createElement("iframe");
    reader.src = check;
    document.body.append(reader);
  }, `${address}/_grasp/check`);
  await expect
    .poll(() => page.frames().some((each) => each.url().startsWith(address)))
    .toBeTruthy();
  const reader = page.frames().find((each) => each.url().startsWith(address));
  const left = await reader?.evaluate(async () => {
    const databases = await indexedDB.databases();
    return {
      databases: databases.map(({ name }) => name),
      storage: localStorage.length,
    };
  });

  expect(left).toStrictEqual({ databases: [], storage: 0 });
});

test("an admin of an install on its own premises checks from their browser that Apps' addresses are reached", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("settings");
  const page = await pageOf(admin);
  await page.goto("/settings/workspace");

  // Its check frames the address's own page, which runs in an origin of
  // none and says it was reached.
  await page.getByRole("button", { name: "Check from this browser" }).click();

  await expect(
    page.getByText("This browser reaches Apps at this address.")
  ).toBeVisible();
});
