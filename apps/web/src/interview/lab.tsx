import { labNotice } from "@grasp-os/shared/interview-lab";
import type {
  InterviewApi,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { TopError } from "../frame/top-error.tsx";
import { fromTheTop } from "../onboarding/field/poses.ts";
import { isRefused, leaveInterview, openInterview, reachLab } from "./api.ts";
import type { Refused } from "./api.ts";
import { Actions, Page, Words } from "./calm.tsx";
import { Frame } from "./frame.tsx";
import { holdSession, releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { InterviewPage } from "./page.tsx";
import { ResearchContext } from "./research.tsx";
import type { ResearchInvite } from "./research.tsx";

/** Claiming a private link requires an explicit press, even on a first visit. */
export const LabWelcome = ({
  onOpen,
  busy,
  failed,
}: {
  onOpen: () => void;
  busy: boolean;
  failed: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        <Words
          title={t`Your interview with Stephen`}
          line={t`Open this private link on the device and in the browser you’ll use for the interview.`}
        />
        {failed ? (
          <TopError>{t`This link may be invalid, expired or already opened in another browser. Try the original link in the browser you first used. To withdraw without access, contact info@joingrasp.com.`}</TopError>
        ) : null}
        <Actions>
          <Button size="lg" disabled={busy} onClick={onOpen}>
            {busy ? t`Opening your conversation…` : t`Open interview`}
          </Button>
        </Actions>
      </Page>
    </Frame>
  );
};

/** The bootstrap has already exchanged the private link for this browser's session. */
const Participant = ({
  api,
  retry,
}: {
  api: InterviewApi;
  retry: () => void;
}) => {
  const { t } = useLingui();
  const [opened, setOpened] = useState<InterviewSession | Refused | null>(null);
  useEffect(() => {
    let current = true;
    reachLab(api, labNotice);
    const load = async (): Promise<void> => {
      const session = await openInterview();
      if (!current) {
        return;
      }
      if (!isRefused(session)) {
        holdSession(session);
      }
      setOpened(session);
    };
    void load();
    return () => {
      current = false;
      stopLoop({ keep: false });
      releaseInterview();
      leaveInterview();
    };
  }, [api]);
  if (opened !== null && !isRefused(opened)) {
    return <InterviewPage session={opened} />;
  }
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        {opened === null ? (
          <Words live title={t`Opening your conversation…`} />
        ) : (
          <>
            <Words live title={t`This interview can't be opened`} />
            <TopError>{opened.message}</TopError>
            <Actions>
              <Button variant="outline" onClick={retry}>{t`Try again`}</Button>
            </Actions>
          </>
        )}
      </Page>
    </Frame>
  );
};

export const LabInterview = ({
  api,
  locale,
  expiresAt,
}: ResearchInvite & { api: InterviewApi }) => {
  const [attempt, setAttempt] = useState(0);
  return (
    <ResearchContext value={{ locale, expiresAt }}>
      <Participant
        key={attempt}
        api={api}
        retry={() => {
          setAttempt((previous) => previous + 1);
        }}
      />
    </ResearchContext>
  );
};
