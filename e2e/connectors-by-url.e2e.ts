import { expect } from "@playwright/test";

import { linearCopyOrigin } from "../apps/connect/test/linear-mcp-fake.ts";
import { linearFoundOrigin } from "../apps/core/test/linear-service.ts";
import { execute } from "./connections-seed.ts";
import { test } from "./csp.ts";
import { consentCodeOf } from "./linear-consent.ts";
import { linearAnswer, linearAsked, modelScripts } from "./model-scripts.ts";
import { apiOf, peopleIn } from "./people.ts";
import { toastSaying } from "./said.ts";

// Connectors made from an MCP server's URL (GRA-2331), end to end: an
// admin adds a server like Linear's by its URL (Linear's own address is
// the built-in Linear's, so it stands at `linearCopyOrigin`), a person
// connects it by signing
// in at Linear, allows its reads, and their chat reads their issues
// through it once they granted it; the admin then blocks a tool over every
// connection to it. Linear is connect's faithful fake, beside connect in the
// stack (e2e/connect-entry.ts); its sign-in page is answered here with the
// person's approval (e2e/linear-consent.ts).

/** The server the admin adds: Linear's, at an address of its own. */
const serverUrl = `${linearCopyOrigin}/mcp`;

test("an admin adds Linear's server by its URL, a person connects it, and their chat reads their issues through it", async ({
  pageOf,
}) => {
  const { admin, user } = peopleIn("connectorsByUrl");
  // A server is added once: a try again starts from none.
  await execute(`DELETE FROM connectors WHERE url = '${serverUrl}'`);

  const adminPage = await pageOf(admin);
  await adminPage.goto("/connectors");
  await adminPage
    .getByRole("main")
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await adminPage.getByRole("menuitem", { name: "Add custom MCP" }).click();
  const adding = adminPage.getByRole("dialog", {
    name: "Add a custom MCP",
  });
  await adding.getByLabel("Server URL").fill(serverUrl);
  await adding.getByRole("button", { name: "Continue" }).click();
  // Named after its site, as it says no name of its own, until corrected.
  const name = adding.getByLabel("Name");
  await expect(name).toHaveValue("Linear copy");
  await name.fill("Linear");
  await adding.getByRole("button", { name: "Add MCP" }).click();
  // Its own page, once connect learned how it signs in and registered there.
  await expect(adminPage).toHaveURL(
    /\/connectors\/connector%3Amcp_[0-9a-f]{32}$/u
  );
  await expect(
    adminPage.getByRole("heading", { level: 1, name: "Linear" })
  ).toBeVisible();
  const page = new URL(adminPage.url()).pathname;
  const [, connector] = decodeURIComponent(page).split("connector:");

  // The person signs in at Linear, which approves and sends them back.
  const person = await pageOf(user);
  await person.route(`${linearCopyOrigin}/authorize?**`, async (route) => {
    const asked = new URL(route.request().url());
    const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", consentCodeOf(asked.href));
    back.searchParams.set("state", asked.searchParams.get("state") ?? "");
    back.searchParams.set("iss", linearCopyOrigin);
    await route.fulfill({ status: 303, headers: { location: back.href } });
  });
  await person.goto(page);
  await person.getByRole("button", { name: "Connect", exact: true }).click();
  await person
    .getByRole("dialog")
    .getByRole("button", { name: "Sign in to Linear" })
    .click();
  await expect(toastSaying(person, "Linear is connected")).toBeVisible();

  // Nothing of it is used in chats until they allow it (GRA-2383): in
  // its "What Grasp may do" card, they allow every tool that only reads,
  // in one go, and let it save an issue, each save waiting for their OK.
  await person.getByRole("link", { name: "Settings", exact: true }).click();
  const noneAllowed = person.getByText(
    /^Nothing here can be used in chats yet/u
  );
  await expect(noneAllowed).toBeVisible();
  const allowReads = person.getByRole("button", {
    name: /^Allow the \d+ tools? that only reads?$/u,
  });
  await allowReads.click();
  await expect(allowReads).toBeHidden();
  await expect(noneAllowed).toBeHidden();
  await person.getByRole("button", { name: /^Issues \d+ tools$/u }).click();
  const saveIssue = person.getByRole("switch", {
    name: "Allow Save issue",
    exact: true,
  });
  await expect(saveIssue).not.toBeChecked();
  await saveIssue.click();
  await expect(saveIssue).toBeChecked();
  // Switches turn before the save finishes. Leave only once the owner sees the saved choice.
  const { api, core } = apiOf(user);
  let connectionId: string;
  try {
    const connections = await api.connections.list();
    const connection = connections.find(
      (each) => each.source === "connector" && each.provider === connector
    );
    if (connection === undefined) {
      throw new Error("Missing Linear connection");
    }
    connectionId = connection.id;
    await expect
      .poll(async () => {
        const { tools } =
          await api.connections.connectionToolChoices(connectionId);
        return tools.find((tool) => tool.name === "save_issue")?.choice;
      })
      .toBe("write");
  } finally {
    core[Symbol.dispose]();
  }

  // Their chat asks for it, they grant it there, and it reads through it.
  const { opener } = modelScripts.readsLinear;
  await person.goto("/");
  await person
    .getByLabel("Your question")
    .fill(`${opener} (${crypto.randomUUID().slice(0, 8)})`);
  await person.getByRole("button", { name: "Send", exact: true }).click();
  const messages = person.getByRole("log", { name: "Messages" });
  await expect(messages.getByText(linearAsked)).toBeVisible({
    timeout: 30_000,
  });
  const requests = person.getByRole("region", { name: "Connection requests" });
  await requests
    .getByRole("button", { expanded: false, name: /in this chat/u })
    .click();
  await requests
    .getByRole("button", { name: /^Allow /u })
    .filter({ hasText: /^Allow$/u })
    .click();
  const box = person.getByRole("textbox", { name: "Ask Grasp" });
  await box.fill("Now look.");
  await box.press("Enter");
  await expect(messages.getByText(linearAnswer)).toBeVisible({
    timeout: 30_000,
  });

  // The admin blocks listing issues over every connection to it; the
  // person sees it can't be chosen on theirs.
  await adminPage.goto(`${page}?tab=settings`);
  await adminPage.getByRole("button", { name: /^Issues \d+ tools$/u }).click();
  const listIssues = adminPage.getByRole("switch", {
    name: "Allow List issues",
    exact: true,
  });
  await expect(listIssues).toBeChecked();
  await listIssues.click();
  await expect(listIssues).not.toBeChecked();
  const owner = apiOf(user);
  try {
    await expect
      .poll(async () => {
        const { tools } =
          await owner.api.connections.connectionToolChoices(connectionId);
        return tools.find((tool) => tool.name === "list_issues")?.blocked;
      })
      .toBe(true);
  } finally {
    owner.core[Symbol.dispose]();
  }
  await person.goto(`${page}?tab=settings`);
  await person.getByRole("button", { name: /^Issues \d+ tools$/u }).click();
  await expect(
    person
      .locator('[data-slot="connector-tool"]')
      .filter({ hasText: "List issues" })
      .getByRole("button", { name: "Blocked for your company" })
  ).toBeVisible();
});

test("an admin whose search finds no app has Grasp look for its server by its website, and adds what is found", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("connectorsByUrl");
  const found = `${linearFoundOrigin}/mcp`;
  await execute(`DELETE FROM connectors WHERE url = '${found}'`);

  const page = await pageOf(admin);
  await page.goto("/connectors?q=nothing-called-this");
  await page.getByLabel("The app's website").fill("www.example.com");
  await page.getByRole("button", { name: "Look for it" }).click();
  const offer = page.getByRole("region", { name: "mcp.example.com" });
  await expect(offer.getByText("Not reviewed by Grasp")).toBeVisible();
  await expect(offer.getByText(found, { exact: true })).toBeVisible();
  await offer.getByRole("button", { name: "Review and add" }).click();
  const adding = page.getByRole("dialog", { name: "Add a custom MCP" });
  await expect(adding.getByLabel("Server URL")).toHaveValue(found);
  await adding.getByRole("button", { name: "Add MCP" }).click();
  await expect(page).toHaveURL(/\/connectors\/connector%3Amcp_[0-9a-f]{32}$/u);
});
