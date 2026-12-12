import { expect, test } from "@playwright/test";

test("staff issue one personal link, find the participant and confirm revocation and deletion", async ({
  page,
}) => {
  const name = `Maya ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/interview-lab", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New invite" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Participant name").fill(name);
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByLabel("Personal link")).toHaveValue(
    /^https:\/\/interviews\.test\//u
  );
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("searchbox", { name: "Search interviews" }).fill(name);
  const participant = page.getByRole("link", { name: `Open ${name}` });
  await participant.click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("button", { name: "Revoke link" }).click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole("button", { name: "Revoke link" }).click();
  await confirmation.getByRole("button", { name: "Revoke link" }).click();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete interview" }).click();
  await confirmation.getByRole("button", { name: "Delete interview" }).click();
  await expect(page.getByRole("button", { name: "New invite" })).toBeVisible();
  await expect(participant).toHaveCount(0);
});
