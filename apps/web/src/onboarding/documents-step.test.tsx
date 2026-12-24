// @vitest-environment happy-dom
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { stopSpeaking } from "../voice/voice.ts";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";

// The documents step's way on while files are sent: it waits for them, so
// an admin never leaves before the step can say one was refused; a file
// that failed holds nobody. Core's answers are faked.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const view: OnboardingView = {
  roster: null,
  plan: null,
  progress: null,
  agreed: true,
  paused: false,
  kickoff: null,
  teamsInBrain: null,
  sponsor: null,
  context: noContext,
  waiting: 0,
  mailSends: true,
  mailDomain: "mail.example.test",
  mailHeld: null,
};

const data: SetupData = {
  admin: "Ada",
  company: "Acme",
  view,
  links: [],
  documents: [],
  sendingDomain: "mail.example.test",
  onGo: false,
  review: { differences: [], mapped: 0 },
  directory: null,
  suites: [],
  places: null,
  choices: noChoices,
  signIn: ["microsoft"],
  ai: null,
  identity: {
    userId: "ada",
    email: "ada@acme.test",
    name: "Ada",
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: "2026-11-24T00:00:00Z",
  },
};

let root: Root | undefined;

/** The documents step, over a core that answers each file sent as `answers` has it, in turn. */
const shown = async (answers: Promise<unknown>[]) => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  let onwards = 0;
  const core = {
    withSession: async (
      action: (session: {
        onboarding: { shareDocument: () => Promise<unknown> };
      }) => Promise<unknown>
    ): Promise<unknown> =>
      await action({
        onboarding: { shareDocument: async () => await answers.shift() },
      }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SetupStepBody
          askedFor={0}
          data={data}
          go={() => {}}
          message={null}
          onMessage={() => {}}
          onSettle={() => {}}
          onward={async () => {
            onwards += 1;
            await Promise.resolve();
          }}
          path={steps}
          settled={[]}
          step="documents"
          today="2026-11-23"
        />
      ),
    }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return { onwards: () => onwards };
};

/** Lets what was set off settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Chooses files by `names`, as a person does. */
const choose = async (names: string[]): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) {
    throw new Error("No file input");
  }
  Object.defineProperty(input, "files", {
    configurable: true,
    value: names.map(
      (name) => new File(["%PDF"], name, { type: "application/pdf" })
    ),
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};

/** Presses the step's way on. */
const goOn = async (): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent?.trim() === "Continue")
      ?.click();
    await Promise.resolve();
  });
  await settle();
};

describe("the documents step's way on", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("waits while a file is being sent, and goes on once it failed and the step said so", async () => {
    const sent = Promise.withResolvers<never>();
    const page = await shown([sent.promise]);
    await choose(["handbook.pdf"]);
    await goOn();
    const sending = page.onwards();
    sent.reject(new Error("Gone"));
    await settle();
    const said = document.body.textContent?.includes("Try again");
    await goOn();

    expect({ sending, said, failed: page.onwards() }).toStrictEqual({
      sending: 0,
      said: true,
      failed: 1,
    });
  });
});
