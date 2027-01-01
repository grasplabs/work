import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { answerSpeech } from "./speech.ts";

// Stephen says each step of the admin's onboarding as it arrives
// (apps/web/src/voice): in his own words for it, else its title and its
// line when the line is words alone, in the page's language. With his voice off, kept in this browser,
// nothing is asked of the voice. The page's speech requests are answered
// with silence the length of the line (e2e/speech.ts).

// Sound plays without a press first, as once the admin has clicked their way in.
test.use({
  launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
});

const sourcesHeading = "Where do you keep your files?";
const documentsHeading = "What should I read first?";

/** Turns his voice `to`, behind the header's More. */
const turnVoice = async (page: Page, to: "off" | "on"): Promise<void> => {
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: `Turn my voice ${to}` }).click();
};

test("the admin goes through steps and back, with his voice on and off", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("setupVoice");
  const page = await pageOf(admin);
  const asked = await answerSpeech(page);

  // Voice on: the welcome is said, in the page's language.
  await page.goto("/setup?step=welcome");
  await expect
    .poll(() =>
      asked.find(
        (line) => line.text === "Hi, I’m Stephen. Which language do you speak?"
      )
    )
    .toMatchObject({ language: "en" });

  // Each step is said as it arrives, in his own words for it.
  await page.goto("/setup?step=sources");
  await expect(
    page.getByRole("heading", { name: sourcesHeading })
  ).toBeVisible();
  await expect
    .poll(() =>
      asked.some(
        (line) =>
          line.text ===
          "Where do you keep your documents and notes? Pick what you use. If I can connect it now, its sign-in opens right away. The rest I note down, and we connect it later. I only read what you share with me."
      )
    )
    .toBe(true);

  // On to the documents, and back.
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(
    page.getByRole("heading", { name: documentsHeading })
  ).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: sourcesHeading })
  ).toBeVisible();

  // Voice off: kept in this browser, and nothing more is asked of the voice.
  await turnVoice(page, "off");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: sourcesHeading })
  ).toBeVisible();
  const before = asked.length;
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(
    page.getByRole("heading", { name: documentsHeading })
  ).toBeVisible();
  // The way back in the header goes back a step.
  await page
    .getByRole("navigation", { name: "Steps" })
    .getByRole("button", { name: "Back" })
    .click();
  await expect(
    page.getByRole("heading", { name: sourcesHeading })
  ).toBeVisible();
  expect(asked.length).toBe(before);
});

/** Before the admin chose anything; the onboarding's store is the deployment's one. */
const noChoices = {
  sources: [],
  sourcesWanted: [],
  hr: null,
};

/** What `ask` gets of `person`'s API, on a connection of its own. */
const withApi = async <T>(
  person: Person,
  ask: (api: ReturnType<typeof apiOf>["api"]) => Promise<T>
): Promise<T> => {
  const { core, api } = apiOf(person);
  try {
    return await ask(api);
  } finally {
    core[Symbol.dispose]();
  }
};

// What the admin chooses on these steps is kept in the deployment's one
// store, which the steps above read too: so this runs in the same file,
// one after the other, and leaves nothing chosen.
test("the admin connects SharePoint and notes Confluence", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("setupConnect");
  const leaveNothingChosen = async () => {
    await withApi(
      admin,
      async (api) => await api.onboarding.saveChoices(noChoices)
    );
  };
  try {
    await leaveNothingChosen();
    const page = await pageOf(admin);
    await answerSpeech(page);
    await page.goto("/setup?step=sources");
    const places = page.getByRole("list", {
      name: "Where your documents live",
    });

    // SharePoint comes with the company's Microsoft sign-in, and Microsoft
    // 365 is connected for everyone (e2e/connections-seed.ts): connected.
    await places.getByRole("button", { name: "SharePoint" }).click();
    await expect(
      places
        .getByRole("listitem")
        .filter({ hasText: /SharePoint\s*, connected/u })
    ).toBeVisible();
    // Confluence has no connector in this release: noted.
    await places.getByRole("button", { name: "Confluence" }).click();
    await expect(
      places.getByRole("button", { name: /^Confluence\s*, noted$/u })
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(
      page.getByRole("heading", { name: documentsHeading })
    ).toBeVisible();
    await page.getByRole("button", { name: "Skip for now" }).click();

    // Who Stephen talks to comes next; the setup asks for no HR platform.
    await expect(
      page.getByRole("heading", { name: "Who shall I talk to?" })
    ).toBeVisible();

    await expect(
      withApi(admin, async (api) => await api.onboarding.choices())
    ).resolves.toStrictEqual({
      sources: ["sharepoint", "confluence"],
      sourcesWanted: [],
      hr: null,
    });
  } finally {
    await leaveNothingChosen();
  }
});
