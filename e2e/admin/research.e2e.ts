import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// A legend can push the whole group to the edge of the dialog while
// the browser still lets Playwright type into the collapsed fields.
const expectUsableField = async (page: Page, field: Locator) => {
  const desktop = page.viewportSize();
  await expect(field).toBeVisible();
  const checkWidth = async () => {
    await expect
      .poll(async () => {
        const bounds = await field.boundingBox();
        return bounds?.width ?? 0;
      })
      .toBeGreaterThan(120);
  };
  await checkWidth();
  if (desktop) {
    await page.setViewportSize({ width: 390, height: 844 });
    await checkWidth();
    await page.setViewportSize(desktop);
  }
};

test("staff add an interviewer version and a persona, issue one personal link with them, find the participant, confirm revocation and deletion, then archive the version", async ({
  page,
}) => {
  // The interviewer version to issue the link with, as staff add it.
  const version = `Stephen ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/settings", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Add version" }).click();
  const adding = page.getByRole("dialog");
  await adding
    .getByLabel("ElevenLabs agent")
    .selectOption({ label: "Research interviewer" });
  await expect(adding.getByText("Privacy settings verified")).toBeVisible();
  await adding.getByLabel("Public label").fill(version);
  await adding.getByRole("button", { name: "Add version" }).click();
  // Its card, named by its label.
  await expect(page.getByRole("region", { name: version })).toContainText(
    "Provider recording off · ≤ 7d retention"
  );

  const persona = `Ines ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/personas", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New persona" }).click();
  const editor = page.getByRole("dialog");
  await expectUsableField(page, editor.getByLabel("Name", { exact: true }));
  await editor.getByLabel("Name").fill(persona);
  await editor.getByLabel("Background").fill("Runs the monthly close.");
  await editor.getByRole("button", { name: "Add fact" }).first().click();
  await editor
    .getByLabel("Fact", { exact: true })
    .fill("Closes the books on day five");
  await editor.getByRole("button", { name: "Create persona" }).click();
  const createdPersona = page.getByRole("link", { name: persona });
  await expect(createdPersona).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search personas" });
  await search.fill(persona.toLowerCase());
  await expect(createdPersona).toBeVisible();
  await search.fill(`${persona} no match`);
  await expect(createdPersona).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(createdPersona).toBeVisible();

  const name = `Maya ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/interviews", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Personal link" }).click();
  const dialog = page.getByRole("dialog");
  await expectUsableField(page, dialog.getByLabel("Participant name"));
  await dialog
    .getByLabel("Persona")
    .selectOption({ label: `${persona} (revision 1)` });
  await dialog.getByLabel("Variant").selectOption("reserved");
  await dialog.getByLabel("Interviewer version").selectOption(version);
  await dialog.getByLabel("Participant name").fill(name);
  await dialog.getByRole("button", { name: "Create link" }).click();
  // The interview's own address, its token only in the fragment.
  await expect(dialog.getByLabel("Personal link")).toHaveValue(
    /^https:\/\/research\.test\/interviews\/[\da-f-]{36}#[\w-]{43}$/u
  );
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("searchbox", { name: "Search interviews" }).fill(name);
  const participant = page.getByRole("link", { name: `Open ${name}` });
  await expect(participant).toBeVisible();
  const stages = page.getByLabel("Filter by stage");
  await stages.getByText(/^Completed/u).click();
  await expect(participant).toHaveCount(0);
  await stages.getByText(/^Invited/u).click();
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

  // Archived, the version keeps its record but takes no new invite.
  await page.goto("/research/settings", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: `Archive ${version}` }).click();
  await confirmation.getByRole("button", { name: "Archive version" }).click();
  await expect(
    page.getByRole("button", { name: `Archive ${version}` })
  ).toHaveCount(0);
  await page.getByRole("button", { name: /\d+ archived versions?/u }).click();
  await expect(page.getByText(version, { exact: true })).toBeVisible();
});
