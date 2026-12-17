// @vitest-environment happy-dom
import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { UiWords } from "../frame/ui-words.tsx";
import { Frame } from "./frame.tsx";
import { holdInterview, releaseInterview } from "./kept.ts";
import { freshProgress } from "./progress.ts";
import { RoleAgain, RoleBriefing } from "./role.tsx";

// A research participant's role: a briefing to read before the sound check, how to answer with
// an example set apart from the role itself, and, while they talk, a reference they open
// themselves that puts first what fits the interviewer's last question.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const persona: PersonaBrief = {
  id: "0d2b8d7e-7f4f-4f43-9f43-5b8f5a7e2c11",
  version: 3,
  createdAt: 0,
  archived: false,
  name: "Mara Visser",
  title: "Planner",
  company: "Northwind",
  team: "Logistics",
  kind: "own",
  background: "You plan the routes for twelve drivers.",
  facts: [
    "I plan the weekly routes for twelve drivers.",
    "Routes are rebuilt every Monday in a spreadsheet.",
    "We plan in RouteBoard, but the drivers only read WhatsApp.",
    "When a driver calls in sick before six, I call the agency myself.",
  ],
  factGuides: [
    { topic: "responsibilities" },
    { topic: "workflow" },
    { topic: "tools" },
    { topic: "exceptions" },
  ],
  variant: "reserved",
};

const show = async (node: ReactNode): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <UiWords>{node}</UiWords>
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

/** The conversation so far, as the page holds it. */
const said = async (lines: InterviewLine[]): Promise<void> => {
  await act(async () => {
    holdInterview({
      kind: "own",
      version: 1,
      progress: { ...freshProgress, person: "progress", told: true, lines },
    });
    await Promise.resolve();
  });
};

const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent.trim() === label ||
      item.getAttribute("aria-label") === label
  );
  if (!button) {
    throw new Error(`Missing button ${label} on ${document.body.textContent}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

/** What a section of the page, by its heading, says. */
const section = (heading: string): string =>
  [...document.querySelectorAll("section")].find(
    (each) => each.querySelector("h2")?.textContent.includes(heading) === true
  )?.textContent ?? "";

const page = (): string => document.body.textContent;

describe("role", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    releaseInterview();
    document.body.replaceChildren();
  });

  it("says how to answer, with an everyday example kept apart from the role", async () => {
    await show(
      <RoleBriefing onContinue={vi.fn<() => void>()} persona={persona} />
    );
    const how = section("How to answer");
    expect(how).toContain(
      "Keep answers short and share details only when asked."
    );
    expect(how).toContain("How was your weekend?");
    expect(how).toContain("say you don’t know or aren’t sure");
    // Nothing of the role is in the example, and nothing says what a fact weighs.
    expect(how).not.toContain("drivers");
    expect(document.body.textContent).not.toMatch(
      /surface|operational|hidden/u
    );
  });

  it("briefs the role's background, then its facts by topic, each a press away", async () => {
    const onContinue = vi.fn<() => void>();
    await show(
      <Frame>
        <RoleBriefing onContinue={onContinue} persona={persona} />
      </Frame>
    );
    expect(page()).toContain("You plan the routes for twelve drivers.");
    await press("The tools you use");
    expect(section("What you know")).toContain(
      "We plan in RouteBoard, but the drivers only read WhatsApp."
    );
    await press("Continue");
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("lists an older role's facts as they are, without topics", async () => {
    const { factGuides: _, ...older } = persona;
    await show(
      <RoleBriefing onContinue={vi.fn<() => void>()} persona={older} />
    );
    expect(section("What you know")).toContain(
      "When a driver calls in sick before six, I call the agency myself."
    );
    expect(page()).not.toContain("The tools you use");
  });

  it("opens only when asked, and puts first what fits the interviewer's last question", async () => {
    await said([
      { from: "stephen", text: "Could you tell me how your week starts?" },
      { from: "person", text: "Busy." },
      { from: "stephen", text: "Which tools do you use for that?" },
    ]);
    await show(<RoleAgain persona={persona} />);
    expect(page()).not.toContain("RouteBoard");
    await press("Your role");
    expect(section("How to answer")).toContain(
      "Keep answers short and share details only when asked."
    );
    const fits = section("last question");
    expect(fits).toContain("Which tools do you use for that?");
    expect(fits).toContain("We plan in RouteBoard");
    expect(fits).not.toContain("Monday");
  });

  it("follows the interviewer's next question, and keeps the whole role a press away", async () => {
    await said([{ from: "stephen", text: "Which tools do you use?" }]);
    await show(<RoleAgain persona={persona} />);
    await press("Your role");
    await press("When things go differently");
    expect(section("Your whole role")).toContain(
      "When a driver calls in sick before six"
    );
    // His next question moves what fits, under their eyes, without closing or opening anything.
    await said([
      {
        from: "stephen",
        text: "What happens when someone is sick, an exception?",
      },
    ]);
    expect(section("last question")).toContain("I call the agency myself");
    await said([{ from: "stephen", text: "Lovely, thanks for that." }]);
    expect(section("last question")).toContain(
      "We couldn’t find a close match."
    );
  });
});
