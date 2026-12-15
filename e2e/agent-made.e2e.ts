import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import {
  agentMade,
  agentReady,
  agentRenamed,
  agentTold,
  modelScripts,
} from "./model-scripts.ts";
import { peopleIn } from "./people.ts";

// A new agent, end to end, as an admin makes one by talking: they meet it,
// switch on what it may use, and say what it should do; the chat (the
// stack's scripted model, e2e/model-scripts.ts) makes it, its Orb takes its
// name, and changes it as they go on; its page then has what was said.

/** A turn of the agent's, its model's calls and the tools they call. */
const agentTurn = { timeout: 30_000 };

test("an admin makes an agent by talking to it, and finds what they said on its page", async ({
  pageOf,
}) => {
  // Two turns of the agent's and two pages' first reads, 30 s each at most.
  test.setTimeout(150_000);
  const { admin } = peopleIn("agentMade");
  const page = await pageOf(admin);
  await page.goto("/agents/new");
  await expect(
    page.getByRole("heading", { level: 1, name: "Meet your agent" })
  ).toBeVisible(agentTurn);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("switch", { name: "Read their own" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  const box = page.getByRole("textbox", { name: "New agent", exact: true });
  await expect(page.getByText("Hi! I'm your new agent.")).toBeVisible();
  await expect(box).toBeFocused();
  await box.fill(modelScripts.makesAgent.opener);
  await box.press("Enter");
  await expect(page.getByText(agentReady)).toBeVisible(agentTurn);
  await expect(
    page.getByRole("heading", { level: 1, name: agentMade.name, exact: true })
  ).toBeVisible();

  await box.fill("Make that Inbox Scout.");
  await box.press("Enter");
  await expect(page.getByText(agentRenamed)).toBeVisible(agentTurn);
  await expect(
    page.getByRole("heading", { level: 1, name: agentMade.renamed })
  ).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/agents\/[^/?]+$/u);
  await expect(page.getByRole("textbox", { name: "Instructions" })).toHaveValue(
    agentTold,
    agentTurn
  );
  // Its schedule, kept: when it first works by itself.
  // In the page itself: its tooltip, outside it, says the same.
  await expect(page.getByRole("main").getByText(/First run /u)).toBeVisible();
});
