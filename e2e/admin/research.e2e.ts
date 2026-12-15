import { expect, test } from "@playwright/test";

test("staff create a persona, issue one personal link for it, find the participant and confirm revocation and deletion", async ({
  page,
  request,
}) => {
  // An interviewer version to issue the link with (apps/admin/test/e2e-worker.ts).
  const seeded = await request.post("/__e2e/seed-research");
  expect(seeded.ok()).toBeTruthy();
  const persona = `Ines ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/personas", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New persona" }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Name").fill(persona);
  await editor.getByLabel("Background").fill("Runs the monthly close.");
  await editor.getByRole("button", { name: "Add fact" }).first().click();
  await editor
    .getByLabel("Fact", { exact: true })
    .fill("Closes the books on day five");
  await editor.getByRole("button", { name: "Create persona" }).click();
  await expect(page.getByRole("link", { name: persona })).toBeVisible();

  const name = `Maya ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/interviews", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Personal link" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Persona")
    .selectOption({ label: `${persona} (revision 1)` });
  await dialog.getByLabel("Variant").selectOption("reserved");
  await dialog.getByLabel("Participant name").fill(name);
  await dialog.getByRole("button", { name: "Create link" }).click();
  // The interview's own address, its token only in the fragment.
  await expect(dialog.getByLabel("Personal link")).toHaveValue(
    /^https:\/\/research\.test\/interviews\/[\da-f-]{36}#[\w-]{43}$/u
  );
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("searchbox", { name: "Search interviews" }).fill(name);
  const participant = page.getByRole("link", { name: `Open ${name}` });
  await participant.click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(
    page.getByText("Reserved variant", { exact: false })
  ).toBeVisible();
  await page.getByRole("button", { name: "Revoke link" }).click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole("button", { name: "Revoke link" }).click();
  await confirmation.getByRole("button", { name: "Revoke link" }).click();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete interview" }).click();
  await confirmation.getByRole("button", { name: "Delete interview" }).click();
  await expect(
    page.getByRole("button", { name: "Personal link" })
  ).toBeVisible();
  await expect(participant).toHaveCount(0);
});
