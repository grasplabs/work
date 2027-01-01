import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { localAdmin } from "../apps/core/test/sign-in-config.ts";
import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { test } from "./csp.ts";
import { queuedMail } from "./onboarding-outbox.ts";
import { apiOf, signInAs, signInStaff } from "./people.ts";
import { installReadingClock, readInto, readOn } from "./speech.ts";
import { origin } from "./stack.ts";
import { giveStaffList } from "./staff-list.ts";

// The admin's onboarding, end to end (GRA-339): they sign in, give their
// staff list, confirm the organization as Stephen will interview it, plan
// the day the links go out, and send them on their way. The links due
// then go out by mail, and only those: the leads' at once, nobody's in a
// team that doesn't take part, and no colleague's before their lead has
// talked. A local stack sends no mail anyone receives, so what went out is
// read from the store's outbox (e2e/onboarding-outbox.ts). Its own
// Playwright project, after the onboarding's and the interviews'
// (playwright.config.ts): sending a link tells the team, and nothing
// undoes that.

// Today as the page and core read it alike: core plans in UTC.
test.use({ timezoneId: "UTC", locale: "en-GB" });

/**
 * Today as the page reads it, on its own clock, in UTC as core plans
 * (apps/web/src/onboarding/send-plan.ts's `todayInUtc`). Not the test's
 * clock: the page's goes on faster while the test reads (speech.ts's
 * `readUntil`), about 40 s by the plan, so in the minute before midnight
 * it is the next day there already, and the field's first day with it.
 */
const pageToday = async (page: Page): Promise<string> =>
  await page.evaluate(() => new Date().toISOString().slice(0, 10));

/** How far the page's clock is ahead of core's, which runs on the test's. */
const pageAhead = async (page: Page): Promise<number> =>
  Math.max(0, (await page.evaluate(() => Date.now())) - Date.now());

/** A day as the page's English says it ("Monday, November 23"). */
const said = (day: string): string =>
  new Intl.DateTimeFormat("en", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${day}T12:00:00Z`));

/** Whether `day` is one the plan offers: a working day. */
const isWorkingDay = (day: string): boolean =>
  ![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

const dayMs = 24 * 60 * 60 * 1000;

/** The day `days` from today, as core's plan reads it (UTC). */
const daysFromToday = (days: number): string =>
  new Date(Date.now() + days * dayMs).toISOString().slice(0, 10);

/**
 * What only Grasp's staff do, before the admin starts: the agreements are
 * in place, so links go once they are due. A plan saved by an earlier test
 * is moved to a day still to come, so its alarm sends nothing to the staff
 * list the admin saves before their own plan is made. What earlier tests
 * chose on the admin's steps is cleared, so each step asks again.
 */
const readyForTheAdmin = async (): Promise<void> => {
  const staff = await signInStaff();
  const { core, api } = apiOf(staff);
  try {
    const { roster } = await api.onboarding.view();
    if (roster !== null) {
      await api.onboarding.savePlan({ start: daysFromToday(2) });
    }
    await adminCommand({
      type: "onboarding.agreements",
      payload: {
        agreements: { processing: true, assessment: true, council: "none" },
      },
    });
  } finally {
    core[Symbol.dispose]();
  }
  const admin = apiOf({ cookie: await signInAs(localAdmin) });
  try {
    await admin.api.onboarding.saveChoices(noChoices);
  } finally {
    admin.core[Symbol.dispose]();
  }
};

/**
 * The mail queued to addresses ending in `suffix`: its kind, to whom, and
 * whether the link is left to be filled in as it is sent.
 */
const mailTo = async (suffix: string) => {
  const queued = await queuedMail();
  return queued
    .filter(({ to }) => to.endsWith(suffix))
    .map(({ kind, to, text }) => ({
      kind,
      to,
      slot: text.includes("{{link}}"),
    }))
    .toSorted((one, other) => one.to.localeCompare(other.to));
};

test("the admin signs in, gives the staff list, confirms and plans, and the links that are due go out", async ({
  page,
  cspViolations,
}) => {
  await readyForTheAdmin();
  // The story on "How this works" is told at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The voice is Mistral behind the model gateway, which the local
  // stack doesn't reach: Stephen says nothing, and every line still shows.
  await page.route("**/api/speech", async (route) => {
    await route.fulfill({
      status: 503,
      json: { code: "speech.failed", message: "Not here" },
    });
  });

  // The steps' lines are read silently, at the pace of reading on the
  // page's clock: the test goes on it to read them (`readOn`).
  await installReadingClock(page);
  // Signed out, the onboarding sends them to sign in, and the company's
  // sign-in (the stack's stand-in for Entra) brings them back to it.
  await page.goto("/setup?step=welcome");
  await expect(
    page.getByRole("link", { name: "Invited as a guest? Use a code" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue with Microsoft" }).click();
  await expect(page.getByLabel("Email")).toHaveValue(localAdmin);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Back from signing in, the onboarding opens where core says they are:
  // a plan an earlier test saved puts that at the end. They start over.
  await page.waitForURL(
    (url) => url.origin === origin && url.pathname === "/setup"
  );
  await page.goto("/setup?step=welcome");
  await expect(
    page.getByRole("heading", { level: 1, name: "Pick your language" })
  ).toBeVisible();
  // A language picked, he says hello in it.
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Let’s start" }).click();
  // Which AI Grasp runs on comes first: the stack's providers are
  // connected and a model is chosen (e2e/people.ts), so it goes on.
  await expect(
    page.getByRole("heading", { name: "Which AI should I run on?" })
  ).toBeVisible();
  await readOn(page, page.getByRole("button", { name: "Continue" }));
  await page.getByRole("button", { name: "Continue" }).click();

  // The staff list, dropped right on the step under any sign-in: four
  // people in three teams, Lea leading Sales. Kept, the step goes on as
  // Stephen says so, on the page's quick clock (`readInto`).
  await expect(
    page.getByRole("heading", {
      level: 1,
      // The second, where a test before this one left a list.
      name: /^(?:Who works here|Is this everyone)\?$/u,
    })
  ).toBeVisible();
  const run = crypto.randomUUID().slice(0, 8);
  const email = (name: string) => `${name}.${run}@acme.test`;
  await giveStaffList(page, {
    name: "staff.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Name,Email,Team,Job title,Team lead",
        `Lea Bakker,${email("lea")},Sales,Head of sales,yes`,
        `Sam Visser,${email("sam")},Sales,Account manager,`,
        `Ona Smit,${email("ona")},Ops,Planner,`,
        `Kai de Wit,${email("kai")},Legal,Counsel,`,
      ].join("\n")
    ),
  });

  // Where the documents live, and documents, wait for later.
  await readInto(
    page,
    page.getByRole("heading", {
      name: "Where do you keep your files?",
    })
  );
  await readOn(page, page.getByRole("button", { name: "Skip for now" }));
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(
    page.getByRole("heading", {
      name: "What should I read first?",
    })
  ).toBeVisible();
  await readOn(page, page.getByRole("button", { name: "Skip for now" }));
  await page.getByRole("button", { name: "Skip for now" }).click();

  // Who Stephen talks to: Ona leads Ops, and Legal doesn't take part.
  await expect(
    page.getByRole("heading", { name: "Who shall I talk to?" })
  ).toBeVisible();
  await page.getByRole("button", { name: /^Ops/u }).click();
  await page.getByRole("button", { name: "Ona Smit leads the team" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("checkbox", { name: "Everyone in Legal" }).click();
  await readOn(page, page.getByRole("button", { name: "Continue" }));
  await page.getByRole("button", { name: "Continue" }).click();

  // Plan: the first links go out today, at a moment already past, to
  // every team that takes part. Then on.
  await expect(
    page.getByRole("heading", {
      name: "When shall I send the invitations?",
    })
  ).toBeVisible();
  const today = await pageToday(page);
  const offered = isWorkingDay(today);
  if (offered) {
    const day = page.getByRole("button", { name: said(today), exact: true });
    // A plan saved before opens on its own week, which can be the next.
    if ((await day.count()) === 0) {
      await page.getByRole("button", { name: "A week earlier" }).click();
    }
    await day.click();
    await page.getByLabel("Time", { exact: true }).fill("00:00");
    // What it says is the day it saves: the links due today go out below.
    await expect(
      page
        .getByRole("list", { name: "Who gets their link when" })
        .getByText(`${said(today)} at 00:00`)
    ).toBeVisible();
  }
  await readOn(page, page.getByRole("button", { name: "Continue" }));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: /^All set/u })).toBeVisible();

  const staff = await signInStaff();
  const { core, api } = apiOf(staff);
  // On a weekend the step offers no today: Grasp's staff move the day, as they can.
  if (!offered) {
    await api.onboarding.savePlan({ start: today, at: `${today}T00:00:00Z` });
  }

  // What went out: a link to each lead, once, with the link itself left
  // to be filled in as it is sent. Nothing to Sam, who waits for Lea, nor
  // to Kai, whose team doesn't take part. Just before midnight the page's
  // today is core's tomorrow, and 0:00 comes for core as late as the
  // page's clock is ahead.
  const ours = async () => await mailTo(`.${run}@acme.test`);
  const ahead = await pageAhead(page);
  await expect.poll(ours, { timeout: 30_000 + ahead }).toStrictEqual([
    { kind: "link", to: email("lea"), slot: true },
    { kind: "link", to: email("ona"), slot: true },
  ]);

  // The admin's own view of it: two links out, the rest by the plan.
  try {
    const { roster } = await api.onboarding.view();
    const { links } = await adminSnapshot();
    const out = new Set(
      links.filter(({ sentAt }) => sentAt !== null).map(({ person }) => person)
    );
    expect(
      roster?.people
        .map(({ name, id }) => ({ name, out: out.has(id) }))
        .toSorted((one, other) => one.name.localeCompare(other.name))
    ).toStrictEqual([
      { name: "Kai de Wit", out: false },
      { name: "Lea Bakker", out: true },
      { name: "Ona Smit", out: true },
      { name: "Sam Visser", out: false },
    ]);
  } finally {
    core[Symbol.dispose]();
  }
  // Launched once: the outbox holds each link once, after a while too.
  expect(await ours()).toHaveLength(2);
  expect(cspViolations).toStrictEqual([]);
});
