import { createHash, randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { execute, quoted } from "./connections-seed.ts";
import { test } from "./csp.ts";
import { mailFor, maySend, ownMailbox, repliesOf } from "./home-mail.ts";
import { saidOf } from "./inbox.ts";
import { peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { openSideChat } from "./side-chat.ts";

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
  const connection = await ownMailbox(person, `home-${tag}@acme.test`);
  const id = randomUUID();
  const now = String(Date.now());
  const app = `app-${tag}`;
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
  // The stack's first page can take a while, as in `showAll` (inbox.ts).
  await expect(card).toBeVisible({ timeout: 20_000 });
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

/** Where the middle of `part` is. */
const middleOf = async (part: Locator): Promise<[number, number]> => {
  const box = await part.boundingBox();
  if (box === null) {
    throw new Error("Not on the page");
  }
  return [box.x + box.width / 2, box.y + box.height / 2];
};

/**
 * Home with nothing sliding, for a test that reads where a thing is and
 * moves the mouse there. A card rises in as it first shows: hovered
 * meanwhile, Playwright takes what is on it for moving, and its fourth try
 * scrolls that to the top of the pane, out from under what stood above it
 * (the envelope's "+ Bcc").
 */
const openStill = async (page: Page): Promise<void> => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/inbox");
};

// Who gets the reply to a mail, moved by dragging a name from one line of
// its envelope to another, in the page as it is laid out: what is under the
// pointer as it is let go is where the name goes, and nothing moves or
// changes before that. The mail and its reply are on Home as a brief that
// was made leaves them (home-mail.ts); its mailbox has no account behind it.
test("a person drags a name to the line they let it go on, and an ended drag or a newer draft meanwhile changes nobody", async ({
  pageOf,
}) => {
  const { writer } = peopleIn("home");
  const subject = `Visit ${randomUUID().slice(0, 8)}`;
  const lena = "lena@client.test";
  const sam = "sam@client.test";
  const kim = "kim@client.test";
  const mail = await mailFor(writer, subject, {
    to: [lena, sam],
    cc: [],
    bcc: [],
  });
  const page = await pageOf(writer);
  await openStill(page);
  const card = page.getByRole("article", { name: subject });
  const line = (name: string) => card.getByRole("group", { name, exact: true });
  const person = (address: string) =>
    card.getByRole("button", { name: address, exact: true });
  const add = (name: string) => card.getByRole("button", { name: `+ ${name}` });
  const lift = async (address: string) => {
    // Once it can be pressed: a page still loading takes no pointer.
    await person(address).hover();
    await page.mouse.down();
  };
  await expect(person(sam)).toBeVisible();

  // Over + Cc on the way to + Bcc: no line opens and nothing moves before
  // it is let go, and only the line it is let go on gets it.
  const height = async () =>
    await card.evaluate((element) => element.clientHeight);
  const before = await height();
  await lift(sam);
  await page.mouse.move(...(await middleOf(add("Cc"))), { steps: 5 });
  await page.mouse.move(...(await middleOf(add("Bcc"))), { steps: 5 });
  await expect(line("Cc")).toHaveCount(0);
  await expect(line("Bcc")).toHaveCount(0);
  await expect(height()).resolves.toBe(before);
  await page.mouse.up();
  await expect(line("Bcc")).toContainText(sam);
  await expect(line("Cc")).toHaveCount(0);
  await expect(line("To")).toContainText(lena);
  await expect(line("To")).not.toContainText(sam);

  // Ended by Escape, by the browser, or let go off every line after one was
  // under it: everyone stays where they were.
  await lift(lena);
  await page.mouse.move(...(await middleOf(line("Bcc"))), { steps: 5 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(line("To")).toContainText(lena);

  await lift(lena);
  await page.mouse.move(...(await middleOf(line("Bcc"))), { steps: 5 });
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }));
  });
  await page.mouse.up();
  await expect(line("To")).toContainText(lena);

  await lift(lena);
  await page.mouse.move(...(await middleOf(line("Bcc"))), { steps: 5 });
  await page.mouse.move(...(await middleOf(card.getByRole("heading"))));
  await page.mouse.up();
  await expect(line("To")).toContainText(lena);
  await expect(line("Bcc")).not.toContainText(lena);

  // A newer draft with Kim on it comes while a name is held: the drag ends,
  // and Kim stays.
  await mail.making();
  await page.reload();
  await expect(person(sam)).toBeVisible();
  await lift(sam);
  await page.mouse.move(...(await middleOf(add("Cc"))), { steps: 5 });
  await mail.made({ to: [lena, sam, kim], cc: [], bcc: [] });
  await expect(person(kim)).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(...(await middleOf(add("Bcc"))), { steps: 5 });
  await page.mouse.up();
  for (const address of [lena, sam, kim]) {
    // oxlint-disable-next-line no-await-in-loop -- each read in turn
    await expect(line("To")).toContainText(address);
  }
  await expect(line("Cc")).toHaveCount(0);
  await expect(line("Bcc")).toHaveCount(0);
});

test("a page scrolled under a held name lights the line it would land on, which is who the reply goes to", async ({
  pageOf,
}) => {
  const { sender } = peopleIn("home");
  const subject = `Opening ${randomUUID().slice(0, 8)}`;
  const lena = "lena@client.test";
  const sam = "sam@client.test";
  const others = Array.from(
    { length: 8 },
    (_, at) => `guest-${at}@client.test`
  );
  await maySend(sender);
  await mailFor(sender, subject, { to: [lena, sam], cc: others, bcc: [] });
  const page = await pageOf(sender);
  await page.setViewportSize({ width: 1280, height: 480 });
  const replies = repliesOf(page);
  await openStill(page);
  const card = page.getByRole("article", { name: subject });
  const cc = card.locator('[data-envelope-line="cc"]');
  const bcc = card.locator('[data-envelope-line="bcc"]');
  const unlit = "rgba(0, 0, 0, 0)";
  const send = card.getByRole("button", { name: "Send", exact: true });

  await card.getByRole("button", { name: lena, exact: true }).hover();
  await page.mouse.down();
  await page.mouse.move(...(await middleOf(bcc)), { steps: 5 });
  await expect(bcc).not.toHaveCSS("background-color", unlit);

  // The mouse stays where it is, and the page goes up under it until Cc is there.
  const [, aimed] = await middleOf(bcc);
  const [, below] = await middleOf(cc);
  await page.mouse.wheel(0, below - aimed);
  await expect
    .poll(async () => {
      const [, now] = await middleOf(cc);
      return Math.abs(now - aimed);
    })
    .toBeLessThan(2);
  await expect(cc).not.toHaveCSS("background-color", unlit);
  await expect(bcc).toHaveCSS("background-color", unlit);
  await page.mouse.up();
  await expect(cc).toContainText(lena);

  await send.click();
  await expect
    .poll(() => replies, { timeout: 20_000 })
    .toStrictEqual([{ to: [sam], cc: [...others, lena], bcc: [] }]);
});

// Every row's card stands beside the list, and all mail is one row and one
// card, in the page as it is laid out: what a press brings into view, and
// which row is lit as the page scrolls.
test("a person goes through Home by its rows and by scrolling, all mail in one card, and finds what they typed as they left it", async ({
  pageOf,
}) => {
  const { reader } = peopleIn("home");
  const tag = randomUUID().slice(0, 8);
  const subjects = ["Dock", "Audit", "Lease", "Invoice"].map(
    (about) => `${about} ${tag}`
  );
  const [first = "", ...others] = subjects;
  await mailFor(
    reader,
    first,
    { to: ["lena@client.test"], cc: [], bcc: [] },
    others
  );
  const writes: string[] = [];
  for (const each of ["a", "b", "c"]) {
    // oxlint-disable-next-line no-await-in-loop -- held in turn, so their order is known
    writes.push(`heldWrite:${await heldFor(reader, `${tag}-${each}`)}`);
  }
  const page = await pageOf(reader);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/inbox");

  const mail = page.getByRole("article", { name: "4 emails for you" });
  const toggle = (about: string) =>
    mail.getByRole("button", { name: new RegExp(about, "u") });
  const rows = page.locator("[data-home-row]");
  const lit = page.locator('[data-home-row] a[aria-current="page"]');
  const write = (id: string) => page.locator(`[data-home-item="${id}"]`);
  const row = (id: string) => page.locator(`[data-home-row="${id}"] a`);

  // Four mails and three writes: four rows, and seven things on the count.
  await expect(mail).toBeVisible({ timeout: 20_000 });
  await expect(rows).toHaveCount(4);
  await expect.poll(async () => await homeCount(page)).toBe(7);
  await expect(page.locator("[data-home-slot]")).toHaveCount(4);

  // A mail opens in the card, and what is typed in it stays as the person
  // goes to another card and comes back.
  await page.getByRole("link", { name: /4 emails for you/u }).click();
  await toggle("Lease").click();
  const typed = "Hi Lena, the lease is signed.";
  const box = mail
    .getByRole("listitem", { name: /Lease/u })
    .getByRole("textbox", { name: "Your reply" });
  await box.fill(typed);
  for (const id of writes) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person goes
    await row(id).click();
    // oxlint-disable-next-line no-await-in-loop -- as above
    await expect(row(id)).toHaveAttribute("aria-current", "page");
    // oxlint-disable-next-line no-await-in-loop -- as above
    await expect(write(id)).toBeInViewport({ ratio: 0.9 });
  }
  await page.getByRole("link", { name: /4 emails for you/u }).click();
  await expect(box).toHaveValue(typed);

  // Scrolled from its top to its end, every row has its turn, in order.
  const names = await rows.getByRole("link").allTextContents();
  await page.mouse.move(900, 300);
  await page.mouse.wheel(0, -10_000);
  await expect(lit).toHaveText(names[0] ?? "");
  const seen = new Set<string>();
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, 40);
        seen.add((await lit.textContent()) ?? "");
        return [...seen];
      },
      { intervals: [50], timeout: 20_000 }
    )
    .toStrictEqual(names);

  // The address of a mail inside the card opens it there and brings it up.
  const invoice = await mail
    .getByRole("listitem", { name: /Invoice/u })
    .getAttribute("data-home-mail");
  await page.goto(`/inbox?item=${encodeURIComponent(invoice ?? "")}`);
  await expect(toggle("Invoice")).toHaveAttribute("aria-expanded", "true", {
    timeout: 20_000,
  });
  await expect(toggle("Invoice")).toBeInViewport({ ratio: 1 });

  // With the chat docked beside Home the cards still stand beside the
  // rows. Once Home is too narrow for that they come straight after the
  // rows, before the offer of more apps. A row brings its card up in both.
  const [held = ""] = writes;
  const offer = page.getByRole("heading", { name: "Connect more apps" });
  const bringsUp = async () => {
    await page.getByRole("link", { name: /4 emails for you/u }).click();
    await expect(mail.getByRole("heading").first()).toBeInViewport();
    await row(held).scrollIntoViewIfNeeded();
    await row(held).click();
    await expect(write(held)).toBeInViewport({ ratio: 0.9 });
  };
  const places = async () => {
    const [list, card, more] = await Promise.all([
      rows.first().boundingBox(),
      page.locator("[data-home-slot]").last().boundingBox(),
      offer.boundingBox(),
    ]);
    if (list === null || card === null || more === null) {
      return null;
    }
    return {
      beside: card.x >= list.x + list.width,
      offerLast: more.y >= card.y + card.height,
    };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSideChat(page);
  await expect.poll(places).toStrictEqual({ beside: true, offerLast: false });
  await bringsUp();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(places).toStrictEqual({ beside: false, offerLast: true });
  await bringsUp();
  // Read and tabbed through in the order it is seen.
  await page
    .locator("[data-home-slot]")
    .last()
    .getByRole("button")
    .last()
    .focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Dismiss" }).filter({ hasText: "Dismiss" })
  ).toBeFocused();
});

// What a hurried person presses next. A card that left closes at once, so
// for a moment what acts on a mail does nothing: it may have slid to where
// another was aimed at. Undo and all else answer at once, always. Nothing
// leaves here: each Send is taken back in time.
test("a person in a hurry sends only the mail they pressed Send on, can always take it back, and sees where", async ({
  pageOf,
}) => {
  const { hasty } = peopleIn("home");
  const tag = randomUUID().slice(0, 8);
  const [first = "", ...others] = ["Dock", "Audit", "Lease"].map(
    (about) => `${about} ${tag}`
  );
  await maySend(hasty);
  await mailFor(
    hasty,
    first,
    { to: ["lena@client.test"], cc: [], bcc: [] },
    others
  );
  const page = await pageOf(hasty);
  await page.setViewportSize({ width: 1280, height: 800 });
  const replies = repliesOf(page);
  await page.goto("/inbox");
  const mail = page.getByRole("article", { name: "3 emails for you" });
  const of = (about: string) =>
    mail.getByRole("listitem", { name: new RegExp(about, "u") });
  const button = (about: string, name: string) =>
    of(about).getByRole("button", { name, exact: name !== "Undo" });
  const reply = (about: string) =>
    of(about).getByRole("textbox", { name: "Your reply" });
  const how = mail.getByRole("heading", { level: 2 });
  await expect(button("Dock", "Send")).toBeVisible({ timeout: 20_000 });
  await mail.getByRole("button", { name: "Expand all" }).click();
  await expect(button("Lease", "Send")).toBeVisible();

  // Twice in the same place, where the next mail's Send slides to: this
  // reply is two lines longer than the next.
  await reply("Dock").fill("The gate\nis open.\nHi Lena,\n\nTuesday works.");
  await button("Dock", "Send").hover();
  const place = await middleOf(button("Dock", "Send"));
  await page.mouse.click(...place);
  await page.waitForTimeout(300);
  await page.mouse.click(...place);
  await expect(how).toHaveText("1 sending · 2 remaining");

  // Beside Undo, and on it right after.
  const [x, y] = await middleOf(button("Dock", "Undo"));
  await page.mouse.click(x - 60, y);
  await page.mouse.click(x, y);
  await expect(how).toHaveText("3 emails");
  await expect(button("Dock", "Send")).toBeVisible();

  // On to the next mail's head as it stood before the press: its Send, of
  // a reply as long, is there by then.
  await reply("Dock").fill("Hi Lena,\n\nTuesday works.");
  await page.waitForTimeout(1500);
  await button("Dock", "Send").hover();
  const [sendX] = await middleOf(button("Dock", "Send"));
  const head = await of("Audit").getByRole("heading").boundingBox();
  const aimed = [sendX, (head?.y ?? 0) + 20] as const;
  await button("Dock", "Send").click();
  await page.waitForTimeout(250);
  await page.mouse.move(...aimed);
  await page.waitForTimeout(200);
  const under = await page.evaluate(([atX, atY]) => {
    const there = document.elementFromPoint(atX, atY);
    return [
      there?.closest("button")?.textContent,
      there?.closest("li")?.getAttribute("aria-label"),
    ];
  }, aimed);
  await page.mouse.click(...aimed);
  expect(under).toStrictEqual(["Send", expect.stringContaining("Audit")]);
  await expect(how).toHaveText("1 sending · 2 remaining");
  await button("Dock", "Undo").click();
  await expect(how).toHaveText("3 emails");

  // A lower one sent, and then, at a calm pace, the one over it.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.waitForTimeout(1500);
  const over = await middleOf(button("Dock", "Send"));
  await button("Audit", "Send").click();
  await page.waitForTimeout(1000);
  expect(await middleOf(button("Dock", "Send"))).toStrictEqual(over);
  await page.mouse.click(...over);
  await expect(how).toHaveText("2 sending · 1 remaining");
  await button("Audit", "Undo").click();
  await button("Dock", "Undo").click();
  await expect(how).toHaveText("3 emails");
  await page.setViewportSize({ width: 1280, height: 800 });

  // Two on their way, both taken back one right after the other; and what
  // only opens answers just after a mail left.
  await page.waitForTimeout(1500);
  await button("Dock", "Send").click();
  await button("Lease", "+ Cc").click();
  await button("Lease", "+ Bcc").click();
  await expect(
    of("Lease").getByRole("group", { name: "Cc", exact: true })
  ).toBeVisible();
  await expect(of("Lease").getByRole("group", { name: "Bcc" })).toBeVisible();
  await page.waitForTimeout(1500);
  await button("Lease", "Send").click();
  await expect(how).toHaveText("2 sending · 1 remaining");
  await button("Dock", "Undo").click();
  await button("Lease", "Undo").click();
  await expect(how).toHaveText("3 emails");

  // A reply of some screens, the last that waits: its line, with Undo, is
  // in view. An open mail above it stays open as the last one leaves.
  await page.waitForTimeout(1500);
  await reply("Lease").fill(
    Array.from({ length: 120 }, (_, at) => `Line ${at}`).join("\n")
  );
  await button("Lease", "Send").click();
  await expect(button("Lease", "Undo")).toBeInViewport({ ratio: 1 });
  await expect(button("Dock", "Send")).toBeVisible();
  await button("Lease", "Undo").click();
  for (const about of ["Dock", "Audit"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    await page.waitForTimeout(1500);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await button(about, "Dismiss").click();
  }
  await expect(how).toHaveText("2 dismissed · 1 remaining");
  await page.waitForTimeout(1500);
  await button("Lease", "Send").click();
  await expect(button("Lease", "Undo")).toBeInViewport({ ratio: 1 });
  await button("Lease", "Undo").click();
  expect(replies).toStrictEqual([]);

  // What was written and not sent has the browser ask first.
  const asked = page.waitForEvent("dialog");
  const reloaded = page.reload();
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.accept();
  await reloaded;
});
