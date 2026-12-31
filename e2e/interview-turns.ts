/**
 * Someone's interview on the e2e stack (e2e/interview.e2e.ts and the
 * journeys): their interview sent, signed in as the address it went to, where
 * it stands as Grasp's admin reads it, Stephen's voice outside the
 * conversation refused, as a stack without one does, and the guide before
 * it read through on the page's clock. The conversation
 * itself is with Grasp's agent, which a journey plays in the browser
 * (e2e/interview-agent.ts).
 */
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { expect } from "@playwright/test";
import type { Locator, Page, Route } from "@playwright/test";

import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { apiOf, coreOf, sessionCookie, signInAs, signInTo } from "./people.ts";
import type { Person } from "./people.ts";
import { readInto, readPast } from "./speech.ts";
import { origin } from "./stack.ts";

/** Today, as core's plan reads it (UTC). */
export const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Where `person` stands, as Grasp's admin reads it: their link's standing
 * once core keeps an interview of theirs; undefined while it keeps none.
 */
export const personIn = async (person: string): Promise<string | undefined> => {
  const { interviews, links } = await adminSnapshot();
  if (!interviews.some((interview) => interview.person === person)) {
    return undefined;
  }
  return links.find((link) => link.person === person)?.state;
};

/** The address `person`'s interview goes to on the list: the one they sign in with. */
export const addressOf = (person: string): string => `${person}@acme.test`;

/**
 * Gives `page` the session of `email` signed in with the company's sign-in,
 * as someone opening their interview after signing in once (GRA-1790); the
 * one journey that signs in on the interview's own page does it there.
 */
export const signedInFor = async (page: Page, email: string): Promise<void> => {
  const cookie = await signInAs(email);
  await signInTo(page.context(), { userId: "", email, role: "user", cookie });
};

/**
 * Someone in a team of their own, with their interview out; the path their
 * invitation leads to: the interviews' page, where their account opens
 * theirs.
 */
export const invited = async (
  staff: Person,
  person: string,
  name: string
): Promise<string> => {
  const { core, api } = apiOf(staff);
  try {
    await api.onboarding.confirmRoster({
      teams: [{ id: `team-${person}`, name: "Finance", lead: null }],
      people: [
        { id: person, name, team: `team-${person}`, email: addressOf(person) },
      ],
    });
    await api.onboarding.savePlan({ start: today() });
    await adminCommand({
      type: "onboarding.agreements",
      payload: {
        agreements: { processing: true, assessment: true, council: "none" },
      },
    });
  } finally {
    core[Symbol.dispose]();
  }
  return interviewPagePath;
};

/**
 * The interview core keeps for whoever `page` is signed in as, read over
 * core's connection as their page reads it (`CoreApi.interview`), as JSON.
 */
export const keptFor = async (page: Page): Promise<string> => {
  const cookies = await page.context().cookies(origin);
  const session = cookies.find(({ name }) => name === sessionCookie);
  const core = coreOf({ cookie: decodeURIComponent(session?.value ?? "") });
  try {
    return JSON.stringify(await core.interview().open());
  } finally {
    core[Symbol.dispose]();
  }
};

/**
 * Refuses every line the page asks Stephen's voice to say outside the
 * conversation (the guide, his line as it starts), as a stack without a
 * voice does: each lights up without sound. Answers how many it refused.
 */
export const voiceless = async (page: Page): Promise<{ lines: number }> => {
  const refused = { lines: 0 };
  await page.route("**/api/speech", async (route: Route) => {
    refused.lines += 1;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        code: "speech.unavailable",
        message: "Spoken answers aren't set up for your company yet.",
      }),
    });
  });
  return refused;
};

/**
 * How long the guide may take on the page's clock to its last step, where
 * "I'm ready" is offered (apps/web/src/interview/guide.tsx). Sound is on in
 * these specs and the voice refused (`voiceless`), so each line is read
 * silently at the pace of speech, once: its four lines before "I'm ready"
 * take less than a minute, with room to spare for a longer language. A
 * spec that turns sound off makes each line stand 1.6 times as long
 * (`readMoreShare`): this would have to grow with it.
 */
const guideMs = 90_000;

/**
 * Through the guide to its end, where they press `ready` ("I'm ready" in
 * their language), and on to the conversation's `first` question. The
 * guide plays by itself, a line at a time, each standing as long as it
 * takes to read, and his one line once pressed: read on the page's clock
 * (speech.ts's `installReadingClock`, before the page loads), every step
 * of it. The conversation after it runs on the page's clock as it is: it
 * gives his first line a few seconds on it, which reading on would spend.
 */
export const throughTheGuide = async (
  page: Page,
  { ready, first }: { ready: Locator; first: Locator }
): Promise<void> => {
  // Offered only at the guide's last step, never before it was read.
  await expect(ready).toBeHidden();
  // It comes in moving: a look waits for it to show, not to be still. On
  // CI's runner a still check took most of a look's 100 ms on its own (two
  // animation frames, about 90 ms), so no look ever saw it clickable
  // (December 2026). The press itself waits for it to be still, in real time.
  await readInto(page, ready, guideMs);
  await ready.click();
  // His one line read, the guide goes.
  await readPast(page, ready);
  await expect(first).toBeVisible();
};

/** The talk written beside Stephen: every line of it, as both of them see it. */
export const transcriptOf = (page: Page): Locator =>
  page.getByRole("complementary", { name: "Transcript" });

/**
 * They type rather than talk: writing in the box is all it takes, also
 * while Stephen still shows them round.
 */
export const typesInstead = async (
  page: Page,
  box = "Your answer"
): Promise<void> => {
  await page.getByLabel(box).click();
};

/**
 * What came out of their talk, on cards, one by one: the first says
 * `first`, each is right, and then all of them stand there.
 */
export const goesThroughTheCards = async (
  page: Page,
  first: string
): Promise<void> => {
  await expect(
    page.getByRole("article", { name: first, exact: true })
  ).toBeVisible();
  const right = page.getByRole("button", { name: "That’s right" });
  await expect(async () => {
    await right.click({ timeout: 1000 });
    await expect(right).toBeHidden({ timeout: 1000 });
  }).toPass();
};
