// @vitest-environment happy-dom
import type {
  InterviewerVersion,
  LabCommand,
  LabResult,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle, until } from "../../test/app.tsx";
import type { ResearchSetup } from "./load.ts";

const saved: ResearchSettings = {
  paused: false,
  publicRegistration: false,
  versions: [],
  retentionDays: 1825,
  dailyLimit: 100,
};

const interviewer = (
  label: string,
  providerRetentionDays = 30
): InterviewerVersion => ({
  label,
  agentId: "agent_test",
  promptVersion: "prompt-1",
  model: "model-1",
  voice: "voice-1",
  conversationSettings: "settings-1",
  providerRecordingOff: true,
  providerRetentionDays,
  createdAt: 1,
  createdBy: "researcher@grasp.test",
  archivedAt: null,
  archivedBy: null,
});

const openSettings = async ({
  settings = saved,
  enrollmentConfigured = true,
  versions = ["Stephen v1"],
  setup = {
    voice: true,
    audio: true,
    email: true,
    verification: enrollmentConfigured,
  },
  extra,
}: {
  settings?: ResearchSettings;
  enrollmentConfigured?: boolean;
  versions?: (string | InterviewerVersion)[];
  /** What this environment has for invitations and public sign-ups. */
  setup?: ResearchSetup["invitationSetup"];
  extra?: (command: LabCommand) => LabResult | null;
} = {}) => {
  const saves: LabCommand[] = [];
  const server = { settings };
  const answer = (command: LabCommand): LabResult => {
    const handled = extra?.(command);
    if (handled !== null && handled !== undefined) {
      return handled;
    }
    if (command.action === "settings") {
      saves.push(command);
      if (
        JSON.stringify(command.expected) !== JSON.stringify(server.settings)
      ) {
        return {
          type: "error",
          message: "This item has changed. Refresh and try again.",
        };
      }
      server.settings = command.settings;
      return { type: "done" };
    }
    return {
      type: "research",
      personas: [],
      settings: server.settings,
      benchmarks: [],
      versions: versions.map((version) =>
        typeof version === "string" ? interviewer(version) : version
      ),
      enrollmentConfigured,
      invitationSetup: setup,
    };
  };
  const page = await openAdmin("/research/settings", {
    manageInterview: answer,
    readInterviews: () => answer({ action: "list" }),
  });
  return { page, saves, server };
};

// The Status card for a goal, as text.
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

// Save settings, while its words may still say "Not saved" for a moment.
const saveButton = () => {
  const button = [...document.querySelectorAll("button")].find((each) =>
    each.textContent.includes("Save settings")
  );
  if (button === undefined) {
    throw new Error("Missing button: Save settings");
  }
  return button;
};

// The public sign-ups row's state, beside its switch.
const signUpRow = () =>
  signUps().closest('[data-slot="field"]')?.textContent ?? "";

// The retention period's dropdown, named with the period chosen.
const retention = () =>
  control('button[aria-label^="Keep interviews and audio for"]');

const retentionSection = () => {
  const section = document.querySelector('[aria-labelledby="retention"]');
  if (!(section instanceof HTMLElement)) {
    return "";
  }
  const copy = section.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[hidden]")) {
    hidden.remove();
  }
  return copy.textContent;
};

// A control by the words of the label that names it.
const labelled = (name: string) => {
  const label = [...document.querySelectorAll("label")].find(
    (each) => each.textContent.trim() === name
  );
  return label === undefined
    ? null
    : document.querySelector(`[id="${label.htmlFor}"]`);
};

const choose = async (trigger: HTMLElement, label: string) => {
  await click(trigger);
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ].find((item) => item.textContent.trim() === label);
  if (option === undefined) {
    throw new Error(`Missing option: ${label}`);
  }
  await click(option);
};

describe("Research settings", () => {
  it("lists only what personal links still need in this environment", async () => {
    await openSettings({
      enrollmentConfigured: false,
      setup: { voice: false, audio: true, email: false, verification: false },
    });
    expect({
      state: goal("Personal links and email invitations").includes("Not ready"),
      voice: goal("Personal links and email invitations").includes(
        "ElevenLabs key missing"
      ),
      audio: goal("Personal links and email invitations").includes(
        "Audio storage"
      ),
      email: goal("Personal links and email invitations").includes(
        "Email sending missing"
      ),
    }).toStrictEqual({ state: true, voice: true, audio: false, email: true });
  });

  it("calls personal links ready without email sending, and says email invitations need it", async () => {
    await openSettings({
      enrollmentConfigured: false,
      setup: { voice: true, audio: true, email: false, verification: true },
    });
    expect({
      ready: goal("Personal links and email invitations").includes("Ready"),
      line: goal("Personal links and email invitations").includes(
        "Create links in All interviews."
      ),
      email: goal("Personal links and email invitations").includes(
        "For email invitations"
      ),
    }).toStrictEqual({ ready: true, line: true, email: true });
  });

  it("lists only the missing environment prerequisites for public sign-ups", async () => {
    // Only Turnstile missing: voice, audio, and email are all configured.
    await openSettings({
      enrollmentConfigured: false,
      setup: { voice: true, audio: true, email: true, verification: false },
    });
    const turnstileOnly = {
      linksReady: goal("Personal links and email invitations").includes(
        "Ready"
      ),
      card: goal("Public sign-ups"),
      row: signUpRow(),
    };

    // Only email missing: verification is configured, so never claim Turnstile is missing.
    await openSettings({
      enrollmentConfigured: false,
      setup: { voice: true, audio: true, email: false, verification: true },
    });
    const emailOnly = {
      card: goal("Public sign-ups"),
      row: signUpRow(),
    };

    // Both email and Turnstile missing: lists both without blaming ElevenLabs or audio storage.
    await openSettings({
      enrollmentConfigured: false,
      setup: { voice: true, audio: true, email: false, verification: false },
    });
    const emailAndTurnstile = {
      card: goal("Public sign-ups"),
      row: signUpRow(),
    };

    expect({
      turnstileOnly: {
        linksReady: turnstileOnly.linksReady,
        verification: turnstileOnly.card.includes(
          "Public verification (Turnstile) missing"
        ),
        email: turnstileOnly.card.includes("Email sending"),
        voice: turnstileOnly.card.includes("ElevenLabs"),
        audio: turnstileOnly.card.includes("Audio storage"),
        row: turnstileOnly.row.includes(
          "Configure public verification (Turnstile) in this environment."
        ),
      },
      emailOnly: {
        email: emailOnly.card.includes("Email sending missing"),
        verification: emailOnly.card.includes("Turnstile"),
        row: emailOnly.row.includes(
          "Configure email sending in this environment."
        ),
      },
      emailAndTurnstile: {
        email: emailAndTurnstile.card.includes("Email sending missing"),
        verification: emailAndTurnstile.card.includes(
          "Public verification (Turnstile) missing"
        ),
        voice: emailAndTurnstile.card.includes("ElevenLabs"),
        audio: emailAndTurnstile.card.includes("Audio storage"),
        row: emailAndTurnstile.row.includes(
          "Configure email sending and public verification (Turnstile) in this environment."
        ),
      },
    }).toStrictEqual({
      turnstileOnly: {
        linksReady: true,
        verification: true,
        email: false,
        voice: false,
        audio: false,
        row: true,
      },
      emailOnly: {
        email: true,
        verification: false,
        row: true,
      },
      emailAndTurnstile: {
        email: true,
        verification: true,
        voice: false,
        audio: false,
        row: true,
      },
    });
  });

  it("explains the shared daily email limit and midnight UTC reset", async () => {
    const { page } = await openSettings({
      settings: {
        ...saved,
        publicRegistration: true,
        versions: ["Stephen v1"],
        dailyLimit: 75,
      },
    });
    expect({
      label: page.main().includes("Daily email limit"),
      scope: page
        .main()
        .includes(
          "Shared across public sign-ups, staff email invitations, and resends. Public sign-ups use at most half, rounded up. Resets at midnight UTC."
        ),
      status: goal("Public sign-ups").includes(
        "Shared limit of 75 emails a day (resets at midnight UTC)."
      ),
    }).toStrictEqual({ label: true, scope: true, status: true });
  });

  it("distinguishes ElevenLabs retention from Grasp’s interview retention default", async () => {
    const { page } = await openSettings({
      versions: [interviewer("Stephen v1", 7), interviewer("Stephen v2", 0)],
    });
    expect({
      sevenDay: page
        .main()
        .includes("ElevenLabs keeps transcripts up to 7 days, without audio"),
      zeroDay: page.main().includes("ElevenLabs keeps no transcripts or audio"),
      retentionNote: page
        .main()
        .includes(
          "Grasp records and keeps both voices and transcripts, separate from ElevenLabs."
        ),
    }).toStrictEqual({ sevenDay: true, zeroDay: true, retentionNote: true });
  });

  it("turns public sign-ups on only once a version is chosen, then saves against what was read", async () => {
    const { page, saves } = await openSettings();
    await click(signUps());
    expect(signUps().getAttribute("aria-checked")).toBe("false");
    expect(signUpRow()).toContain("Choose a version below to turn this on.");
    await click(control('[role="checkbox"]'));
    await click(signUps());
    expect(page.main()).toContain(
      "must agree to recording and to Grasp using their audio to train Stephen"
    );
    // The status stays as saved until the change is.
    expect({
      status: goal("Public sign-ups").includes(
        "Public sign-ups are turned off."
      ),
      row: signUpRow().includes("Sign-ups open when you save"),
    }).toStrictEqual({ status: true, row: true });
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

  it("marks public sign-ups as changing only when pausing closes them", async () => {
    await openSettings();
    await click(control('[role="switch"]'));
    const closedAlready = signUpRow();
    await openSettings({
      settings: {
        ...saved,
        publicRegistration: true,
        versions: ["Stephen v1"],
      },
    });
    await click(control('[role="switch"]'));
    expect({
      closedAlready: closedAlready.includes("when you save"),
      open: signUpRow().includes("Sign-ups close when you save"),
    }).toStrictEqual({ closedAlready: false, open: true });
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
      pending: page.main().includes("Pauses when you save"),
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
    const button = buttonNamed("Save settings");
    const initialDisabled = button.disabled;
    // Even if invoked programmatically while unchanged, no write is sent.
    button.disabled = false;
    await click(button);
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

  it("keeps the edits when settings were saved meanwhile, and saves them on top once staff keep them", async () => {
    const { page, saves, server } = await openSettings();
    await click(control('[role="switch"]'));
    // Another staff member lowers the daily limit meanwhile.
    const theirs = { ...saved, dailyLimit: 40 };
    server.settings = theirs;
    await press("Save settings");
    const conflict = {
      named: page.main().includes("Changed: Daily email limit."),
      paused: control('[role="switch"]').getAttribute("aria-checked"),
      blocked: saveButton().disabled,
      // The limit's field says what is saved now.
      limit: page.main().includes("Now: 40 a day."),
    };
    await press("Keep my edits");
    // The button shows "Not saved" for a moment, and takes a press once it rests.
    await until(() => saveButton().dataset.status === undefined);
    await click(saveButton());
    expect({ conflict, saves: saves.slice(1) }).toStrictEqual({
      conflict: { named: true, paused: "true", blocked: true, limit: true },
      saves: [
        {
          action: "settings",
          settings: { ...theirs, paused: true },
          expected: theirs,
        },
      ],
    });
  });

  it("says which edit replaces a setting saved meanwhile, and takes the saved settings when staff choose them", async () => {
    const { page, saves, server } = await openSettings();
    await choose(retention(), "1 year (365 days)");
    server.settings = { ...saved, retentionDays: 90 };
    await press("Save settings");
    const named = page
      .main()
      .includes("Changed: Retention. Keeping your edits replaces Retention.");
    await press("Use saved settings");
    expect({
      named,
      chosen: retention().getAttribute("aria-label"),
      saved: page.main().includes("All changes saved"),
      saves: saves.length,
    }).toStrictEqual({
      named: true,
      chosen: "Keep interviews and audio for: 90 days",
      saved: true,
      saves: 1,
    });
  });

  it("offers usual retention periods and a custom number of days without repeating 1,825 days", async () => {
    const { page, saves } = await openSettings();
    const initial = retention().getAttribute("aria-label");
    const defaultCard = retentionSection();
    const defaultCount = defaultCard.match(/1,825 days/gu)?.length ?? 0;

    await choose(retention(), "Custom number of days");
    const days = labelled("Days to keep");
    const customCard = retentionSection();

    await choose(retention(), "1 year (365 days)");
    const unsavedNote = retentionSection().includes("Saved: 1,825 days.");

    await press("What expires when and anonymous statistics");
    const detailsCard = retentionSection();

    await press("Save settings");
    const savedNoteCleared = !retentionSection().includes("Saved: 1,825 days.");

    expect({
      initial,
      defaultCount,
      afterInvitation: defaultCard.includes(
        "Default for new invitations and public sign-ups, counted after invitation. Personal invitations can set their own limit."
      ),
      customPreview: customCard.includes("About 5 years. 1 to 1,825 days."),
      days: days instanceof HTMLInputElement ? days.value : null,
      unsavedNote,
      savedNoteCleared,
      personalLimit: detailsCard.includes(
        "Personal invitations can set any limit from 1 to 1,825 days. Changing the default does not change existing interviews."
      ),
      unacceptedExpiry: detailsCard.includes(
        "Unaccepted invitations expire within 30 days of invitation, or sooner if retention is shorter."
      ),
      saves,
    }).toStrictEqual({
      initial: "Keep interviews and audio for: 5 years (1,825 days, default)",
      defaultCount: 1,
      afterInvitation: true,
      customPreview: true,
      days: "1,825",
      unsavedNote: true,
      savedNoteCleared: true,
      personalLimit: true,
      unacceptedExpiry: true,
      saves: [
        {
          action: "settings",
          settings: { ...saved, retentionDays: 365 },
          expected: saved,
        },
      ],
    });
    expect(page.main()).toContain("All changes saved");
  });

  it("shows custom duration previews only when they add helpful units", async () => {
    await openSettings({ settings: { ...saved, retentionDays: 45 } });
    const shortInput = labelled("Days to keep");
    const shortCard = retentionSection();

    await openSettings({ settings: { ...saved, retentionDays: 400 } });
    const longInput = labelled("Days to keep");
    const longCard = retentionSection();

    expect({
      shortDays:
        shortInput instanceof HTMLInputElement ? shortInput.value : null,
      shortHasAbout: shortCard.includes("About "),
      shortHasRange: shortCard.includes("1 to 1,825 days."),
      longDays: longInput instanceof HTMLInputElement ? longInput.value : null,
      longPreview: longCard.includes("About 1.1 years. 1 to 1,825 days."),
    }).toStrictEqual({
      shortDays: "45",
      shortHasAbout: false,
      shortHasRange: true,
      longDays: "400",
      longPreview: true,
    });
  });

  it("verifies ElevenLabs privacy truthfully for 0-day retention and zero retention mode", async () => {
    const { page } = await openSettings({
      extra: (command) => {
        if (command.action === "listAgents") {
          return {
            type: "agents",
            agents: [
              { agentId: "agent_zero_days", name: "Zero days" },
              { agentId: "agent_zrm", name: "Zero retention mode" },
            ],
          };
        }
        if (command.action === "inspectAgent") {
          const zrm = command.agentId === "agent_zrm";
          return {
            type: "agent",
            agent: {
              agentId: command.agentId,
              promptVersion: "prompt-2",
              model: "model-2",
              voice: "voice-2",
              conversationSettings: "settings-2",
              providerRecordingOff: true,
              providerRetentionDays: zrm ? null : 0,
              deleteTranscriptAndPii: !zrm,
              zeroRetentionMode: zrm,
            },
          };
        }
        return null;
      },
    });
    await press("Add version");
    await click(control('button[aria-label="Show ElevenLabs agents"]'));
    const zeroDaysOption = [
      ...document.querySelectorAll('[role="option"]'),
    ].find((option) => option.textContent.trim() === "Zero days");
    if (!(zeroDaysOption instanceof HTMLElement)) {
      throw new TypeError("Missing Zero days option");
    }
    await click(zeroDaysOption);
    const zeroDayText = page.text();

    await click(control('button[aria-label="Show ElevenLabs agents"]'));
    const zrmOption = [...document.querySelectorAll('[role="option"]')].find(
      (option) => option.textContent.trim() === "Zero retention mode"
    );
    if (!(zrmOption instanceof HTMLElement)) {
      throw new TypeError("Missing Zero retention mode option");
    }
    await click(zrmOption);
    const zrmText = page.text();

    expect({
      zeroDayTitle: zeroDayText.includes("ElevenLabs privacy verified"),
      zeroDayBody: zeroDayText.includes(
        "ElevenLabs keeps no transcripts or audio (0-day retention). Grasp still records and keeps both voices."
      ),
      zeroDayNoZrmClaim: !zeroDayText.includes("zero retention mode"),
      zrmBody: zrmText.includes(
        "ElevenLabs zero retention mode is on, so it keeps no transcripts or audio. Grasp still records and keeps both voices."
      ),
    }).toStrictEqual({
      zeroDayTitle: true,
      zeroDayBody: true,
      zeroDayNoZrmClaim: true,
      zrmBody: true,
    });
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
      verified: page.text().includes("ElevenLabs privacy verified"),
      summary: page
        .text()
        .includes(
          "ElevenLabs keeps transcripts up to 7 days, without audio. Grasp still records and keeps both voices."
        ),
    }).toStrictEqual({
      hasNativeSelect: false,
      hasStepper: false,
      labels: ["Internal (agent_first)", "Internal (agent_second)"],
      inspected: ["agent_second"],
      verified: true,
      summary: true,
    });
  });
});
