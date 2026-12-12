import "../../web/src/styles.css";
import "../../web/src/theme.js";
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
import { labTransport } from "./transport.ts";

const id = new URLSearchParams(location.search).get("i") ?? "";
const token = location.hash.slice(1);
const { call, claim } = labTransport(id);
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
      const answer = await claim(token);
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
