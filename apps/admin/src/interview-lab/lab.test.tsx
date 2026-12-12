// @vitest-environment happy-dom
import type {
  LabCommand,
  LabDetail,
  LabRow,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle } from "../../test/app.tsx";

const row: LabRow = {
  id: "94787f3f-5e86-421d-8755-175f6df5fd89",
  name: "Maya",
  team: "Finance",
  title: "",
  company: "Acme",
  locale: "en",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 30,
  status: "completed",
  createdAt: 100,
  completedAt: 200,
  expiresAt: 300,
  durationMs: 60_000,
  rating: 4,
  facts: 1,
  corrections: 1,
  turns: 1,
  review: {
    coverage: "good",
    flow: "mixed",
    understanding: "good",
    problems: ["circled"],
  },
};
const interview: LabDetail = {
  ...row,
  agent: "test",
  build: "build",
  grader: "mistral-large-4-0",
  access: [],
  consentAt: 120,
  feedback: "It felt repetitive.",
  notes: [],
  corrected: ["f1"],
  lineTimes: [120, 130],
  findings: [{ line: 0, suggestion: "Ask about timing instead." }],
  reviewStatus: "ready",
  progress: {
    person: "completed",
    told: true,
    mode: "type",
    phase: "readback",
    wants: "end",
    startedAt: 120,
    confirmed: 1,
    adding: false,
    addedAt: 0,
    lines: [
      { from: "stephen", text: "Who signs off?" },
      { from: "person", text: "My manager." },
    ],
    facts: [
      {
        id: "f1",
        tag: "step",
        text: "Manager approval",
        record: "Manager approval",
        agreed: true,
      },
    ],
  },
};

const click = async (name: string) => {
  const scope =
    document.querySelector('[role="dialog"], [role="alertdialog"]') ?? document;
  const button = [...scope.querySelectorAll("button")].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent.trim()) ===
      name
  );
  if (!button) {
    throw new Error(`Missing button: ${name}`);
  }
  await act(() => {
    button.click();
  });
  await settle();
};

describe("Interview Lab", () => {
  it("compares all pages and filters the participant list by version", async () => {
    const page = await openAdmin("/interview-lab", {
      manageInterview: ({
        before,
      }: Extract<LabCommand, { action: "list" }>) => ({
        type: "list",
        versions: ["Stephen v1", "Stephen v2"],
        before: before === undefined ? 100 : null,
        rows:
          before === undefined
            ? [row]
            : [
                {
                  ...row,
                  name: "Nico",
                  id: "a59911dc-7f6d-473d-9cf5-896c28fce9eb",
                  version: "Stephen v2",
                  rating: null,
                  review: null,
                },
              ],
      }),
    });
    expect(page.main()).toContain("Compare versions");
    expect(page.main()).toContain("4.0 / 5");
    expect(page.main()).toContain("Nico");
    const select = document.querySelector(
      'select[aria-label="Filter by version"]'
    );
    if (!(select instanceof HTMLSelectElement)) {
      throw new TypeError("Missing version filter");
    }
    await act(() => {
      select.value = "Stephen v1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(page.main()).toContain("Maya");
    expect(page.main()).not.toContain("Nico");
  });

  it("shows feedback, connects suggestions to transcript lines and saves staff annotations on the intended turn", async () => {
    const notes: LabDetail["notes"] = [];
    const page = await openAdmin(`/interview-lab?interview=${row.id}`, {
      manageInterview: (command: LabCommand) => {
        if (command.action === "note") {
          notes.push({
            line: command.line,
            text: command.text,
            author: "Sam",
            at: 300,
          });
          return { type: "done" };
        }
        return { type: "detail", interview: { ...interview, notes } };
      },
    });
    expect(page.main()).toContain("It felt repetitive.");
    expect(page.main()).toContain("Ask about timing instead.");
    await click("Line 1");
    expect(document.activeElement?.textContent).toContain("Who signs off?");
    await click("Add note to line 2");
    const note = document.querySelector("textarea");
    if (!note) {
      throw new Error("Missing note editor");
    }
    await act(() => {
      Reflect.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(note, "Explore approval delays");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save note");
    expect(notes).toMatchObject([{ line: 1, text: "Explore approval delays" }]);
    expect(page.main()).toContain("Explore approval delays");
  });

  it("creates an invite from a name and configured defaults, then discards its personal link", async () => {
    const page = await openAdmin("/interview-lab", {
      manageInterview: (command: LabCommand) =>
        command.action === "create"
          ? {
              type: "created",
              url: "https://interviews.test/#example",
              id: row.id,
            }
          : { type: "list", versions: ["Stephen v1"], rows: [], before: null },
    });
    await click("New invite");
    const input = document.querySelector('input[name="name"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new TypeError("Missing participant field");
    }
    await act(() => {
      input.value = "Maya";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Create link");
    expect(page.calls.map((call) => call.data)).toContainEqual({
      action: "create",
      invite: {
        name: "Maya",
        team: "",
        title: "",
        company: "",
        kind: "own",
        version: "Stephen v1",
        locale: "en",
        retentionDays: 365,
      },
    });
    expect(page.text()).toContain("Personal link ready");
    await click("Copy link");
    await expect(navigator.clipboard.readText()).resolves.toBe(
      "https://interviews.test/#example"
    );
    await click("Done");
    expect(page.html()).not.toContain("https://interviews.test/#example");
  });

  it("waits for confirmation, keeps a revoked record and returns to the list after deletion", async () => {
    const actions: string[] = [];
    let status: LabRow["status"] = "invited";
    const page = await openAdmin(`/interview-lab?interview=${row.id}`, {
      manageInterview: (command: LabCommand) => {
        if (command.action === "read") {
          return {
            type: "detail",
            interview: {
              ...interview,
              consentAt: null,
              completedAt: null,
              status,
            },
          };
        }
        if (command.action === "list") {
          return {
            type: "list",
            rows: [],
            versions: ["Stephen v1"],
            before: null,
          };
        }
        if (command.action === "revoke") {
          status = "revoked";
        }
        actions.push(command.action);
        return { type: "done" };
      },
    });
    await click("Revoke link");
    await click("Cancel");
    expect(actions).toStrictEqual([]);
    await click("Revoke link");
    await click("Revoke link");
    expect(page.main()).toContain("Revoked");
    await click("Delete interview");
    expect(actions).toStrictEqual(["revoke"]);
    await click("Delete interview");
    expect(actions).toStrictEqual(["revoke", "delete"]);
    expect(page.main()).toContain("No interviews yet");
  });

  it("recovers a failed list without offering an unconfigured interview", async () => {
    let available = false;
    const page = await openAdmin("/interview-lab", {
      manageInterview: () =>
        available
          ? { type: "list", versions: [], rows: [], before: null }
          : { type: "error", message: "Sign in again." },
    });
    expect(page.main()).toContain("Sign in again.");
    available = true;
    await click("Try again");
    expect(page.main()).toContain("Configure an interview version");
    expect(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "New invite"
      )?.disabled
    ).toBeTruthy();
  });

  it("retries a failed review and shows the new result", async () => {
    let failed = true;
    const page = await openAdmin(`/interview-lab?interview=${row.id}`, {
      manageInterview: (command: LabCommand) => {
        if (command.action === "review") {
          failed = false;
          return { type: "done" };
        }
        return {
          type: "detail",
          interview: failed
            ? {
                ...interview,
                review: null,
                findings: [],
                reviewStatus: "failed",
              }
            : interview,
        };
      },
    });
    await click("Run review again");
    expect(page.main()).toContain("Ask about timing instead.");
  });
});
