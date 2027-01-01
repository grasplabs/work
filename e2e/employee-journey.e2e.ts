import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { playAgent, shortInterview } from "./interview-agent.ts";
import type { ShortInterview } from "./interview-agent.ts";
import {
  addressOf,
  goesThroughTheCards,
  invited,
  personIn,
  signedInFor,
  throughTheGuide,
  transcriptOf,
  typesInstead,
  voiceless,
} from "./interview-turns.ts";
import { signInStaff } from "./people.ts";
import { installReadingClock } from "./speech.ts";

// An employee's interview, end to end on a phone (GRA-339): they open
// their link at a phone's width, go through the screens before it, have
// the interview by typing with Grasp's agent, agree to its summary, and
// then delete it, which leaves nothing of what they said. The agent is
// played in the browser on the conversation's own socket
// (e2e/interview-agent.ts). Its own Playwright project, after the
// onboarding's and the interviews' (playwright.config.ts): sending a link
// tells the team, and nothing undoes that.

/** What Mila answers. */
const said = "I check it in Exact, then I send it to Sam.";

/** The agent's summary. */
const summary =
  "Let me sum it up. You check each invoice in Exact first, and when it is checked you send it to Sam, who takes it from there. That is the part of your work we talked about today. Is that right?";

/** A small phone's screen, held in portrait, touched rather than clicked. */
test.use({
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
});

/** How long "Delete my interview" is held before it asks (interview/closed.tsx), and a little more. */
const holdMs = 4500;

test("an employee has their interview by typing on a phone, agrees to it, and deletes it", async ({
  page,
  cspViolations,
}) => {
  const staff = await signInStaff();
  const run = crypto.randomUUID().slice(0, 8);
  const person = `mila-${run}`;
  const link = await invited(staff, person, "Mila");
  await voiceless(page);
  const told: { interview?: ShortInterview } = {};
  const played = await playAgent(page, async (agent) => {
    told.interview = await shortInterview(agent, {
      first: "Hi Mila, I'm Stephen. What do you do most?",
      facts: [
        {
          tag: "system",
          text: "You check the invoice in Exact.",
          record: "Check the invoice in Exact.",
          quote: "check it in Exact",
        },
      ],
      summary,
    });
  });

  // The screens before it: their language, what this is, the guide, read
  // through.
  await signedInFor(page, addressOf(person));
  await installReadingClock(page);
  await page.goto(link);
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Let’s start" }).click();
  await typesInstead(page);
  // The interview, typed.
  await throughTheGuide(page, {
    ready: page.getByRole("button", { name: "I’m ready" }),
    first: transcriptOf(page).getByText("What do you do most?"),
  });
  // Typed, he isn't heard: what he asks stands over the whole screen. Closed,
  // the screen is his, until they ask for it again.
  const jump = page.locator(
    '#interview-transcript [data-slot="message-scroller-button"]'
  );
  await page.getByRole("button", { name: "Close transcript" }).click();
  await expect(transcriptOf(page)).toBeHidden();
  await expect(jump).toHaveCSS("display", "none");
  await page.getByRole("button", { name: "Transcript", exact: true }).click();
  await expect(transcriptOf(page)).toBeInViewport({ ratio: 0.9 });
  await expect(jump).toHaveCSS("display", "flex");
  const answer = page.getByLabel("Your answer");
  await answer.fill(said);
  await answer.press("Enter");

  // What came out of it, and they agree to it as it is.
  await goesThroughTheCards(page, "You check the invoice in Exact");
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(
    page.getByRole("heading", { name: "Thank you, Mila." })
  ).toBeVisible();
  await expect.poll(async () => await personIn(person)).toBe("completed");

  // Deleting is held, then asked, then done.
  const remove = page.getByRole("button", { name: "Delete my interview" });
  await remove.scrollIntoViewIfNeeded();
  const box = await remove.boundingBox();
  await page.mouse.move(
    (box?.x ?? 0) + (box?.width ?? 0) / 2,
    (box?.y ?? 0) + (box?.height ?? 0) / 2
  );
  await page.mouse.down();
  const asking = page.getByRole("alertdialog", {
    name: "Delete your interview?",
  });
  await expect(asking).toBeVisible({ timeout: holdMs * 2 });
  await page.mouse.up();
  await asking.getByRole("button", { name: "Delete it" }).click();
  await expect(
    page.getByRole("heading", { name: "Deleted. Nothing you said is kept." })
  ).toBeVisible();

  // Nothing of it is kept in core, nor on the page opened again.
  await expect.poll(async () => await personIn(person)).toBeUndefined();
  await page.reload();
  // Opened again, it starts over, at the language: what it shows is read,
  // then counted.
  await expect(
    page.getByRole("heading", { name: "Pick your language" })
  ).toBeVisible();
  await expect(page.getByText(said)).toHaveCount(0);
  expect({
    failed: played.failed,
    opened: played.opened,
    answer: told.interview?.answer,
    yes: told.interview?.yes,
    csp: cspViolations,
  }).toStrictEqual({
    failed: [],
    opened: 1,
    answer: said,
    yes: "Yes, that’s correct.",
    csp: [],
  });
});
