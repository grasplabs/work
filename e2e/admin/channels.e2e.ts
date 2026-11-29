import { expect, test } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";
import { z } from "zod";

/**
 * How long a deploy of one client may take: its operation against the
 * fake Cloudflare API (apps/admin/test/e2e-worker.ts), on a loaded machine.
 */
const deployMs = 90_000;

/** What the admin's seed made (apps/admin/test/e2e-seed.ts). */
const seededSchema = z.object({
  clientId: z.string(),
  releaseId: z.string(),
  previousReleaseId: z.string(),
});

/**
 * A new placed client on Stable, the only active one, running Stable's
 * release, with a newer one on Edge.
 */
const seed = async (
  request: APIRequestContext
): Promise<z.infer<typeof seededSchema>> => {
  const response = await request.post("/__e2e/seed");
  expect(response.status()).toBe(200);
  return seededSchema.parse(await response.json());
};

/**
 * Opens `path` once its page is hydrated: the admin renders on the
 * server first, and a click before its scripts ran sends the form natively.
 */
const visit = async (page: Page, path: string): Promise<void> => {
  await page.goto(path, { waitUntil: "networkidle" });
};

/** A channel's part on Platform, named by its heading. */
const channel = (page: Page, name: "Edge" | "Beta" | "Stable") =>
  page.getByRole("region", { name, exact: true });

/** Sets Beta to `releaseId` from its panel on Platform. */
const promoteBeta = async (page: Page, releaseId: string): Promise<void> => {
  await visit(page, "/platform");
  const panel = channel(page, "Beta");
  await panel.getByLabel("Release for Beta").selectOption(releaseId);
  await panel.getByRole("button", { name: "Promote" }).click();
  // Every company on the channel moves: it asks first, naming the move.
  const asked = page.getByRole("alertdialog", {
    name: `Promote ${releaseId} to Beta?`,
  });
  await asked.getByRole("button", { name: "Promote" }).click();
  await expect(panel.getByRole("link", { name: releaseId })).toBeVisible();
};

/**
 * Asks to set Stable to `releaseId` (`move` in the question's words) from
 * its panel on Platform, sees it wait as `waiting` says it, with only
 * Withdraw for whoever asked, and has a second staff member approve it.
 */
const promoteStable = async (
  page: Page,
  request: APIRequestContext,
  releaseId: string,
  move: string,
  waiting: string
): Promise<void> => {
  await visit(page, "/platform");
  const panel = channel(page, "Stable");
  await panel.getByLabel("Release for Stable").selectOption(releaseId);
  await panel.getByRole("button", { name: "Promote" }).click();
  const asked = page.getByRole("alertdialog", { name: `Ask to ${move}?` });
  await asked.getByRole("button", { name: "Ask for approval" }).click();
  await expect(panel.getByText(waiting)).toBeVisible();
  // Whoever asked can't approve it: Review shows Withdraw alone.
  await panel.getByRole("button", { name: "Review" }).click();
  const review = page.getByRole("dialog", { name: waiting });
  await expect(review.getByRole("button", { name: "Withdraw" })).toBeVisible();
  await expect(review.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await review.getByRole("button", { name: "Close" }).first().click();
  const approved = await request.post("/__e2e/approve");
  expect(approved.status()).toBe(204);
  await visit(page, "/platform");
  await expect(panel.getByRole("link", { name: releaseId })).toBeVisible();
};

/**
 * Waits until Stable's panel says its one company runs its release,
 * ticking the reconciler as the admin's cron does and reading the page
 * again.
 */
const stableUpToDate = async (
  page: Page,
  request: APIRequestContext
): Promise<void> => {
  await expect(async () => {
    const ticked = await request.post("/__e2e/tick");
    expect(ticked.status()).toBe(204);
    await visit(page, "/platform");
    await expect(
      channel(page, "Stable").getByRole("meter", {
        name: "Companies up to date",
      })
    ).toHaveAttribute("aria-valuetext", "1 of 1 up to date", {
      timeout: 1000,
    });
  }).toPass({ timeout: deployMs });
};

/** The client's Setup in the admin, on `tab`. */
const setupOf = (clientId: string, tab: string): string =>
  `/organizations/${clientId}/setup?tab=${tab}`;

test("staff promote a release from Edge to Beta to Stable, approved by a second, and its company takes it", async ({
  page,
  request,
}) => {
  const { clientId, releaseId, previousReleaseId } = await seed(request);
  await visit(page, "/platform");
  // Stable takes only what Beta had: the new release isn't offered yet.
  await expect(
    channel(page, "Stable").getByRole("option", { name: releaseId })
  ).toHaveCount(0);

  await promoteBeta(page, releaseId);
  await promoteStable(
    page,
    request,
    releaseId,
    `promote ${releaseId} to Stable`,
    `Move Stable from ${previousReleaseId} to ${releaseId}`
  );

  await stableUpToDate(page, request);
  await visit(page, setupOf(clientId, "releases"));
  await expect(
    page.getByRole("definition").filter({ hasText: releaseId }).first()
  ).toBeVisible();
  // The promotions are on record, newest first.
  await visit(page, "/platform");
  await expect(
    page
      .getByRole("region", { name: "Recent changes" })
      .getByRole("listitem")
      .first()
  ).toContainText(`Stable set to ${releaseId}`);
});

test("staff set Stable back to the release it had, and its company goes back to it", async ({
  page,
  request,
}) => {
  const { clientId, releaseId, previousReleaseId } = await seed(request);
  await promoteBeta(page, releaseId);
  await promoteStable(
    page,
    request,
    releaseId,
    `promote ${releaseId} to Stable`,
    `Move Stable from ${previousReleaseId} to ${releaseId}`
  );
  await stableUpToDate(page, request);

  await promoteStable(
    page,
    request,
    previousReleaseId,
    `set Stable back to ${previousReleaseId}`,
    `Move Stable from ${releaseId} to ${previousReleaseId}`
  );

  await stableUpToDate(page, request);
  await visit(page, setupOf(clientId, "releases"));
  await expect(
    page.getByRole("definition").filter({ hasText: previousReleaseId }).first()
  ).toBeVisible();
});
