import { expect } from "@playwright/test";

import { execute, quoted } from "./connections-seed.ts";
import { test } from "./csp.ts";
import { chatAskingForPackages } from "./dependency-request.ts";
import { apiOf, peopleIn, release } from "./people.ts";

// A chart library, end to end: asked for in the chat, approved on its
// card by the App's builder, imported in a page and drawn in the App's
// frame, its module served from the build's own directory under the
// frame's policy. Beside it lodash, a CommonJS package whose names exist
// only once it runs, imported by name and by default, date-fns, an
// ES module the page takes one function of, and @fontsource/inter, a
// stylesheet alone, whose fonts load from the build's own directory once
// the frame was let in. Once revoked, the page's frame is no longer
// served.

/** How long the App may take to build and draw. */
const drawn = { timeout: 60_000 };

const chartPage = `import "@fontsource/inter";
import { createFileRoute } from "@tanstack/react-router";
import { format } from "date-fns";
import _, { groupBy } from "lodash";
import { PieChart } from "react-minimal-pie-chart";

const invoices = [
  { status: "Paid", total: 3 },
  { status: "Open", total: 2 },
  { status: "Paid", total: 4 },
];

const Totals = () => {
  const statuses = Object.keys(groupBy(invoices, "status")).length;
  return (
    <main className="p-4">
      <h1 className="text-lg font-medium">Totals</h1>
      <p>{statuses} statuses, {_.sumBy(invoices, "total")} in all</p>
      <p>As of {format(new Date(2026, 10, 30), "d MMMM yyyy")}</p>
      <PieChart data={[{ title: "Paid", value: 3, color: "currentColor" }]} />
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Totals });
`;

test("a builder approves the packages the agent asked for, a page draws and counts with them, and a revoked one is no longer served", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("chartPackages");
  const { core, api } = apiOf(builder);
  try {
    const name = `Totals ${crypto.randomUUID().slice(0, 8)}`;
    const { id: app } = await api.apps.create({ name });
    // Asked for in the App's own chat, by its agent's code
    // (`tools.buildResolveDependencies`): resolved from the npm registry.
    const chat = await chatAskingForPackages(api, `Build ${name}`, app);
    const { pending: request } = await api.dependencies.status({ app });
    if (request === null) {
      throw new Error("The agent's request for the packages isn't waiting");
    }

    const page = await pageOf(builder);
    await page.goto(`/chats/${chat.id}`);
    const card = page
      .getByRole("region", { name: "Package requests" })
      .filter({ hasText: "react-minimal-pie-chart@8.4.0" });
    const heading = card
      .getByRole("button")
      .filter({ hasText: `Packages for ${name}` });
    await expect(heading).toBeVisible(drawn);
    if ((await heading.getAttribute("aria-expanded")) === "false") {
      await heading.click(drawn);
    }
    await card
      .getByRole("button", { name: `Approve the packages for ${name}` })
      .click(drawn);
    await expect(card).toHaveCount(0, drawn);

    await release(api, app, { "src/routes/index.tsx": chartPage });
    await page.goto(`/apps/${app}/full`);
    const frame = page.frameLocator('iframe[title="App"]');
    await expect(frame.getByRole("heading", { name: "Totals" })).toBeVisible(
      drawn
    );
    await expect(frame.locator("svg path")).toHaveCount(1);
    await expect(frame.getByText("2 statuses, 9 in all")).toBeVisible();
    await expect(frame.getByText("As of 30 November 2026")).toBeVisible();
    // The package's stylesheet, imported once the frame was let in: its
    // fonts are the document's.
    await expect
      .poll(
        async () =>
          await frame
            .locator("main")
            .evaluate(() =>
              [...document.fonts].some(
                (face) => face.family.replaceAll('"', "") === "Inter"
              )
            ),
        drawn
      )
      .toBe(true);

    // Revoked, as the clock's rescan revokes one reported as malware.
    await execute(
      `UPDATE dependency_requests SET status = 'revoked' WHERE id = ${quoted(request.id)}`,
      "core"
    );
    await page.reload();
    await expect(frame.getByRole("heading", { name: "Totals" })).toHaveCount(
      0,
      drawn
    );
  } finally {
    core[Symbol.dispose]();
  }
});
