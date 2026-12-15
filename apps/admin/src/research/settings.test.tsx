// @vitest-environment happy-dom
import type {
  InterviewerVersion,
  LabCommand,
  LabResult,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle } from "../../test/app.tsx";

const saved: ResearchSettings = {
  paused: false,
  publicRegistration: false,
  versions: [],
  retentionDays: 1825,
  dailyLimit: 100,
};

const interviewer = (label: string): InterviewerVersion => ({
  label,
  agentId: "agent_test",
  promptVersion: "prompt-1",
  model: "model-1",
  voice: "voice-1",
  conversationSettings: "settings-1",
  providerRecordingOff: true,
  providerRetentionDays: 30,
  createdAt: 1,
  createdBy: "researcher@grasp.test",
  archivedAt: null,
  archivedBy: null,
});

// Settings with what Research answers; every save is kept and answered done.
const openSettings = async ({
  settings = saved,
  enrollmentConfigured = true,
  setup,
}: {
  settings?: ResearchSettings;
  enrollmentConfigured?: boolean;
  /** What this environment has for personal links, when Research says. */
  setup?: { voice: boolean; audio: boolean; email: boolean };
} = {}) => {
  const saves: LabCommand[] = [];
  const answer = (command: LabCommand): LabResult => {
    if (command.action === "settings") {
      saves.push(command);
      return { type: "done" };
    }
    return {
      type: "research",
      personas: [],
      settings,
      benchmarks: [],
      versions: [interviewer("Stephen v1")],
      enrollmentConfigured,
      ...(setup === undefined ? {} : { invitationSetup: setup }),
    };
  };
  const page = await openAdmin("/research/settings", {
    manageInterview: answer,
    readInterviews: () => answer({ action: "list" }),
  });
  return { page, saves };
};

// The Live now card for a goal, as text.
const goal = (title: string) =>
  [...document.querySelectorAll('[data-slot="card"]')].find((card) =>
    card.textContent.startsWith(title)
  )?.textContent ?? "";

const control = (selector: string, index = 0): HTMLElement => {
  const element = document.querySelectorAll(selector)[index];
  if (!(element instanceof HTMLElement)) {
    throw new TypeError(`Missing ${selector}`);
  }
  return element;
};

// The pause switch comes first, public sign-ups' second.
const signUps = () => control('[role="switch"]', 1);

const click = async (element: HTMLElement) => {
  await act(() => {
    element.click();
  });
  await settle();
};

// A button by its words, without the status words it keeps hidden.
const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find((each) => {
    const copy = each.cloneNode(true);
    if (!(copy instanceof HTMLElement)) {
      return false;
    }
    for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
      hidden.remove();
    }
    return copy.textContent.trim() === name;
  });
  if (!button) {
    throw new Error(`Missing button: ${name}`);
  }
  await click(button);
};

describe("Research settings", () => {
  it("never calls personal links ready while this environment's setup is unread", async () => {
    await openSettings();
    expect(goal("Personal links")).toContain("Can’t confirm");
    expect(goal("Personal links")).not.toContain("Ready");
  });

  it("names what personal links and email invites miss in this environment", async () => {
    await openSettings({ setup: { voice: false, audio: true, email: false } });
    expect(goal("Personal links")).toContain(
      "Set the ElevenLabs key before sharing links so participants can start their interviews."
    );
    expect(goal("Personal links")).toContain("Not ready");
  });

  it("calls personal links ready without email sending, and says email invites need it", async () => {
    await openSettings({ setup: { voice: true, audio: true, email: false } });
    expect(goal("Personal links")).toContain("Ready");
    expect(goal("Personal links")).toContain(
      "Email invites need email sending set up."
    );
  });

  it("turns public sign-ups on only once a version is checked, then saves against what was read", async () => {
    const { page, saves } = await openSettings();
    await click(signUps());
    expect(signUps().getAttribute("aria-checked")).toBe("false");
    expect(page.main()).toContain("Needed to turn on");
    await click(control('[role="checkbox"]'));
    await click(signUps());
    // What's live stays as saved until the change is.
    expect(goal("Public sign-ups")).toContain(
      "Public sign-ups are turned off."
    );
    expect(page.main()).toContain("Sign-ups open after saving");
    await press("Save settings");
    expect(saves).toStrictEqual([
      {
        action: "settings",
        settings: {
          ...saved,
          publicRegistration: true,
          versions: ["Stephen v1"],
        },
        expected: saved,
      },
    ]);
  });

  it("lets staff turn public sign-ups off when what they need is gone", async () => {
    const settings = {
      ...saved,
      publicRegistration: true,
      versions: ["Stephen v1"],
    };
    const { saves } = await openSettings({
      settings,
      enrollmentConfigured: false,
    });
    await click(signUps());
    expect(signUps().getAttribute("aria-checked")).toBe("false");
    await press("Save settings");
    expect(saves).toStrictEqual([
      {
        action: "settings",
        settings: { ...settings, publicRegistration: false },
        expected: settings,
      },
    ]);
  });

  it("says when the form holds unsaved changes and discards them", async () => {
    const { page } = await openSettings();
    expect(page.main()).toContain("All changes saved");
    await click(control('[role="switch"]'));
    expect(page.main()).toContain("Unsaved changes");
    await press("Discard changes");
    expect(page.main()).toContain("All changes saved");
    expect(control('[role="switch"]').getAttribute("aria-checked")).toBe(
      "false"
    );
  });
});
