// @vitest-environment happy-dom
import { labNotice } from "@grasp-os/shared/interview-lab";
import type {
  InterviewApi,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { formatDateTime } from "../format.ts";
import { UiWords } from "../frame/ui-words.tsx";
import { LabInterview, LabWelcome } from "./lab.tsx";
import { freshProgress } from "./progress.ts";
import { fakeInterview, refusedWith } from "./test-interview.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const expiresAt = Date.parse("2030-10-12T10:15:00Z");
const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2030-10-12",
  closed: false,
  reminds: false,
  readOnly: false,
  progress: null,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};
let root: Root | undefined;

const render = async (api: InterviewApi): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <UiWords>
          <LabInterview api={api} locale="en" expiresAt={expiresAt} />
        </UiWords>
      </I18nProvider>
    );
    await Promise.resolve();
  });
};
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent.includes(label) ||
      item
        .getAttribute("aria-label")
        ?.toLowerCase()
        .endsWith(label.toLowerCase()) === true
  );
  if (!button) {
    throw new Error(`Missing button ${label} on ${document.body.textContent}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};
describe("lab participation", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("requires the research notice before starting voice and sends the last edit through the lab session", async () => {
    const fetchRequest = vi.fn<typeof fetch>(
      async () => await Promise.resolve(new Response(null, { status: 503 }))
    );
    vi.stubGlobal("fetch", fetchRequest);
    history.replaceState(null, "", "/?i=invite-one");
    vi.stubGlobal(
      "AudioContext",
      class {
        state = "running";
        readonly analyser = {
          connect: vi.fn<() => void>(),
          getByteTimeDomainData: (data: Uint8Array) => data.fill(128),
        };
        createAnalyser() {
          return this.analyser;
        }
      }
    );
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
      participate: async (notice) =>
        await Promise.resolve({ notice, at: "2026-12-10T10:00:00Z" }),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api);
    await press("English");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(formatDateTime(expiresAt));
    });
    expect(document.body.textContent).toMatch(
      /Grasp researchers.*compare interviewer versions.*info@joingrasp\.com/su
    );
    expect(asked).toStrictEqual([{ method: "open", args: [] }]);
    expect(fetchRequest).not.toHaveBeenCalled();
    await press("I agree to participate");
    expect(asked[1]).toStrictEqual({
      method: "participate",
      args: [labNotice],
    });
    await vi.waitFor(() => {
      const speech = fetchRequest.mock.calls.find(
        ([url]) => url === "/api/speech"
      );
      expect(new Headers(speech?.[1]?.headers).get("x-interview-id")).toBe(
        "invite-one"
      );
    });
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect(
      asked.find(({ method }) => method === "save")?.args[0]
    ).toMatchObject({ progress: { told: true } });
  });

  it("recovers from a refused link and opens a completed lab interview for rating", async () => {
    const { api, asked } = fakeInterview({
      open: async () => {
        if (asked.length === 1) {
          throw refusedWith("interview.closed");
        }
        return await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        });
      },
    });
    await render(api);
    expect(document.body.textContent).toContain("original link");
    await press("Try again");
    expect(document.body.textContent).toContain("How was talking to Stephen?");
  });

  it("deletes a submitted interview and immediately ends access", async () => {
    const { api, asked } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    await render(api);
    await press("Delete my interview");
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[data-agent-confirm="Delete my interview"]'
        )
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      "Backups may retain a copy for up to 30 days"
    );
    expect(document.body.textContent).not.toContain("Withdraw instead");
    await press("Delete it");
    expect(asked.map(({ method }) => method)).toStrictEqual(["open", "delete"]);
    expect(document.body.textContent).toContain(
      "Your interview has been deleted from the lab."
    );
  });

  it("claims the invitation only on a press and prevents a second claim while opening", async () => {
    const onOpen = vi.fn<() => void>();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const show = (busy: boolean) => {
      act(() => {
        root?.render(
          <I18nProvider i18n={i18n}>
            <UiWords>
              <LabWelcome busy={busy} failed={false} onOpen={onOpen} />
            </UiWords>
          </I18nProvider>
        );
      });
    };
    show(false);
    expect(onOpen).not.toHaveBeenCalled();
    await press("Open interview");
    show(true);
    await press("Opening your conversation");
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
