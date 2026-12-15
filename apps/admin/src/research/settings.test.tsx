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
  versions = ["Stephen v1"],
  setup,
  extra,
}: {
  settings?: ResearchSettings;
  enrollmentConfigured?: boolean;
  versions?: string[];
  /** What this environment has for personal links, when Research says. */
  setup?: { voice: boolean; audio: boolean; email: boolean };
  extra?: (command: LabCommand) => LabResult | null;
} = {}) => {
  const saves: LabCommand[] = [];
  const answer = (command: LabCommand): LabResult => {
    const handled = extra?.(command);
    if (handled !== null && handled !== undefined) {
      return handled;
    }
    if (command.action === "settings") {
      saves.push(command);
      return { type: "done" };
    }
    return {
      type: "research",
      personas: [],
      settings,
      benchmarks: [],
      versions: versions.map(interviewer),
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
const buttonNamed = (name: string): HTMLButtonElement => {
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
  return button;
};

const press = async (name: string) => {
  await click(buttonNamed(name));
};

describe("Research settings", () => {
  it("never calls personal links ready while this environment's setup is unread", async () => {
    const { page } = await openSettings();
    expect(goal("Personal links")).toContain("Can’t confirm");
    expect(goal("Personal links")).not.toContain("Ready");
    expect(page.main()).toContain("not live provider health");
  });

  it("names what personal links and email invites miss in this environment", async () => {
    await openSettings({ setup: { voice: false, audio: true, email: false } });
    expect(goal("Personal links")).toContain(
      "Configure the ElevenLabs key in this environment to start interviews."
    );
    expect(goal("Personal links")).toContain("Not ready");
  });

  it("calls personal links ready without email sending, and says email invites need it", async () => {
    await openSettings({ setup: { voice: true, audio: true, email: false } });
    expect(goal("Personal links")).toContain("Ready");
    expect(goal("Personal links")).toContain(
      "Configure email sending for email invites."
    );
  });

  it("turns public sign-ups on only once a version is checked, then saves against what was read", async () => {
    const { page, saves } = await openSettings();
    await click(signUps());
    expect(signUps().getAttribute("aria-checked")).toBe("false");
    expect(page.main()).toContain(
      "Check at least one active version below to turn on."
    );
    await click(control('[role="checkbox"]'));
    await click(signUps());
    // What's live stays as saved until the change is.
    expect({
      live: goal("Public sign-ups").includes("Public sign-ups are turned off."),
      pending: page.main().includes("Sign-ups open after saving"),
      liveNote: page.main().includes("Closed live until saved."),
    }).toStrictEqual({ live: true, pending: true, liveNote: true });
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
    const before = {
      saved: page.main().includes("All changes saved"),
      disabled: buttonNamed("Save settings").disabled,
    };
    await click(control('[role="switch"]'));
    const edited = {
      unsaved: page.main().includes("Unsaved changes"),
      pending: page.main().includes("Will pause after saving"),
      disabled: buttonNamed("Save settings").disabled,
    };
    await press("Discard changes");
    const after = {
      saved: page.main().includes("All changes saved"),
      disabled: buttonNamed("Save settings").disabled,
      paused: control('[role="switch"]').getAttribute("aria-checked"),
    };
    expect({ before, edited, after }).toStrictEqual({
      before: { saved: true, disabled: true },
      edited: { unsaved: true, pending: true, disabled: false },
      after: { saved: true, disabled: true, paused: "false" },
    });
  });

  it("disables Save settings when unchanged and guards against no-op saves", async () => {
    const initial: ResearchSettings = {
      ...saved,
      versions: ["Stephen v1", "Stephen v2"],
    };
    const { saves } = await openSettings({
      settings: initial,
      versions: ["Stephen v1", "Stephen v2"],
    });
    const saveButton = buttonNamed("Save settings");
    const initialDisabled = saveButton.disabled;
    // Even if invoked programmatically while unchanged, no write is sent.
    saveButton.disabled = false;
    await click(saveButton);
    const afterInitial = saves.length;

    // Unchecking and re-checking a version leaves the selected set unchanged.
    await click(control('[role="checkbox"]', 0));
    const dirtyDisabled = buttonNamed("Save settings").disabled;
    await click(control('[role="checkbox"]', 0));
    const revertedDisabled = buttonNamed("Save settings").disabled;
    buttonNamed("Save settings").disabled = false;
    await click(buttonNamed("Save settings"));
    expect({
      initialDisabled,
      afterInitial,
      dirtyDisabled,
      revertedDisabled,
      saves,
    }).toStrictEqual({
      initialDisabled: true,
      afterInitial: 0,
      dirtyDisabled: false,
      revertedDisabled: true,
      saves: [],
    });
  });

  it("states the 1,825-day default from invite without confusing shorter-period wording", async () => {
    const { page } = await openSettings();
    expect(page.main()).toContain(
      "Deleted 1,825 days from invite, about 5 years."
    );
    expect(page.main()).toContain(
      "personal invites can set any limit from 1 to 1,825 days."
    );
    expect(page.main()).not.toContain("shorter period");
  });

  it("picks an ElevenLabs agent with Combobox across paginated duplicates without a stepper", async () => {
    const inspected: string[] = [];
    const { page } = await openSettings({
      extra: (command) => {
        if (command.action === "listAgents") {
          return command.cursor === "more"
            ? {
                type: "agents",
                agents: [{ agentId: "agent_second", name: "Internal" }],
              }
            : {
                type: "agents",
                agents: [{ agentId: "agent_first", name: "Internal" }],
                nextCursor: "more",
              };
        }
        if (command.action === "inspectAgent") {
          inspected.push(command.agentId);
          return {
            type: "agent",
            agent: {
              agentId: command.agentId,
              promptVersion: "prompt-2",
              model: "model-2",
              voice: "voice-2",
              conversationSettings: "settings-2",
              providerRecordingOff: true,
              providerRetentionDays: 7,
              deleteTranscriptAndPii: true,
              zeroRetentionMode: false,
            },
          };
        }
        return null;
      },
    });
    await press("Add version");
    await press("Load more agents");
    await click(control('button[aria-label="Show ElevenLabs agents"]'));
    const options = [...document.querySelectorAll('[role="option"]')];
    const labels = options.map((option) => option.textContent.trim());
    const target = options.find((option) =>
      option.textContent.includes("Internal (agent_second)")
    );
    if (!(target instanceof HTMLElement)) {
      throw new TypeError("Missing duplicate agent option");
    }
    await click(target);
    expect({
      hasNativeSelect:
        document.querySelector('[role="dialog"] select') !== null,
      hasStepper: page.text().includes("Choose agent"),
      labels,
      inspected,
      verified: page.text().includes("Privacy settings verified"),
    }).toStrictEqual({
      hasNativeSelect: false,
      hasStepper: false,
      labels: ["Internal (agent_first)", "Internal (agent_second)"],
      inspected: ["agent_second"],
      verified: true,
    });
  });
});
