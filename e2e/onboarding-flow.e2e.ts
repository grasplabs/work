import { flowScreens, flowSteps } from "@grasp-os/shared/onboarding-flow";
import type {
  FlowStep,
  OnboardingFlow,
} from "@grasp-os/shared/onboarding-flow";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { test } from "./csp.ts";
import { apiOf, signInAs, signInConfiguredAdmin, signInTo } from "./people.ts";
import { installReadingClock, lineOf, readInto, readOnto } from "./speech.ts";
import { workbookOf } from "./staff-workbook.ts";

// A company's own onboarding flow, end to end: a flow of the AI step
// alone, and none at all; and a staff list of 170 people from Excel on
// who's who. Each
// closes the deployment, changes its flow or replaces its roster, which
// signs out, turns away or changes what everyone else on the stack sees,
// so they run in a project of their own, one test at a time
// (playwright.config.ts): before the onboarding's other tests
// (e2e/onboarding.e2e.ts), while nobody on the team is told yet, on the
// same stack, after the App built with packages; in CI, the e2e (serial)
// part's stack.

test.describe.configure({ mode: "serial" });

/** A flow with only the steps in `on`, and nothing of Grasp's before them. */
const flowWithOnly = (on: readonly FlowStep[]): OnboardingFlow => ({
  on: true,
  steps: flowSteps.map((id) => ({ id, on: on.includes(id) })),
  grasp: {
    kickoff: false,
    agreements: { processing: false, assessment: false, council: false },
  },
  opens: "finished",
});

test("an admin whose company's flow is the AI step alone makes that one choice and is in, and so is the company", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  await adminCommand({ type: "onboarding.gate.close", payload: {} });
  await adminCommand({
    type: "onboarding.flow",
    payload: { flow: flowWithOnly(["ai"]) },
  });
  try {
    // Nobody is interviewed, but its admin hasn't finished: still closed.
    const waiting = `person.${crypto.randomUUID()}@acme.test`;
    await expect(signInAs(waiting)).rejects.toThrow(/not_open_yet/u);

    await signInTo(page.context(), admin);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/setup");
    await expect(
      page.getByRole("heading", { name: "Choose the AI Grasp runs on" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    // The last screen of its flow: the admin is in the platform, and it opened.
    await page.waitForURL((url) => url.pathname === "/");
    await expect
      .poll(async () => {
        const { gate } = await adminSnapshot();
        return gate.open;
      })
      .toBe(true);
    await expect(signInAs(waiting)).resolves.toBeTruthy();
  } finally {
    // All of it again, and open, for the tests after this one.
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
  }
});

/** How often the waiting page asks whether Grasp gave its go (apps/web's onboarding/waiting-for-go.tsx). */
const lookAgainMs = 30_000;

test("an admin whose company's Grasp opens only on Grasp's go finishes, waits signed in, can't reach the platform, and is in on the go without signing in again", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  await adminCommand({ type: "onboarding.gate.close", payload: {} });
  // The welcome alone: a screen no test before this one finished, so the
  // admin starts on it rather than waiting already.
  await adminCommand({
    type: "onboarding.flow",
    payload: { flow: { ...flowWithOnly(["welcome"]), opens: "go" } },
  });
  try {
    await signInTo(page.context(), admin);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // The page's own clock, which the test moves on to the waiting page's
    // next look rather than waiting for it, while the page waits on
    // nothing from core.
    await installReadingClock(page);
    await page.goto("/setup");
    await expect(
      page.getByRole("heading", { name: "Pick your language" })
    ).toBeVisible();
    await page.getByRole("button", { name: "English" }).click();

    // The last screen opens nothing: the admin waits, signed in.
    const waiting = page.getByRole("heading", {
      name: "Your setup is finished",
    });
    await readInto(page, waiting);
    // No interviews in this flow, so none are spoken of.
    await expect(
      page.getByText("Grasp will let you know when you can start using it.")
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "See how the interviews are going" })
    ).toHaveCount(0);
    const { gate } = await adminSnapshot();
    expect(gate.open).toBe(false);

    // The platform stays closed to them, as anyone's in the setup.
    await page.goto("/");
    await page.waitForURL((url) => url.pathname === "/setup");
    await readInto(page, waiting);

    // On Grasp's go, the page's next look takes them to the platform by
    // itself, on the same session.
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
    await readOnto(page, "/", 2 * lookAgainMs);
    await expect(waiting).toHaveCount(0);
  } finally {
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
  }
});

test("an admin waiting for Grasp's go follows the interviews on their page alone, in the setup's frame, and goes back to the wait", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  // The interviews go by the staff list: who's who comes before them.
  const flow: OnboardingFlow = {
    ...flowWithOnly(["welcome", "company", "interviews"]),
    opens: "go",
  };
  // Everything it changes on the shared stack inside the try, so the
  // finally puts it back for the tests after this one, whatever fails.
  try {
    await adminCommand({ type: "onboarding.gate.close", payload: {} });
    await adminCommand({ type: "onboarding.flow", payload: { flow } });
    // Every screen finished, as the admin's last press does: they wait.
    const { core, api } = apiOf(admin);
    try {
      await api.onboarding.finishSteps(flowScreens(flow));
    } finally {
      core[Symbol.dispose]();
    }
    await signInTo(page.context(), admin);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/setup");
    const waiting = page.getByRole("heading", {
      name: "Your setup is finished",
    });
    await expect(waiting).toBeVisible();

    // The interviews, a click away, on a page of their own in the
    // setup's frame: its way back and its way out, and the page's own
    // way to the onboarding while nobody is interviewed yet.
    await page
      .getByRole("button", { name: "See how the interviews are going" })
      .click();
    await page.waitForURL((url) => url.pathname === "/onboarding/interviews");
    await expect(
      page.getByRole("heading", { name: "Interviews", level: 1 })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No interviews yet" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Leave for now" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await page.waitForURL((url) => url.pathname === "/setup");
    await expect(waiting).toBeVisible();

    // The Brain's address for them leads to the same page alone.
    await page.goto("/brain/interviews");
    await page.waitForURL((url) => url.pathname === "/onboarding/interviews");
    await page.getByRole("link", { name: "Open the onboarding" }).click();
    await page.waitForURL((url) => url.pathname === "/setup");
    await expect(waiting).toBeVisible();
  } finally {
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
  }
});

/**
 * The admin's page at /setup, signed in, still, with the voice saying
 * nothing (it isn't reached from the local stack) and its reading clock
 * in place.
 */
const setupOf = async (
  page: Page,
  admin: Awaited<ReturnType<typeof signInConfiguredAdmin>>
): Promise<void> => {
  await signInTo(page.context(), admin);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/speech", async (route) => {
    await route.fulfill({
      status: 503,
      json: { code: "speech.failed", message: "Not here" },
    });
  });
  await installReadingClock(page);
  await page.goto("/setup");
};

/** Dropbox not asked for yet, whatever a test before left. */
const dropboxUnasked = async (api: ReturnType<typeof apiOf>["api"]) => {
  const before = await api.onboarding.choices();
  await api.onboarding.saveChoices({
    ...before,
    sourcesWanted: before.sourcesWanted.filter((name) => name !== "Dropbox"),
  });
};

test("an admin waiting for Grasp's go goes back to a screen, changes what they chose there, and is back on the last screen without the screens between", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  const flow: OnboardingFlow = {
    ...flowWithOnly(["welcome", "sources", "about"]),
    opens: "go",
  };
  const { core, api } = apiOf(admin);
  try {
    await adminCommand({ type: "onboarding.gate.close", payload: {} });
    await adminCommand({ type: "onboarding.flow", payload: { flow } });
    // Every screen finished, as the admin's last press does: they wait.
    await api.onboarding.finishSteps(flowScreens(flow));
    await dropboxUnasked(api);
    await setupOf(page, admin);
    const waiting = page.getByRole("heading", {
      name: "Your setup is finished",
    });
    await readInto(page, waiting);

    // The foot's Back leads to the last screen of the setup, the plan's
    // story, which offers its own way straight back to the end.
    const steps = page.getByRole("navigation", { name: "Steps" });
    await steps.getByRole("button", { name: "Back" }).click();
    const story = page.locator("section", {
      has: page.getByRole("heading", { name: "What happens next" }),
    });
    await readInto(page, story);
    await story.getByRole("button", { name: "Skip to the end" }).click();
    await readInto(page, waiting);
    await expect(page).toHaveURL((url) => url.search === "");

    // Back again, and on back from the story, as before it was finished.
    await steps.getByRole("button", { name: "Back" }).click();
    await readInto(page, story);
    await story.getByRole("button", { name: "Back" }).click();
    const sources = page.getByRole("heading", {
      name: "Where does your company’s knowledge live?",
    });
    await readInto(page, sources);
    // What they chose there changes as it did then.
    const dropbox = page.getByRole("button", { name: "Dropbox" });
    await dropbox.click();
    await expect(dropbox).toHaveAttribute("aria-pressed", "true");
    await steps.getByRole("button", { name: "Back" }).click();
    await readInto(
      page,
      page.getByRole("heading", { name: "Pick your language" })
    );

    // From there, straight back to the end, past the screens between.
    await steps.getByRole("button", { name: "Skip to the end" }).click();
    await readInto(page, waiting);
    await expect(page).toHaveURL((url) => url.search === "");

    // Kept, and still finished and held: nothing opened, nothing undone.
    const after = await api.onboarding.choices();
    const { gate } = await adminSnapshot();
    const place = await api.onboarding.place();
    expect({
      asked: after.sourcesWanted.includes("Dropbox"),
      // Every screen of this flow still finished (core keeps those of
      // flows before it too).
      finished: flowScreens(flow).every((step) => place.done.includes(step)),
      gate: gate.open,
      behind: await api.onboarding.behind(),
    }).toStrictEqual({
      asked: true,
      finished: true,
      gate: false,
      behind: false,
    });
  } finally {
    core[Symbol.dispose]();
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
  }
});

test("an admin of a company that opened as they finished goes back to a screen, changes it, and skips to the plan's story, which offers no way past itself", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  const flow = flowWithOnly(["welcome", "sources", "about"]);
  const { core, api } = apiOf(admin);
  try {
    await adminCommand({ type: "onboarding.flow", payload: { flow } });
    await api.onboarding.finishSteps(flowScreens(flow));
    await dropboxUnasked(api);
    await setupOf(page, admin);
    // Finished, the setup opens on its last screen: the plan's story.
    const story = page.locator("section", {
      has: page.getByRole("heading", { name: "What happens next" }),
    });
    await readInto(page, story);
    await story.getByRole("button", { name: "Back" }).click();
    await readInto(
      page,
      page.getByRole("heading", {
        name: "Where does your company’s knowledge live?",
      })
    );
    const dropbox = page.getByRole("button", { name: "Dropbox" });
    await dropbox.click();
    await expect(dropbox).toHaveAttribute("aria-pressed", "true");
    const steps = page.getByRole("navigation", { name: "Steps" });
    await steps.getByRole("button", { name: "Skip to the end" }).click();
    await readInto(page, story);
    await expect(
      story.getByRole("button", { name: "Skip to the end" })
    ).toHaveCount(0);

    const after = await api.onboarding.choices();
    const place = await api.onboarding.place();
    const { gate } = await adminSnapshot();
    expect({
      asked: after.sourcesWanted.includes("Dropbox"),
      // Every screen of this flow still finished (core keeps those of
      // flows before it too).
      finished: flowScreens(flow).every((step) => place.done.includes(step)),
      gate: gate.open,
    }).toStrictEqual({
      asked: true,
      finished: true,
      gate: true,
    });
  } finally {
    core[Symbol.dispose]();
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
  }
});

test("a company that goes through no onboarding is open at once, and its admin is never sent to one", async ({
  page,
}) => {
  const admin = await signInConfiguredAdmin();
  await adminCommand({ type: "onboarding.gate.close", payload: {} });
  await adminCommand({
    type: "onboarding.flow",
    payload: { flow: { ...flowWithOnly([]), on: false } },
  });
  try {
    const opened = await adminSnapshot();
    expect(opened.gate.open).toBe(true);
    const member = `person.${crypto.randomUUID()}@acme.test`;
    await expect(signInAs(member)).resolves.toBeTruthy();

    // Signed in, the admin stays home; asked for by its address, the onboarding sends them there.
    await signInTo(page.context(), admin);
    await page.goto("/");
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await page.goto("/setup");
    await page.waitForURL((url) => url.pathname === "/");
    await expect(
      page.getByRole("heading", { name: "Choose the AI Grasp runs on" })
    ).toHaveCount(0);
  } finally {
    await adminCommand({ type: "onboarding.flow", payload: { flow: null } });
    await adminCommand({ type: "onboarding.gate.open", payload: {} });
  }
});

/** The teams of a staff list of a company that size. */
const nineTeams = [
  "Sales",
  "Customer service",
  "Planning",
  "Field service",
  "Warehouse",
  "Finance",
  "HR",
  "IT",
  "Marketing",
];

test("a staff list of 170 people in 9 teams, from Excel, is kept; the same list again changes nothing", async ({
  page,
  cspViolations,
}) => {
  const admin = await signInConfiguredAdmin();
  await signInTo(page.context(), admin);
  // The voice isn't reached from the local stack: what the page asks of it is kept, and it says nothing.
  const asked: { text: string }[] = [];
  await page.route("**/api/speech", async (route) => {
    asked.push(lineOf(route.request()));
    await route.fulfill({
      status: 503,
      json: { code: "speech.failed", message: "Not here" },
    });
  });
  const run = crypto.randomUUID().slice(0, 8);
  const rows = Array.from({ length: 170 }, (_, at) => {
    const team = nineTeams[at % nineTeams.length] ?? "Sales";
    return [
      `Person ${at + 1}`,
      `person${at + 1}.${run}@acme.test`,
      team,
      at < nineTeams.length ? `Head of ${team}` : "Employee",
      at < nineTeams.length ? "yes" : "",
    ];
  });
  const list = {
    name: "staff.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: workbookOf([
      ["Name", "Email", "Team", "Job title", "Team lead"],
      ...rows,
    ]),
  };
  // Kept, the list shows as read while Stephen says he has it, and the
  // step goes on by itself (apps/web/src/onboarding/company-step.tsx).
  const counted = "170 people in 9 teams";
  const gotIt = "Good, now I have a clear picture of who works where.";
  const next = "Where does your company’s knowledge live?";

  // He says it in the time it takes to read, on the page's clock, which
  // the test goes on (`readInto`).
  await installReadingClock(page);
  await page.goto("/setup?step=company");
  await expect(
    page.getByRole("heading", { name: "Import your staff" })
  ).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(list);
  await expect(page.getByText(counted)).toBeVisible();
  await readInto(page, page.getByRole("heading", { name: next }));
  expect(asked.some((line) => line.text === gotIt)).toBe(true);

  const { core, api } = apiOf(admin);
  try {
    const { roster: kept } = await api.onboarding.view();
    expect({
      people: kept?.people.length,
      teams: kept?.teams.map(({ name }) => name).toSorted(),
      led: kept?.teams.every(({ lead }) => lead !== null),
    }).toStrictEqual({
      people: 170,
      teams: nineTeams.toSorted(),
      led: true,
    });

    // The same list again, on another visit: read and gone on from again, and nothing changes.
    await page.goto("/setup?step=company");
    await expect(
      page.getByRole("heading", { name: "Import your staff" })
    ).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(list);
    await expect(page.getByText(counted)).toBeVisible();
    await readInto(page, page.getByRole("heading", { name: next }));
    const again = await api.onboarding.view();
    expect(again.roster).toStrictEqual(kept);

    // All 170 on the leads step, every team open, scrolled to the end: the list scrolls in itself,
    // and the page around it ends at the window, its title and foot in sight.
    await page.goto("/setup?step=leads");
    const people = page.getByRole("list", { name: "People" });
    await expect(people).toBeVisible();
    const closedTeam = people.locator('button[aria-expanded="false"]');
    // One team at a time: each press draws the list anew.
    const openAll = async (): Promise<void> => {
      if ((await closedTeam.count()) > 0) {
        await closedTeam.first().click();
        await openAll();
      }
    };
    await openAll();
    await people.evaluate((shown) => {
      shown.scrollTop = shown.scrollHeight;
    });
    const scrolled = await page.evaluate(() => {
      const shown = document.querySelector('ul[aria-label="People"]');
      const whole = document.scrollingElement;
      // The frame's own room, between its header and its foot.
      const room = document.querySelector("main")?.parentElement;
      return {
        listScrolls: shown !== null && shown.scrollHeight > shown.clientHeight,
        pageScrolls: whole !== null && whole.scrollHeight > whole.clientHeight,
        roomScrolls:
          room !== null &&
          room !== undefined &&
          room.scrollHeight > room.clientHeight,
      };
    });
    expect(scrolled).toStrictEqual({
      listScrolls: true,
      pageScrolls: false,
      roomScrolls: false,
    });
    await expect(
      page.getByRole("heading", { name: "Choose who to interview" })
    ).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "Continue" })
    ).toBeInViewport();
  } finally {
    core[Symbol.dispose]();
  }
  expect(cspViolations).toStrictEqual([]);
});
