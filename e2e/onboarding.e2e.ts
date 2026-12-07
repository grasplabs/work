import { readdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect } from "@playwright/test";

import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { test } from "./csp.ts";
import {
  apiOf,
  signInAs,
  signInConfiguredAdmin,
  signInStaff,
  signInTo,
} from "./people.ts";
import type { Person } from "./people.ts";
import { stateDir } from "./stack.ts";

// A client's onboarding, end to end (GRA-320): Grasp's staff put the
// agreements in place from Grasp's admin (e2e/admin-steering.ts), and the
// links that waited for them go out, on the plan the people after it read;
// a member sees the programme's week in their Inbox, from that plan, and
// saves its report; and last, with interviews seeded, the admin sees what
// happens while Stephen talks to the team. Its own Playwright project,
// after all the others (playwright.config.ts). Where an interview stands
// for staff, Grasp's go, and a team asked in late are core's tests
// (apps/core/test/admin-snapshot.test.ts, onboarding-gate.test.ts,
// onboarding-staff-interviews.test.ts), and the admin's own way through
// the wizard is e2e/admin-journey.e2e.ts. A company's own flow and a large
// staff list from Excel run just before these tests, on the same stack
// (e2e/onboarding-flow.e2e.ts); in CI, the e2e (serial) part's stack.

test.describe.configure({ mode: "serial" });

/** Today, as core's plan reads it (UTC). */
const today = (): string => new Date().toISOString().slice(0, 10);

const dayMs = 24 * 60 * 60 * 1000;

/** The day `days` from today, as core's plan reads it (UTC). */
const daysFromToday = (days: number): string =>
  new Date(Date.now() + days * dayMs).toISOString().slice(0, 10);

/**
 * The id core gave the list's team named `name`: a list's own team ids
 * only tie its people to their teams, and core names each team by its
 * members' team's id (GRA-2055), so what a test does with a team after
 * the save goes by the id core read back, as the screens do.
 */
const teamIdOf = (
  roster: { teams: readonly { id: string; name: string }[] } | null,
  name: string
): string => {
  const id = roster?.teams.find((team) => team.name === name)?.id;
  if (id === undefined) {
    throw new Error(`No team ${name} on the list`);
  }
  return id;
};

test("staff put the agreements in place, and the links that waited go out", async ({
  cspViolations,
}) => {
  const staff = await signInStaff();
  // People of their own each attempt: saving them takes the links of
  // the people before them, so the team is not told yet.
  const run = crypto.randomUUID().slice(0, 8);
  const lead = `lea-${run}`;
  const { core, api } = apiOf(staff);
  try {
    await api.onboarding.confirmRoster({
      teams: [
        { id: `sales-${run}`, name: "Sales", lead },
        { id: `ops-${run}`, name: "Ops", lead: null },
      ],
      people: [
        {
          id: lead,
          name: "Lea",
          team: `sales-${run}`,
          email: `${lead}@acme.test`,
        },
        { id: `sam-${run}`, name: "Sam", team: `sales-${run}` },
        { id: `ona-${run}`, name: "Ona", team: `ops-${run}` },
      ],
    });
    await api.onboarding.savePlan({ start: today() });
    await adminCommand({
      type: "onboarding.agreements",
      payload: {
        agreements: {
          processing: false,
          assessment: false,
          council: "waiting",
        },
      },
    });
  } finally {
    core[Symbol.dispose]();
  }

  /** Whose links are out, of this test's people. */
  const out = async (): Promise<string[]> => {
    const { links } = await adminSnapshot();
    return links
      .filter(({ person, sentAt }) => person.endsWith(run) && sentAt !== null)
      .map(({ person }) => person)
      .toSorted();
  };
  // Nothing goes out while the agreements aren't in.
  expect(await out()).toStrictEqual([]);

  await adminCommand({
    type: "onboarding.agreements",
    payload: {
      agreements: { processing: true, assessment: true, council: "none" },
    },
  });

  // At once: the lead's and Ona's; Sam's waits for Lea.
  expect(await out()).toStrictEqual([lead, `ona-${run}`].toSorted());
  expect(cspViolations).toStrictEqual([]);
});

test("the Inbox shows the programme's week so far, and saves its report", async ({
  page,
  cspViolations,
}) => {
  // The plan the first test saved starts today, and Grasp's go is given:
  // any member reads the programme's week.
  const email = `person.${crypto.randomUUID()}@acme.test`;
  const cookie = await signInAs(email);
  const { core, api } = apiOf({ cookie });
  let member: Person;
  try {
    const { userId, role } = await api.whoami();
    member = { userId, email, role, cookie };
  } finally {
    core[Symbol.dispose]();
  }
  await signInTo(page.context(), member);
  await page.goto("/inbox");

  // Nothing waits on them: the week so far stands under the Empty.
  const week = page
    .getByRole("list", { name: "Your weekly report" })
    .getByRole("button", { name: "Week 1 so far" });
  await week.click();

  const sheet = page.getByRole("dialog", { name: "Week 1" });
  await expect(
    sheet.getByRole("heading", {
      name: /of this week's \d+ runs? needed nobody\.$/u,
    })
  ).toBeVisible();
  await expect(sheet.getByText(/· Week 1 of 8 ·/u)).toBeVisible();
  const downloading = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Download" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("weekly-report-week-01.html");
  expect(cspViolations).toStrictEqual([]);
});

/**
 * Writes the onboarding's state straight into its object's local SQLite,
 * as the seed does (scripts/seed/local.ts): what no API can backdate, the
 * interviews of days before today, which the admin's numbers move by.
 */
const onboardingSql = (write: (db: DatabaseSync) => void): void => {
  const dir = path.join(stateDir, "v3/do/grasp-os-core-Onboarding");
  const file = readdirSync(dir).find((name) => name.endsWith(".sqlite"));
  if (file === undefined) {
    throw new Error(`No Onboarding object under ${dir}`);
  }
  const db = new DatabaseSync(path.join(dir, file));
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    write(db);
  } finally {
    db.close();
  }
};

test("while Stephen talks to the team, the admin sees the numbers of every team, however small, and the quiet team", async ({
  page,
  cspViolations,
}) => {
  // Last in the serial run: it replaces the roster, and moves the plan back.
  const admin = await signInConfiguredAdmin();
  const run = crypto.randomUUID().slice(0, 8);
  const sales = `sales-${run}`;
  const service = `service-${run}`;
  const ops = `ops-${run}`;
  const member = (id: string, name: string, team: string) => ({
    id: `${id}-${run}`,
    name,
    team,
  });
  const { core, api } = apiOf(admin);
  try {
    await api.onboarding.confirmRoster({
      teams: [
        { id: sales, name: "Sales", lead: `lea-${run}` },
        { id: service, name: "Service", lead: `lisa-${run}` },
        { id: ops, name: "Ops", lead: `ona-${run}` },
      ],
      people: [
        member("lea", "Lea Bakker", sales),
        ...["Sam", "Sid", "Sue", "Sy", "Saar", "Sem"].map((name) =>
          member(name.toLowerCase(), name, sales)
        ),
        member("lisa", "Lisa de Vries", service),
        ...["Vic", "Vera", "Vos", "Vin", "Val"].map((name) =>
          member(name.toLowerCase(), name, service)
        ),
        // A team of four: its numbers too.
        member("ona", "Ona Smit", ops),
        ...["Oli", "Oz", "Otto"].map((name) =>
          member(name.toLowerCase(), name, ops)
        ),
      ],
    });
    await api.onboarding.savePlan({ start: today() });
    // Once the team is told what was agreed stays: the first test may
    // already have put them in place.
    const { agreed } = await adminSnapshot();
    if (!agreed) {
      await adminCommand({
        type: "onboarding.agreements",
        payload: {
          agreements: { processing: true, assessment: true, council: "none" },
        },
      });
    }
  } finally {
    core[Symbol.dispose]();
  }
  // Seeded interviews: the plan began six days ago, and by yesterday Sales
  // had heard from five of its six, Service from none of its five, asked
  // since the first day, and Ops from its three; Lea and Ona talked, Lisa
  // didn't. Counted under the ids core gave the teams.
  const { roster } = await adminSnapshot();
  const teams = {
    sales: teamIdOf(roster, "Sales"),
    service: teamIdOf(roster, "Service"),
    ops: teamIdOf(roster, "Ops"),
  };
  const yesterday = daysFromToday(-1);
  onboardingSql((db) => {
    db.prepare("UPDATE onboarding SET plan = ? WHERE id = 1").run(
      JSON.stringify({ start: daysFromToday(-6), days: 14 })
    );
    const count = db.prepare(
      "INSERT OR REPLACE INTO team_counts (team, day, asked, talked) VALUES (?, ?, ?, ?)"
    );
    count.run(teams.sales, yesterday, 6, 5);
    // Quiet: nobody talked three working days after its links went out.
    count.run(teams.service, daysFromToday(-6), 5, 0);
    count.run(teams.ops, yesterday, 3, 3);
    const talked = db.prepare(
      "INSERT OR REPLACE INTO interview_states (person, kind, lead_of, started_at, completed_at, updated_at) VALUES (?, 'lead', ?, ?, ?, ?)"
    );
    const at = `${yesterday}T10:00:00.000Z`;
    // Each as the lead of the team they led when their link went out.
    for (const [lead, team] of [
      [`lea-${run}`, teams.sales],
      [`ona-${run}`, teams.ops],
    ] as const) {
      talked.run(lead, team, at, at, at);
    }
  });

  await signInTo(page.context(), admin);
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The voice isn't reached from the local stack: it says nothing.
  await page.route("**/api/speech", async (route) => {
    await route.fulfill({
      status: 503,
      json: { code: "speech.failed", message: "Not here" },
    });
  });
  // The page the interviews were once watched on is gone: its old
  // address goes home.
  await page.goto("/setup?step=listening");
  await expect(page).toHaveURL(/\/$/u);

  // The interviews stand under Settings, Interviews: an old link to
  // Settings, Onboarding leads there.
  await page.goto("/settings/onboarding");
  await expect(page).toHaveURL(/\/settings\/interviews$/u);
  // Colleagues and leads apart: 8 of the 14 asked, and Lea and Ona of
  // the three leads.
  const glance = page.getByRole("list", {
    name: "The interviews at a glance",
  });
  await expect(glance).toContainText("Colleagues talked8 of 14");
  await expect(glance).toContainText("Team leads talked2 of 3");
  // Team by team: numbers for every team, however small.
  const table = page.getByRole("table", { name: "Teams" });
  for (const [team, talked] of [
    ["Sales", "5 of 6"],
    ["Service", "0 of 5"],
    ["Ops", "3 of 3"],
  ] as const) {
    const row = table.getByRole("row").filter({
      has: page.getByRole("rowheader", { name: team, exact: true }),
    });
    // oxlint-disable-next-line no-await-in-loop -- one team at a time
    await expect(
      row.getByRole("progressbar", { name: `How many of ${team} talked` })
    ).toHaveAttribute("aria-valuetext", talked);
  }
  // The quiet team, said in the line of what needs the admin, and a
  // reminder for it one tick away; none for a team where everyone talked.
  await expect(
    page
      .getByRole("list", { name: "What needs you" })
      .getByRole("link", { name: "1 quiet team" })
  ).toBeVisible();
  const quietRow = table.getByRole("row").filter({
    has: page.getByRole("rowheader", { name: "Service", exact: true }),
  });
  await expect(quietRow.getByText("Quiet", { exact: true })).toBeVisible();
  await expect(
    table.getByRole("checkbox", { name: "Select Service" })
  ).toBeEnabled();
  await expect(
    table.getByRole("checkbox", { name: "Select Ops" })
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Send reminder" })
  ).toBeVisible();
  expect(cspViolations).toStrictEqual([]);
});
