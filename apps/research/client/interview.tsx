import type {
  Assessment,
  ResearchCatalog,
} from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, LockIcon, MicIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { chooseLocale } from "@grasp-os/web/i18n";
import { voiceLost } from "@grasp-os/web/interview/live";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { ChooseInterview } from "./choose.tsx";
import { Enroll } from "./enroll.tsx";
import {
  LabEndedElsewhere,
  LabInterview,
  LabRevoked,
  LabVoiceConsent,
  LabWelcome,
} from "./lab.tsx";
import type { LabRecordingHost } from "./lab.tsx";
import { Report, ResultsSummary } from "./results.tsx";
import { Hero, PageLink, PageTitle, Section, siteName } from "./site.tsx";
import { labTransport } from "./transport.ts";
import type { Claimed } from "./transport.ts";

// The interview: its sign-up page, where someone reads what taking part
// means and asks for a link; and the private link's own screens, which
// claim the invitation and hold the interview, full screen.

const styles = stylex.create({
  facts: {
    display: "grid",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  fact: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    color: colors.mutedForeground,
  },
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    maxWidth: "40rem",
    margin: 0,
    paddingInlineStart: space["6"],
  },
  // The icon sits on the first line of its words.
  mark: {
    display: "inline-flex",
    paddingBlockStart: "2px",
    [iconVars.size]: "18px",
  },
});

const Fact = ({ icon, children }: { icon: IconData; children: string }) => (
  <li {...stylex.props(styles.fact)}>
    <span {...stylex.props(styles.mark)}>
      <Icon icon={icon} />
    </span>
    <Text>{children}</Text>
  </li>
);

const Steps = ({ labInviteDays }: { labInviteDays: number }) => {
  const { t } = useLingui();
  return (
    <ol {...stylex.props(styles.steps)}>
      <li>
        <Text>
          {t`Talk about your own work or play a fictional role. We’ll give you a background, work notes and examples of how to answer.`}
        </Text>
      </li>
      <li>
        <Text>
          {plural(labInviteDays, {
            one: "Grasp emails you a private link. It works for # day.",
            other: "Grasp emails you a private link. It works for # days.",
          })}
        </Text>
      </li>
      <li>
        <Text>
          {t`Open it on a phone or computer with a microphone, in a quiet place. Read what happens with your interview and its recording, then agree to start.`}
        </Text>
      </li>
      <li>
        <Text>
          {t`Talk with Stephen. You can pause, and come back to the same link later in the same browser.`}
        </Text>
      </li>
      <li>
        <Text>{t`When you’re done, see your results and print a report.`}</Text>
      </li>
    </ol>
  );
};

const TakePart = ({ catalog }: { catalog: ResearchCatalog }) => {
  const { t } = useLingui();
  if (!catalog.registrationOpen || catalog.turnstileSiteKey === null) {
    return (
      <Alert variant="info">
        <AlertTitle>{t`By invitation for now`}</AlertTitle>
        <AlertDescription>
          {t`Taking part is by invitation at the moment. If you were invited, open the private link from your email.`}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Enroll
      inviteDays={catalog.inviteDays}
      siteKey={catalog.turnstileSiteKey}
      personas={catalog.personas}
    />
  );
};

/** The interview's sign-up page. */
export const Interviews = ({ catalog }: { catalog: ResearchCatalog }) => {
  const { t } = useLingui();
  return (
    <>
      <Hero>
        <Text size="sm" weight="medium" color="muted">
          {siteName}
        </Text>
        <PageTitle size="xl">{t`A spoken interview about your work`}</PageTitle>
        <Text size="lg">
          {t`Stephen, Grasp’s AI interviewer, asks how your work runs and notes what he learns. Each interview helps us make him better.`}
        </Text>
        <ul {...stylex.props(styles.facts)}>
          <Fact icon={MicIcon}>
            {t`Spoken only, and recorded: taking part means Grasp records the conversation and may use the audio to train Stephen.`}
          </Fact>
          <Fact icon={LockIcon}>
            {t`A private link, just for you, by email.`}
          </Fact>
        </ul>
      </Hero>
      <Section title={t`How it works`}>
        <Steps labInviteDays={catalog.inviteDays} />
      </Section>
      <Section title={t`Take part`}>
        <TakePart catalog={catalog} />
      </Section>
      <Section title={t`Your privacy`}>
        <Text>
          <Trans>
            ElevenLabs processes your voice in real time in the United States.
            Mistral reviews the transcript. Each provider may keep transcript
            data for up to 30 days. Grasp stores recordings in the EU with
            Cloudflare and keeps your interview and recordings for up to five
            years from invitation. You see the deletion date before you agree.
            Grasp researchers read and listen for research and quality review.
            Nothing goes to your employer. For fictional roles, only researchers
            see AI estimates of how you played the role.
          </Trans>
        </Text>
        <Text>
          <Trans>
            To take part, you must agree to recording and allow Grasp to use the
            audio for future training of Stephen, our AI interviewer. You can
            withdraw training permission without ending the interview. Pause to
            return later, or delete the interview, audio and transcript
            together. Read the{" "}
            <PageLink to="/privacy" variant="underline">
              privacy page
            </PageLink>
            .
          </Trans>
        </Text>
      </Section>
    </>
  );
};

/** A private link, read once as the page loads: its interview's transport and the token in its fragment. */
export interface PrivateLink {
  transport: ReturnType<typeof labTransport>;
  api: InterviewApi;
  /** One for the visit: the recorder keeps its upload by identity. */
  recording: LabRecordingHost;
  token: string;
}

/** The interview's API over the Worker, as the shared interview screens call it. */
const apiOf = ({
  call,
  openVoice,
  closeVoice,
}: PrivateLink["transport"]): InterviewApi => ({
  open: async () => await call("open"),
  save: async (input) => await call("save", input),
  participate: async (input) => await call("participate", input),
  approve: async (input) => await call("approve", input),
  giveFeedback: async (input) => await call("giveFeedback", input),
  // No model reads a research interview for them: the page makes its cards from Stephen's notes.
  cards: async () => await Promise.resolve([]),
  withdraw: async () => await call("withdraw"),
  delete: async () => await call("delete"),
  remindLater: async () =>
    await Promise.reject(interviewErrors.create("interview.no_mail")),
  openVoice,
  closeVoice,
});

/**
 * A private link (`/interviews/<id>#<token>`): claimed only on an
 * explicit press, the token then
 * dropped from the address. Without a token, or with a damaged one, this
 * browser's cookie resumes the interview it claimed.
 */
export const privateLinkOf = (id: string): PrivateLink => {
  // A call the Worker no longer holds ends on the page too, as one that dropped.
  const transport = labTransport(id, voiceLost);
  return {
    transport,
    api: apiOf(transport),
    recording: {
      participate: transport.participate,
      removeLegacyAudio: transport.removeLegacyAudio,
      withdrawTraining: transport.withdrawTraining,
      upload: transport.upload,
      discardVoice: transport.discardVoice,
    },
    token: location.hash.slice(1),
  };
};

export const InterviewVisit = ({
  link: { transport, api, recording, token },
}: {
  link: PrivateLink;
}) => {
  // Unmounting the interview releases the mic, including a pending grant,
  // and tears down the live call and recording before any later claim can win.
  const [endedElsewhere, setEndedElsewhere] = useState(false);
  useEffect(
    () =>
      transport.onEndedElsewhere(() => {
        setEndedElsewhere(true);
      }),
    [transport]
  );
  const [session, setSession] = useState<Claimed | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"refused" | "offline" | null>(null);
  const [report, setReport] = useState<{
    assessment: Assessment;
    at: number;
  } | null>(null);
  const open = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const answer = await transport.claim(token);
      history.replaceState(null, "", location.pathname + location.search);
      // Until they choose, the claim's language is a placeholder: the page keeps its own.
      if (answer.revoked || answer.choice === undefined) {
        await chooseLocale(answer.locale);
      }
      setSession(answer);
    } catch (error) {
      // Only a refusal says the link is no good; anything else may pass on a retry.
      setFailed(
        interviewErrors.codeOf(error) === "interview.closed"
          ? "refused"
          : "offline"
      );
    }
    setBusy(false);
  };
  const showChoice = async (answer: Claimed) => {
    try {
      await chooseLocale(answer.locale);
      setSession(answer);
    } catch {
      // The server already saved the choice. Offer to reopen the link
      // rather than showing the agreement in the wrong language.
      setSession(null);
      setFailed("offline");
    }
  };
  if (endedElsewhere) {
    return <LabEndedElsewhere />;
  }
  if (session === null) {
    return (
      <LabWelcome
        onOpen={() => {
          void open();
        }}
        busy={busy}
        failed={failed}
      />
    );
  }
  const removeLegacyAudio =
    session.separateAudioDeletion === true
      ? recording.removeLegacyAudio
      : undefined;
  if (session.revoked) {
    return <LabRevoked api={api} removeLegacyAudio={removeLegacyAudio} />;
  }
  if (session.choice !== undefined) {
    return (
      <ChooseInterview
        persona={session.persona}
        personas={session.choice.personas}
        submit={transport.chooseInterview}
        reclaim={async () => await transport.claim("")}
        api={api}
        onSettled={(answer) => {
          void showChoice(answer);
        }}
        onClosed={() => {
          setSession(null);
          setFailed("refused");
        }}
      />
    );
  }
  // The interview stays as it is behind the report, so going back finds it unchanged.
  return (
    <>
      <div hidden={report !== null}>
        <LabVoiceConsent
          api={api}
          removeLegacyAudio={removeLegacyAudio}
          agree={
            session.needsVoiceConsent === "resume"
              ? transport.agreeVoiceProcessing
              : undefined
          }
        >
          <LabInterview
            inviteId={transport.inviteId}
            api={api}
            agreeToAdd={
              session.needsVoiceConsent === "add"
                ? transport.agreeVoiceProcessing
                : undefined
            }
            canResume={transport.canResume}
            recordingHost={recording}
            languageChosen={session.languageChosen === true}
            {...session}
            renderResults={() => (
              <ResultsSummary
                load={transport.results}
                persona={session.persona}
                onReport={(assessment) => {
                  setReport({ assessment, at: Date.now() });
                }}
              />
            )}
          />
        </LabVoiceConsent>
      </div>
      {report === null ? null : (
        <Report
          assessment={report.assessment}
          at={report.at}
          persona={session.persona}
          onBack={() => {
            setReport(null);
          }}
        />
      )}
    </>
  );
};
