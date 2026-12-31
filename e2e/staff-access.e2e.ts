import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { apiOf, signInConfiguredAdmin, signInStaff } from "./people.ts";

// Grasp's staff on the company's Grasp (core's auth/staff-access.ts): while
// its admins let them in, a staff member signs in as an admin, lands where
// an admin does and changes what an admin changes; once an admin turns
// Grasp staff access off, their open tab is signed out at once.

test("Grasp's staff sign in as an admin while the company lets them, and are signed out once its admin turns that off", async ({
  pageOf,
}) => {
  const admin = await signInConfiguredAdmin();
  const staff = await signInStaff();
  try {
    const adminPage = await pageOf(admin);
    const staffPage = await pageOf(staff);
    // Where an admin lands, staff land.
    await adminPage.goto("/");
    await staffPage.goto("/");
    await expect(adminPage).toHaveURL((url) => url.pathname === "/");
    await expect(staffPage).toHaveURL((url) => url.pathname === "/");

    await staffPage.goto("/settings/chat-apps");
    const outside = staffPage.getByRole("switch", {
      name: "Answer in chat apps",
    });
    await expect(outside).toHaveAttribute("aria-checked", "true");
    await outside.click();
    await staffPage.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(outside).toHaveAttribute("aria-checked", "false");
    // It shows the new state at once, and takes no press while that saves.
    await expect(outside).not.toHaveAttribute("aria-readonly", "true");
    await outside.click();
    await expect(outside).toHaveAttribute("aria-checked", "true");

    await staffPage.goto("/settings/workspace");
    // The one they can't: whether Grasp's staff may be here.
    await expect(
      staffPage.getByRole("switch", { name: "Allow support access" })
    ).toBeDisabled();

    await adminPage.goto("/settings/workspace");
    await adminPage
      .getByRole("switch", { name: "Allow support access" })
      .click();
    await expect(
      adminPage.getByText("Grasp's team cannot sign in")
    ).toBeVisible();
    await expect(
      staffPage.getByRole("link", { name: "Invited as a guest? Use a code" })
    ).toBeVisible();
    // Staff's own sign-in page says why it offers them no way in.
    await staffPage.goto("/sign-in?by=staff");
    await expect(
      staffPage.getByText("Grasp's team can't sign in.")
    ).toBeVisible();
    await expect(
      staffPage.getByRole("button", { name: "Continue with Grasp staff" })
    ).toHaveCount(0);
  } finally {
    // Back on for the tests after, whatever came of this one.
    const { core, api } = apiOf(admin);
    try {
      await api.orgSettings.updateStaffAccess({ on: true });
      const reach = await api.connections.stephenReach();
      if (!reach.on) {
        await api.connections.setStephenReach(true, reach.audience);
      }
    } finally {
      core[Symbol.dispose]();
    }
  }
});
