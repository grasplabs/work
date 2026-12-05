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
//   browser.
// - An App's short link (`/<link>`) no longer opens it.
// - An install's admin can't tell from their browser whether its Apps'
//   address is reached (on its own premises, there is no router of ours).

/**
 * A page that says what this address kept (`kept`), keeps its own address
 * there on a click, and says whether it reached Grasp's own address.
 */
const keeping = testApp(
  { name: "Keeper", tables: {} },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@grasp-os/app-kit/components/button";
import { useState } from "react";

const Keeper = () => {
  const [kept, setKept] = useState(localStorage.getItem("kept") ?? "nothing");
  const [grasp, setGrasp] = useState("not asked");
  return (
    <main className="flex flex-col gap-2 p-4">
      <h2 className="text-lg font-medium">Keeper</h2>
      <p role="status" aria-label="Kept">{kept}</p>
      <p role="status" aria-label="Grasp">{grasp}</p>
      <Button
        onClick={() => {
          localStorage.setItem("kept", location.origin);
          setKept(location.origin);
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
