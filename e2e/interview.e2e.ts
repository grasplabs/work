import { expect } from "@playwright/test";

import { adminSnapshot } from "./admin-steering.ts";
import { test } from "./csp.ts";
import { notes, playAgent, sumsUp } from "./interview-agent.ts";
import {
  addressOf,
  invited,
  keptFor,
  personIn,
  signedInFor,
  throughTheGuide,
  voiceless,
} from "./interview-turns.ts";
import { fakeModelRequests } from "./model-fake.ts";
import { signInStaff } from "./people.ts";
import { installReadingClock } from "./speech.ts";

// Someone's own interview, end to end (GRA-345, GRA-346, GRA-382,
// GRA-1790): they open the interviews' page their invitation leads to,
// sign in with the company's sign-in and are back on it, choose their language, agree to take part, choose to
// type in the guide, and talk with Grasp's agent: it writes down what
// they said as it talks, they stop for now and carry on, it sums the
// interview up, they put something in it right and agree, and core keeps
// it agreed to. The agent is played in the browser on the conversation's
// own socket (e2e/interview-agent.ts), opened by core on Grasp's key at
// the stack's fake ElevenLabs. Its own Playwright project, after the
// onboarding's (playwright.config.ts): sending an invitation tells the
// team, and nothing undoes that.

/** The conversations core read back from ElevenLabs' fake, by their IDs. */
const conversationsRead = async (): Promise<Set<string>> => {
  const requests = await fakeModelRequests();
  return new Set(
    requests.flatMap(({ path }) => {
      const id = /^\/v1\/convai\/conversations\/(?<id>conv_\w+)$/u.exec(path)
        ?.groups?.id;
      return id === undefined ? [] : [id];
    })
  );
};

test("someone has their interview typed, stops for now and carries on, puts the summary right and agrees to it", async ({
  page,
}) => {
  const tooltipWarnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[ui-sdk] tooltip")) {
      tooltipWarnings.push(message.text());
    }
  });
  const staff = await signInStaff();
  const run = crypto.randomUUID().slice(0, 8);
  const person = `noor-${run}`;
  const link = await invited(staff, person, "Noor");
  await voiceless(page);
  const told: Record<string, string> = {};
  const played = await playAgent(page, async (agent, before) => {
    if (before === 0) {
      told.start = await agent.context();
      agent.says("Hi Noor, I'm Stephen. What do you do most?");
      const answer = await agent.heard();
      told.answer = answer;
      told.noted = await notes(agent, [
        {
          tag: "system",
          text: "You check the invoice in Exact.",
          record: "Check the invoice in Exact.",
          quote: "check it in Exact",
        },
        {
          tag: "handoff",
          text: "You send it to Sam.",
          record: "Send it to Sam.",
          quote: "send it to Sam",
        },
        // Words they never said: left out.
        {
          tag: "system",
          text: "You approve it in SAP.",
          record: "Approve it in SAP.",
          quote: "approve it in SAP",
        },
      ]);
      agent.says("Thanks. And what happens after Sam has it?");
      told.leaving = await agent.heard();
      agent.says("Do you want to stop for now? What you said is kept.");
      await agent.heard();
      await agent.calls("stop_for_now", {});
      agent.says("Bye for now. Open the same link to carry on.");
      await agent.hangsUp();
      return;
    }
    told.back = await agent.context();
    await sumsUp(
      agent,
      "Let me sum it up. You check each invoice in Exact first, and when it is checked you send it to Sam, who takes it from there. That is the part of your work we talked about today. Is that right?"
    );
    told.change = await agent.heard();
    told.changed = await notes(
      agent,
      [],
      [
        {
          id: "f2",
          text: "You send it to Kim in finance.",
          record: "Send it to Kim in finance.",
        },
      ]
    );
    agent.says(
      "Let me sum it up again. You check each invoice in Exact first, and when it is checked you send it to Kim in finance, who takes it from there. That is the part of your work we talked about today. Is that right now?"
    );
    told.yes = await agent.heard();
    agent.says("Thank you, Noor. Goodbye.");
    await agent.hangsUp();
  });

  // They sign in with the company's sign-in, told first that it records
  // it, and come back to their interview (GRA-1790).
  await installReadingClock(page);
  await page.goto(link);
  await expect(
    page.getByRole("heading", { name: "Sign in to open your conversation" })
  ).toBeVisible();
  await expect(
    page.getByText("Your company’s sign-in records it, like every sign-in.")
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^Sign in with /u })
    .first()
    .click();
  await page.getByLabel("Email").fill(addressOf(person));
  await page.getByRole("button", { name: "Sign in" }).click();

  // Their language, then what this is, and they agree to take part.
  await page.getByRole("button", { name: "English" }).click();
  await expect(
    page.getByRole("heading", { name: /^Hi Noor, got a few minutes/u })
  ).toBeVisible();
  const privacy = page.getByRole("button", { name: "what happens to them" });
  await expect(privacy).toBeInViewport();
  expect(
    await privacy.evaluate((button) => {
      const line = button.parentElement;
      if (!line) {
        return null;
      }
      const rect = line.getBoundingClientRect();
      const style = getComputedStyle(line);
      const padding = Number(style.paddingBottom.slice(0, -2));
      return {
        bottom: Math.round(innerHeight - rect.bottom + padding),
        lines: Math.round(
          (rect.height - padding) / Number(style.lineHeight.slice(0, -2))
        ),
      };
    })
  ).toStrictEqual({ bottom: 20, lines: 1 });
  await page.getByRole("button", { name: "Let’s begin" }).click();

  // The guide shows the way round; they choose to type, read it through,
  // and say they're ready.
  const answerBox = page.locator('[data-guide="answer"] form');
  await expect(answerBox).toBeVisible();
  await expect
    .poll(
      async () =>
        await answerBox.evaluate((form) => {
          const card = form
            .closest("[data-talk-room]")
            ?.firstElementChild?.getBoundingClientRect();
          const wave = form.querySelector("canvas")?.getBoundingClientRect();
          const mic = form
            .querySelector('[data-guide="mute"]')
            ?.getBoundingClientRect();
          const box = form.getBoundingClientRect();
          return (
            card &&
            wave &&
            mic &&
            box.left > card.left &&
            box.right < card.right &&
            box.bottom < card.bottom &&
            wave.width > 0 &&
            wave.right < mic.left
          );
        })
    )
    .toBe(true);
  await page.getByRole("button", { name: "Type instead" }).click();
  // He asks, in the transcript beside him; they answer by typing, and what he
  // wrote down is marked in their words.
  const transcript = page.getByRole("complementary", { name: "Transcript" });
  await throughTheGuide(page, {
    ready: page.getByRole("button", { name: "I’m ready" }),
    first: transcript.getByText("Hi Noor, I'm Stephen. What do you do most?"),
  });
  const answer = page.getByLabel("Your answer");
  await answer.fill("I check it in Exact, then I send it to Sam.");
  await answer.press("Enter");
  await expect(
    transcript.getByText("Thanks. And what happens after Sam has it?")
  ).toBeVisible();
  await expect(transcript.locator("mark")).toHaveText([
    "check it in Exact",
    "send it to Sam",
  ]);

  await expect(
    transcript.locator('[data-slot="message-scroller-viewport"]')
  ).toHaveCSS("overscroll-behavior-y", "none");
  const question = transcript.locator('[data-line-from="stephen"] p').last();
  const reply = transcript.locator('[data-line-from="person"] p').last();
  await expect(question).toHaveCSS("border-bottom-left-radius", "4px");
  await expect(question).toHaveCSS("border-bottom-right-radius", "20px");
  await expect(reply).toHaveCSS("border-bottom-right-radius", "4px");
  await expect(reply).toHaveCSS("border-bottom-left-radius", "20px");
  // They have to go: he asks whether they are sure, and lets them go.
  await answer.fill("Sorry, I have to go now.");
  await answer.press("Enter");
  await expect(
    transcript.getByText("Do you want to stop for now? What you said is kept.")
  ).toBeVisible();
  await answer.fill("Yes, please.");
  await answer.press("Enter");
  await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
  await expect.poll(async () => await personIn(person)).toBe("incomplete");

  // Back on the link, the conversation opens again where it was: he sums
  // it up, they put something right, and agree to it.
  await page.reload();
  const summary = page.getByRole("region", {
    name: "Here’s what I wrote down",
  });
  await expect(summary).toContainText("you send it to Sam");
  // He introduces the cards one by one; Next goes on sooner.
  await summary.getByRole("button", { name: "Next" }).click();
  await summary.getByRole("button", { name: "See overview" }).click();
  await page.setViewportSize({ width: 375, height: 667 });
  const lastCard = summary.getByRole("listitem").last();
  const artwork = async () =>
    await lastCard.locator("img").evaluate((image) => ({
      source: image.getAttribute("src"),
      banner:
        image.parentElement &&
        getComputedStyle(image.parentElement).backgroundImage,
    }));
  const before = await artwork();
  await summary.getByRole("button", { name: "Remove point 1" }).click();
  expect(await artwork()).toStrictEqual(before);
  await expect(summary.getByRole("status")).toHaveText("Removed.");
  await summary.getByRole("button", { name: "Undo" }).click();
  // A card takes no nonsense: it stays open, and he says so.
  await summary
    .getByRole("button", { name: "Edit", exact: true })
    .last()
    .click();
  const open = summary.getByRole("listitem").getByRole("textbox");
  await open.fill(".");
  await open.press("Enter");
  await expect(summary.getByRole("status")).toContainText(
    "doesn’t really make sense"
  );
  await open.press("Escape");
  await expect(summary.getByRole("status")).toContainText(
    "Check if this looks right"
  );
  await page.getByRole("button", { name: "Change something" }).click();
  await expect(answer).toBeInViewport();
  await answer.fill("Not Sam: I send it to Kim in finance.");
  await answer.press("Enter");
  await expect(summary).toContainText("you send it to Kim in finance");
  const task = summary
    .getByRole("listitem")
    .filter({ hasText: "Kim in finance" });
  // The cards are right now; only then does he ask for their picks.
  await page.getByRole("button", { name: "Looks good" }).click();
  await expect(summary.getByRole("status")).toContainText(
    "frustrates you most"
  );
  await task.getByRole("button", { name: "Most frustrating" }).click();
  await expect(summary.getByRole("status")).toContainText("least relevant");
  await summary.getByRole("button", { name: "Least relevant" }).first().click();
  await expect(summary.getByRole("status")).toContainText("All set");
  await summary
    .getByRole("button", { name: "Least relevant", pressed: true })
    .click();
  await expect(summary.getByRole("status")).toContainText("least relevant");
  await expect(summary.getByRole("status")).toBeInViewport({ ratio: 1 });
  // Skip leaves the second pick, and agrees.
  await summary.getByRole("button", { name: "Skip" }).click();
  await expect(
    page.getByRole("heading", { name: "Thank you, Noor." })
  ).toBeVisible();

  expect(tooltipWarnings).toStrictEqual([]);

  // Core keeps it agreed to, with both facts and the wish. Grasp's admin sees its
  // numbers, never its words (GRA-329).
  await expect
    .poll(async () => {
      const { interviews } = await adminSnapshot();
      const kept = interviews.find((interview) => interview.person === person);
      return { agreed: kept?.agreed, facts: kept?.facts };
    })
    .toStrictEqual({ agreed: true, facts: 3 });
  // Each conversation core opened is read back from ElevenLabs once the
  // page left it, for what it didn't use of its charge: its two, by their
  // IDs, so a read left over from an earlier try never counts.
  expect(played.conversations).toHaveLength(2);
  await expect
    .poll(async () => {
      const read = await conversationsRead();
      return played.conversations.filter((id) => read.has(id));
    })
    .toStrictEqual(played.conversations);
  expect({
    failed: played.failed,
    opened: played.opened,
    start: {
      // Names others set, quoted as data (apps/core/src/onboarding/voice.ts).
      who: told.start?.includes('Their name: "Noor"\nTheir team: "Finance"'),
      language: told.start?.includes("They chose to talk in English."),
    },
    answer: told.answer,
    noted: told.noted,
    back: {
      left: told.back?.includes("They are back to an interview they left."),
      written: told.back?.includes("- [f2] handoff: You send it to Sam."),
      said: told.back?.includes(
        "Them: I check it in Exact, then I send it to Sam."
      ),
    },
    changed: told.changed,
    yes: told.yes,
  }).toStrictEqual({
    failed: [],
    opened: 2,
    start: { who: true, language: true },
    answer: "I check it in Exact, then I send it to Sam.",
    noted:
      'Written down: [f1] system: You check the invoice in Exact. [f2] handoff: You send it to Sam. Left out: system "You approve it in SAP.": its quote is not in their last answers as they said them; a quote copies a stretch of their words exactly, never in other words. Do not send it again. Carry on talking with them now.',
    back: { left: true, written: true, said: true },
    changed: "Nothing new written down. Changed: 1.",
    yes: "Yes, that’s correct.",
  });
});

/** What `context` tells the agent of the conversation before, if anything. */
const conversationBefore = (context: string | undefined): string =>
  context?.split("The conversation before:")[1] ?? "";

test("someone removes a line of theirs, it is never told to the agent again, and they come back to add something", async ({
  page,
}) => {
  const staff = await signInStaff();
  const run = crypto.randomUUID().slice(0, 8);
  const person = `ria-${run}`;
  const link = await invited(staff, person, "Ria");
  await voiceless(page);
  // His summary takes the transcript's place: he holds it until the transcript was read.
  const seen = Promise.withResolvers<boolean>();
  const told: Record<string, string> = {};
  const played = await playAgent(page, async (agent, before) => {
    if (before === 0) {
      await agent.context();
      agent.says("Hi Ria, I'm Stephen. What do you do most?");
      await agent.heard();
      agent.says("Thanks. What do you do first with an invoice?");
      return;
    }
    if (before === 1) {
      told.back = await agent.context();
      await seen.promise;
      await sumsUp(
        agent,
        "Let me sum it up. You told me about the invoices you handle, and that only you know some of what goes into checking them. That is the part of your work we talked about today. Is that right?"
      );
      told.yes = await agent.heard();
      agent.says("Thank you, Ria. Goodbye.");
      await agent.hangsUp();
      return;
    }
    told.adding = await agent.context();
    agent.says("Of course. What would you like to add?");
    told.added = await agent.heard();
    told.noted = await notes(agent, [
      {
        tag: "step",
        text: "You book the invoice in Exact.",
        record: "Book the invoice in Exact.",
        quote: "book it in Exact",
      },
    ]);
    await sumsUp(
      agent,
      "Let me sum it up once more. You handle the invoices, and once they are checked you book each of them in Exact. That is what you added today, on top of what we talked about before. Is that right?"
    );
    await agent.heard();
    agent.says("Thanks again. Goodbye.");
    await agent.hangsUp();
  });

  const transcript = page.getByRole("complementary", { name: "Transcript" });
  await signedInFor(page, addressOf(person));
  await installReadingClock(page);
  await page.goto(link);
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Let’s begin" }).click();
  await page.getByRole("button", { name: "Type instead" }).click();
  await throughTheGuide(page, {
    ready: page.getByRole("button", { name: "I’m ready" }),
    first: transcript.getByText("Hi Ria, I'm Stephen. What do you do most?"),
  });
  const answer = page.getByLabel("Your answer");
  await answer.fill(`Only Ria knows ${run}, in Exact.`);
  await answer.press("Enter");
  await expect(
    transcript.getByText("What do you do first with an invoice?")
  ).toBeVisible();

  // Their own line, in the transcript only they read, removed once confirmed.
  await transcript
    .getByRole("button", {
      name: `Remove your message: Only Ria knows ${run},`,
    })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(transcript.getByText("Removed.")).toBeVisible();
  await expect(transcript.getByText(run)).toHaveCount(0);
  // Core keeps it removed: after a reload, the transcript shows it so.
  await expect
    .poll(async () => await keptFor(page))
    .toContain('"removed":true');
  await page.reload();
  await expect(transcript.getByText("Removed.")).toBeVisible();
  seen.resolve(true);

  // The conversation goes on without it: he sums it up, and they agree.
  const summary = page.getByRole("region", {
    name: "Here’s what I wrote down",
  });
  await expect(summary).toContainText("only you know");
  // He goes through the cards by himself, to the last one.
  await summary.getByRole("button", { name: "See overview" }).click();
  await page.getByRole("button", { name: "Looks good" }).click();
  await summary.getByRole("button", { name: "Skip" }).click();
  await expect(
    page.getByRole("heading", { name: "Thank you, Ria." })
  ).toBeVisible();

  // Back from the same tab to add something: what they add is written
  // down and kept, and what they removed doesn't come back.
  await page.getByRole("button", { name: "Forgot something? Add it" }).click();
  await expect(
    transcript.getByText("What would you like to add?")
  ).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await answer.fill("Then I book it in Exact.");
  await answer.press("Enter");
  await expect(summary.getByRole("list")).toContainText(
    "you book each of them in Exact"
  );
  await page.getByRole("button", { name: "Looks good" }).click();
  await summary.getByRole("button", { name: "Skip" }).click();
  await expect(
    page.getByRole("heading", { name: "Thank you, Ria." })
  ).toBeVisible();
  await expect
    .poll(async () => {
      const { interviews } = await adminSnapshot();
      const kept = interviews.find((interview) => interview.person === person);
      return { agreed: kept?.agreed, facts: kept?.facts };
    })
    .toStrictEqual({ agreed: true, facts: 1 });
  await page.reload();
  // Opened again: what it shows is read before it is counted.
  await expect(
    page.getByRole("heading", { name: "Thank you, Ria." })
  ).toBeVisible();
  expect({
    failed: played.failed,
    opened: played.opened,
    shown: await page.getByText(run).count(),
    toldBefore: conversationBefore(told.back).includes(run),
    toldAdding: conversationBefore(told.adding).includes(run),
    back: told.back?.includes("They are back to an interview they left."),
    adding: told.adding?.includes(
      "They agreed to the summary before and came back to add or correct something."
    ),
    added: told.added,
    noted: told.noted,
  }).toStrictEqual({
    failed: [],
    opened: 3,
    shown: 0,
    toldBefore: false,
    toldAdding: false,
    back: true,
    adding: true,
    added: "Then I book it in Exact.",
    noted: "Written down: [f1] step: You book the invoice in Exact.",
  });
});

test("someone goes through the screens before the interview in Dutch, and talks with the agent in Dutch", async ({
  page,
}) => {
  const staff = await signInStaff();
  const run = crypto.randomUUID().slice(0, 8);
  const person = `lotte-${run}`;
  await page.setViewportSize({ width: 375, height: 667 });
  const link = await invited(staff, person, "Lotte");
  await voiceless(page);
  const told: Record<string, string> = {};
  const played = await playAgent(page, async (agent) => {
    told.context = await agent.context();
    agent.says("Hoi Lotte, ik ben Stephen. Wat doe je het meest?");
    told.answer = await agent.heard();
    agent.says("Dank je. Wat doe je als eerste met een factuur?");
  });

  // The language is picked first, and everything after it is in it.
  await signedInFor(page, addressOf(person));
  await installReadingClock(page);
  await page.goto(link);
  await expect(
    page.getByRole("heading", { name: "Pick your language" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Nederlands" }).click();
  await expect(
    page.getByRole("heading", { name: /^Hoi Lotte, heb je even tijd/u })
  ).toBeVisible();
  await page.getByRole("button", { name: "Laten we beginnen" }).click();
  await page.getByRole("button", { name: "Liever typen" }).click();
  // The agent is told the language they chose, and they talk in it.
  // On a phone the transcript stays tucked behind its button until opened.
  const transcript = page.getByRole("complementary", { name: "Transcript" });
  await page.getByRole("button", { name: "Transcript" }).click();
  await throughTheGuide(page, {
    ready: page.getByRole("button", { name: "Ik ben er klaar voor" }),
    first: transcript.getByText(
      "Hoi Lotte, ik ben Stephen. Wat doe je het meest?"
    ),
  });
  const answer = page.getByLabel("Je antwoord");
  await answer.fill("Ik controleer facturen in Exact.");
  // A phone in landscape with the keyboard open. Clicking would scroll a
  // hidden submit button into view, so check both controls before sending.
  await page.setViewportSize({ width: 667, height: 320 });
  const send = page.getByRole("button", { name: /^Verzenden/u });
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.click();
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(
    transcript.getByText("Dank je. Wat doe je als eerste met een factuur?")
  ).toBeVisible();
  expect({
    failed: played.failed,
    language: told.context?.includes("They chose to talk in Dutch."),
    answer: told.answer,
  }).toStrictEqual({
    failed: [],
    language: true,
    answer: "Ik controleer facturen in Exact.",
  });
});
