// Run on a fresh local stack after seed:teammates. The normal e2e stack
// runs release code, which has neither simulated mail nor a local outbox.
import { mkdir } from "node:fs/promises";

import { chromium, expect } from "@playwright/test";

import { origin, signInAs } from "./seed/local.ts";

const cookie = await signInAs("admin@acme.test");
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
});
try {
  await context.addCookies([
    {
      name: "__Host-grasp.session_token",
      value: encodeURIComponent(cookie),
      domain: "localhost",
      path: "/",
      secure: true,
      httpOnly: true,
    },
  ]);
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto(`${origin}/teammates?who=nova`);
  await expect(page.getByRole("link", { name: "Hire Nova" })).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole("link", { name: "Nova", exact: true }).press("Enter");
  await page.getByRole("link", { name: "Hire Nova" }).press("Enter");
  await button("Continue").press("Enter");
  await expect(page.getByLabel("Handle")).toHaveValue("nova");
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Continue").press("Enter");
  await button("A stranger gives orders").click();
  await expect(page.getByText("Nova read it and did nothing.")).toBeVisible();
  await button("Four days of silence").click();
  await button("Femke answers first").click();
  await button("Femke replies").click();
  await button("Approve").click();
  await expect(
    page.getByText("Nothing goes out without your yes.")
  ).toBeVisible();
  await button("Press and hold: Hire Nova").press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Hire Nova" })
    .click();
  await button("Charter").press("Tab");
  await expect(button("Shadow")).toBeFocused();
  await expect(page.getByRole("tooltip")).toContainText(
    "Nova practices without sending anything."
  );
  await page.keyboard.press("Escape");
  await button("Hostile outside email").click();
  await expect(page.getByText("Blocked before any action.")).toBeVisible();
  await button("CC Nova on a thread").click();
  await button("Femke replies").click();
  await expect(button("Approve")).toBeEnabled({ timeout: 30_000 });
  await page.goto(`${origin}/inbox`);
  await button("Approve").click();
  await expect(button("Approve")).toHaveCount(0);
  await page.goto(`${origin}/teammates`);
  await expect(page.getByText("You approved it")).toBeVisible({
    timeout: 30_000,
  });
  await page.getByText("Local outbox").click();
  await expect(
    page.locator("details").getByText("femke@hofstra.test")
  ).toBeVisible();
} finally {
  await mkdir("test-results", { recursive: true });
  await context.tracing.stop({ path: "test-results/teammates.zip" });
  await browser.close();
}
