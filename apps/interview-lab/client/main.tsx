import "../../web/src/styles.css";
import "../../web/src/theme.js";
import { interviewLeaveMaxBytes } from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { UiWords } from "../../web/src/frame/ui-words.tsx";
import { chooseLocale, startI18n } from "../../web/src/i18n.ts";
import { LabInterview, LabWelcome } from "../../web/src/interview/lab.tsx";
import type { ResearchInvite } from "../../web/src/interview/research.tsx";

const id = new URLSearchParams(location.search).get("i") ?? "";
const token = location.hash.slice(1);
// Run before the interview's pagehide handlers, even when the browser has
// yet to mark the document hidden. A restored page makes ordinary saves again.
let leaving = false;
window.addEventListener(
  "pagehide",
  () => {
    leaving = true;
  },
  { capture: true }
);
window.addEventListener(
  "pageshow",
  () => {
    leaving = false;
  },
  { capture: true }
);

const post = async <T,>(
  path: string,
  data: unknown,
  persist = false
): Promise<T> => {
  const body = JSON.stringify(data);
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-interview-id": id },
    body,
    keepalive: persist && new Blob([body]).size <= interviewLeaveMaxBytes - 256,
    signal: AbortSignal.timeout(30_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const code = interviewErrors.codeOf(result);
    if (code) {
      throw interviewErrors.create(code);
    }
    throw new Error("Interview unavailable");
  }
  // SAFETY: the same-origin lab Worker implements the shared InterviewApi.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return result as T;
};

const call = async <T,>(action: keyof InterviewApi, input?: unknown) =>
  // Reserve the shared keepalive budget for departure, including room for
  // closeVoice's 43-character pass and its JSON envelope.
  await post<T>(
    "/api/interview",
    { action, input },
    (leaving || document.visibilityState === "hidden") &&
      (action === "closeVoice" || action === "save")
  );
const api: InterviewApi = {
  open: async () => await call("open"),
  save: async (input) => await call("save", input),
  participate: async (input) => await call("participate", input),
  approve: async (input) => await call("approve", input),
  giveFeedback: async (input) => await call("giveFeedback", input),
  withdraw: async () => await call("withdraw"),
  delete: async () => await call("delete"),
  remindLater: async () =>
    await Promise.reject(interviewErrors.create("interview.no_mail")),
  openVoice: async (input) => await call("openVoice", input),
  closeVoice: async (input) => {
    await call("closeVoice", input);
  },
};

const Visit = () => {
  const [session, setSession] = useState<ResearchInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const answer = await post<ResearchInvite>(
        "/api/session",
        /^[\w-]{43}$/u.test(token) ? { token } : {}
      );
      history.replaceState(null, "", location.pathname + location.search);
      await chooseLocale(answer.locale);
      setSession(answer);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return session ? (
    <LabInterview api={api} {...session} />
  ) : (
    <LabWelcome
      onOpen={() => {
        void open();
      }}
      busy={busy}
      failed={failed}
    />
  );
};

const boot = async () => {
  await startI18n("whole");
  const root = document.querySelector("#root");
  if (root) {
    createRoot(root).render(
      <I18nProvider i18n={i18n}>
        <UiWords>
          <Visit />
        </UiWords>
      </I18nProvider>
    );
  }
};
void boot();
