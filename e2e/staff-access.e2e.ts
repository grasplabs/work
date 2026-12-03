import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import {
  apiOf,
  signInConfiguredAdmin,
  signInStaff,
  signInTo,
} from "./people.ts";

// Grasp's staff on the company's Grasp (core's staff-access.ts): while
// its admins let them in, a staff member signs in as an admin, lands where
// an admin does and changes what an admin changes; once an admin turns
// Grasp staff access off, their open tab is signed out at once.

test("Grasp's staff sign in as an admin while the company lets them, and are signed out once its admin turns that off", async ({
  browser,
  cspViolations,
}) => {
  const admin = await signInConfiguredAdmin();
  const staff = await signInStaff();
  const asAdmin = await browser.newContext();
  const asStaff = await browser.newContext();
  await signInTo(asAdmin, admin);
  await signInTo(asStaff, staff);
  const adminPage = await asAdmin.newPage();
  const staffPage = await asStaff.newPage();
  try {
    await adminPage.goto("/");
    await staffPage.goto("/");
    await expect(staffPage).toHaveURL(new URL(adminPage.url()).pathname);

    // An admin's change: people's own agents, off and on again.
    await staffPage.goto("/settings/workspace");
    const ownAgents = staffPage.getByRole("switch", {
      name: "Let people make agents of their own",
    });
    await ownAgents.click();
    await expect(ownAgents).toHaveAttribute("aria-checked", "false");
    await ownAgents.click();
    await expect(ownAgents).toHaveAttribute("aria-checked", "true");
    // The one they can't: whether Grasp's staff may be here.
    await expect(
      staffPage.getByRole("switch", { name: "Let Grasp staff sign in" })
    ).toBeDisabled();

    await adminPage.goto("/settings/workspace");
    await adminPage
      .getByRole("switch", { name: "Let Grasp staff sign in" })
      .click();
    await expect(
      adminPage.getByText("Grasp's team can't sign in.")
    ).toBeVisible();
    await expect(
      staffPage.getByRole("link", { name: "Sign in with a code" })
    ).toBeVisible();
  } finally {
    // Back on for the tests after, whatever came of this one.
    const { core, api } = apiOf(admin);
    try {
      await api.orgSettings.updateStaffAccess({ on: true });
    } finally {
      core[Symbol.dispose]();
    }
    await asAdmin.close();
    await asStaff.close();
  }
  expect(cspViolations).toStrictEqual([]);
});
