import { createHash, randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { execute, quoted } from "./connections-seed.ts";
import { test } from "./csp.ts";
import { saidOf } from "./inbox.ts";
import { peopleIn } from "./people.ts";
import type { Person } from "./people.ts";

// Home for a person who isn't an admin: a write held for their yes waits
// on its card at /inbox, counted beside Home in the sidebar. Put off
// through Remind me later, it leaves the count and waits under the list's
// later pill; brought back, it is counted again; declined, it is settled
// for good and the count drops.
// The write is held as connect holds one, on the person's own connection,
// seeded in connect's database: the local stack reaches no vendor to make
// one, and declining sends nothing.

/** `person`'s own connection, and a write held on it for their yes: its ID. */
const heldFor = async (person: Person, tag: string): Promise<string> => {
  const connection = randomUUID();
  const id = randomUUID();
  const now = String(Date.now());
  const app = `app-${tag}`;
  await execute(
    `INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_name, connected_by, created_at, updated_at) VALUES (${[
      quoted(connection),
      quoted("microsoft"),
      quoted("personal"),
      quoted(person.userId),
      quoted("active"),
      quoted("native"),
      quoted("microsoft-365"),
      quoted(`account-${connection}`),
      quoted(`home-${tag}@acme.test`),
      quoted(person.userId),
      now,
      now,
    ].join(", ")})`
  );
  const input = JSON.stringify({ subject: `Invoice ${tag}` });
  await execute(
    `INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, context, created_at) VALUES (${[
      quoted(id),
      quoted("app"),
      quoted(app),
      quoted(person.userId),
      quoted("interactive"),
      quoted(connection),
      quoted("send_mail"),
      quoted(`key-${tag}`),
      quoted(input),
      quoted(createHash("sha256").update(input).digest("hex")),
      quoted(JSON.stringify({ type: "app", appId: app })),
      now,
    ].join(", ")})`
  );
  return id;
};

/** What the sidebar's Home row counts: what waits on the person, none when it shows no count. */
const homeCount = async (page: Page): Promise<number> => {
  const row = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Home/u });
  const words = (await row.textContent()) ?? "";
  const count = /(?<count>\d+) things? waiting/u.exec(words)?.groups?.count;
  return count === undefined ? 0 : Number(count);
};

test("a person finds a write held for them on Home, puts it off, brings it back and declines it, counted beside Home throughout", async ({
  pageOf,
}) => {
  const { member } = peopleIn("home");
  const tag = randomUUID().slice(0, 8);
  const id = await heldFor(member, tag);
  const page = await pageOf(member);
  await page.clock.install();
  await page.goto("/inbox");

  const itemId = `heldWrite:${id}`;
  const card = page.locator(`[data-home-item="${itemId}"]`);
  const row = page.locator(`[data-home-row="${itemId}"]`);
  await expect(card).toBeVisible();
  await expect(row).toBeVisible();
  await expect(card.getByRole("button", { name: "Confirm" })).toBeVisible();
  await expect.poll(async () => await homeCount(page)).toBeGreaterThan(0);
  const before = await homeCount(page);

  // Put off for an hour: count drops at once, left row stays struck, and done card settles with Undo.
  await card.getByRole("button", { name: "Remind me later" }).click();
  await page.getByRole("menuitem", { name: "In an hour" }).click();
  await expect.poll(async () => await homeCount(page)).toBe(before - 1);
  await expect(row).toBeVisible();
  await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(row).toHaveAttribute("data-home-row-stage", "done");

  // Read afresh, it waits under the later pill (and the shutter rolls down to closed if nothing else waits), and comes back from there.
  await page.reload();
  if (before === 1) {
    await expect(page.locator('[data-slot="home-done-shutter"]')).toBeVisible();
    await page.clock.fastForward(100);
    await page.clock.fastForward(4000);
    await expect(
      page.locator('[data-slot="home-done-shutter"]')
    ).toHaveAttribute("data-shutter-state", "closed");
  }
  await page.getByRole("button", { name: /^\d+ later$/u }).click();
  await page
    .getByRole("list", { name: "For later" })
    .getByRole("button", { name: /^Bring back: /u })
    .first()
    .click();
  await expect(card.getByRole("button", { name: "Confirm" })).toBeVisible();
  await expect(page.locator('[data-slot="home-done-shutter"]')).toHaveCount(0);
  await expect.poll(async () => await homeCount(page)).toBe(before);

  // Declined, it is settled: row stays struck, card settles with no Undo, count drops, and after 15 s both fade out.
  await card.getByRole("button", { name: "Decline" }).click();
  await page.mouse.move(0, 0);
  await expect(saidOf(page).filter({ hasText: /^Declined: /u })).toHaveCount(1);
  await expect(card).toHaveAttribute("data-home-card-stage", "done");
  await expect(row).toHaveAttribute("data-home-row-stage", "done");
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect.poll(async () => await homeCount(page)).toBe(before - 1);

  await page.clock.fastForward(15_000);
  await page.clock.fastForward(200);
  await expect(card).toHaveCount(0);
  await expect(row).toHaveCount(0);
  if (before === 1) {
    await expect(page.locator('[data-slot="home-done-shutter"]')).toBeVisible();
  }
});
