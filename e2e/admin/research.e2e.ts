import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// A legend can push the whole group to the edge of the dialog while
// the browser still lets Playwright type into the collapsed fields.
const expectUsableField = async (page: Page, field: Locator) => {
  const desktop = page.viewportSize();
  await expect(field).toBeVisible();
  const checkLayout = async () => {
    await expect
      .poll(async () => {
        const bounds = await field.boundingBox();
        return bounds?.width ?? 0;
      })
      .toBeGreaterThan(120);
    // The form's actions must remain reachable even with many fields.
    await expect(
      page.getByRole("dialog").locator('button[type="submit"]')
    ).toBeInViewport({ ratio: 1 });
  };
  await checkLayout();
  if (desktop) {
    await page.setViewportSize({ width: 390, height: 844 });
    await checkLayout();
    await page.setViewportSize(desktop);
  }
};

test("staff add an interviewer version and a persona, issue one personal link with them, find the participant, confirm revocation and deletion, then archive the version", async ({
  page,
}) => {
  // The interviewer version to issue the link with, as staff add it.
  const version = `Stephen ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/settings", { waitUntil: "networkidle" });
  // The number and its unit must fit together, including the thousands separator.
  await page
    .getByRole("button", { name: /^Keep interviews and audio for/u })
    .click();
  await page
    .getByRole("menuitemradio", { name: "Custom number of days" })
    .click();
  const retention = page.getByLabel("Days to keep", { exact: true });
  await expect(retention).toBeVisible();
  await expect
    .poll(
      async () =>
        await retention.evaluate(
          (input) => input.scrollWidth <= input.clientWidth
        )
    )
    .toBe(true);
  await page.getByRole("button", { name: "Add version" }).click();
  const adding = page.getByRole("dialog");
  const agent = adding.getByRole("combobox", { name: "ElevenLabs agent" });
  await agent.fill("Research");
  await page.getByRole("option", { name: "Research interviewer" }).click();
  await expect(adding.getByText("ElevenLabs privacy verified")).toBeVisible();
  await expectUsableField(page, adding.getByLabel("Public label"));
  await adding.getByLabel("Public label").fill(version);
  await adding.getByRole("button", { name: "Add version" }).click();
  // Its card, named by its label.
  await expect(page.getByRole("region", { name: version })).toContainText(
    /ElevenLabs keeps transcripts up to 7 days, without audio/iu
  );

  const persona = `Ines ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/personas", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New persona" }).click();
  const editor = page.getByRole("dialog");
  await expectUsableField(page, editor.getByLabel("Name", { exact: true }));
  await editor.getByLabel("Name").fill(persona);
  await editor.getByLabel("Background").fill("Runs the monthly close.");
  await editor.getByRole("tab", { name: /^Facts/u }).click();
  await editor.getByRole("button", { name: "Add fact" }).first().click();
  await editor
    .getByRole("textbox", { name: "Responsibilities fact 1" })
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
  await page.getByRole("button", { name: "Invite by email" }).click();
  const email = page.getByRole("dialog");
  await expectUsableField(page, email.getByLabel("Email addresses"));
  await email.getByRole("button", { name: "Cancel" }).click();
  await expect(email).toBeHidden();
  await page.getByRole("button", { name: "Personal link" }).click();
  const dialog = page.getByRole("dialog");
  await expectUsableField(page, dialog.getByLabel("Link name"));
  const role = dialog.getByRole("combobox", { name: "Persona", exact: true });
  await role.fill(persona);
  await page.getByRole("option", { name: `${persona} · revision 1` }).click();
  await dialog.getByRole("button", { name: /^Variant\b/u }).click();
  await page
    .getByRole("menuitemradio", { name: "Reserved", exact: true })
    .click();
  const interviewer = dialog.getByRole("combobox", {
    name: "Interviewer version",
  });
  await interviewer.press("ArrowDown");
  await expect(
    page.getByRole("option", { name: version, exact: true })
  ).toBeVisible();
  await interviewer.press("Enter");
  await expect(interviewer).toHaveValue(version);
  await dialog.getByLabel("Link name").fill(name);
  await expect(
    dialog.getByRole("button", { name: "Create link" })
  ).toHaveAccessibleDescription(
    /Participants must let Grasp record and use the audio to train Stephen.*deleted by/u
  );
  await dialog.getByRole("button", { name: "Create link" }).click();
  // The interview's own address, its token only in the fragment.
  await expect(
    dialog.getByRole("textbox", { name: "Personal link", exact: true })
  ).toHaveValue(
    /^https:\/\/research\.test\/interviews\/[\da-f-]{36}#[\w-]{43}$/u
  );
  await dialog.getByRole("button", { name: "Done" }).click();
  // At phone width staff can filter, return to the list and reopen
  // the same filters after checking the matching interview.
  await page.setViewportSize({ width: 320, height: 640 });
  const interviewSearch = page.getByRole("searchbox", {
    name: "Search interviews",
  });
  await interviewSearch.fill(name);
  const participant = page.getByRole("link", { name: `Open ${name}` });
  await expect(participant).toBeVisible();
  const filters = page.getByRole("button", { name: /^Filters/u });
  await filters.click();
  const matches = page.getByRole("button", { name: /^Show \d+ interviews?$/u });
  await expect(matches).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Clear all" }).click();
  await matches.click();
  await expect(interviewSearch).toHaveValue("");
  await interviewSearch.fill(name);
  await filters.click();
  const stages = page.getByRole("button", { name: /^Filter by stage:/u });
  await stages.click();
  await page.getByRole("menuitemradio", { name: /^Completed/u }).click();
  await expect(
    dialog.getByText("No matches. Clear all to see every interview.")
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Back to list" })
  ).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Clear all" })).toBeEnabled();
  await stages.click();
  await page.getByRole("menuitemradio", { name: /^Unopened/u }).click();
  await expect(matches).toHaveAccessibleName("Show 1 interview");
  await matches.click();
  await expect(filters).toBeFocused();
  await participant.click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.goBack();
  await expect(interviewSearch).toHaveValue(name);
  await filters.click();
  await expect(stages).toHaveAccessibleName(/^Filter by stage: Unopened/u);
  await page.keyboard.press("Escape");
  await expect(filters).toBeFocused();
  await participant.click();
  await expect(
    page.getByText("Reserved variant", { exact: false })
  ).toBeVisible();
  // The page bar sticks over the scroller. A heading can be in the viewport
  // but completely behind the bar after following the contents link.
  await page.setViewportSize({ width: 1380, height: 600 });
  await page.getByRole("link", { name: "Assigned persona" }).click();
  const heading = page.getByRole("heading", { name: "Assigned persona" });
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect
    .poll(
      async () =>
        await heading.evaluate((element) => {
          const { left, top, height } = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(left + 4, top + height / 2)
          );
        })
    )
    .toBe(true);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Revoke link" }).click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Revoke link" }).click();
  await confirmation.getByRole("button", { name: "Revoke link" }).click();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete interview" }).click();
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

test("staff find a fact in a collapsed topic and open the exact earlier revision", async ({
  page,
}) => {
  const name = `Sofia ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/research/personas", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "New persona" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Background").fill("Manages group bookings.");
  await dialog.getByRole("tab", { name: /^Facts/u }).click();
  const add = dialog.getByRole("button", {
    name: "Add fact to Responsibilities",
  });
  const duties = [
    "Books coaches",
    "Reserves deck space",
    "Approves refunds",
    "Confirms passenger counts",
    "Reissues tickets",
    "Trains new colleagues",
    "Arranges boarding assistance",
    "Checks the sailing schedule",
  ];
  for (const [index, duty] of duties.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each click creates the next numbered input
    await add.click();
    // oxlint-disable-next-line no-await-in-loop -- finish this row before adding the next
    await dialog
      .getByRole("textbox", { name: `Responsibilities fact ${index + 1}` })
      .fill(duty);
  }
  await dialog.getByRole("button", { name: "Create persona" }).click();
  await page.getByRole("link", { name }).click();
  const topic = page.getByRole("button", { name: /^Responsibilities/u });
  await expect(topic).toHaveAttribute("aria-expanded", "false");
  const search = page.getByRole("searchbox", { name: "Search facts" });
  await search.fill("refunds");
  await expect(
    page.getByText("Approves refunds", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Books coaches", { exact: true })).toBeHidden();
  await search.clear();
  await expect(topic).toHaveAttribute("aria-expanded", "false");
  await topic.click();
  await search.fill("refunds");
  await search.clear();
  await expect(topic).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Books coaches", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit persona" }).click();
  await dialog.getByLabel("Background").fill("Manages all bookings.");
  await dialog.getByRole("button", { name: "Save revision 2" }).click();
  await page.getByRole("link", { name: /^Revision 1/u }).click();
  await expect(page).toHaveURL(/[?&]revision=1(?:&|$)/u);
  await page.reload();
  await expect(
    page.getByText("Manages group bookings.", { exact: true })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit persona" })).toHaveCount(
    0
  );
  await page.getByRole("link", { name: "View current revision" }).click();
  await expect(
    page.getByText("Manages all bookings.", { exact: true })
  ).toBeVisible();
});
