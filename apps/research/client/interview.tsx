import type {
  Assessment,
  ResearchCatalog,
  ResearchContent,
} from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { ClockIcon, Icon, LockIcon, MicIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { chooseLocale } from "../../web/src/i18n.ts";
import { LabInterview, LabWelcome } from "../../web/src/interview/lab.tsx";
import type { LabRecordingHost } from "../../web/src/interview/lab.tsx";
import { voiceLost } from "../../web/src/interview/live.ts";
import { Enroll } from "./enroll.tsx";
import { Report, ResultsSummary } from "./results.tsx";
import { Back, Body, Meta, PageLink, PageTitle, Section } from "./site.tsx";
import { labTransport } from "./transport.ts";
import type { Claimed } from "./transport.ts";

// The interview experiment: its page in the portal, where someone reads
// what taking part means and signs up; and the private link's own screens,
// which claim the invitation and hold the interview, full screen.

const styles = stylex.create({
  article: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["6"],
  },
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
          {t`Open it on a phone or computer with a microphone, in a quiet place. Read what happens with your interview, then agree to start.`}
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

/** The experiment's page in the portal. */
export const InterviewExperiment = ({
  content,
  catalog,
}: {
  content: ResearchContent;
  catalog: ResearchCatalog;
}) => {
  const { t } = useLingui();
  const minutes =
    content.minutes > 0
      ? plural(content.minutes, {
          one: "About # minute, at a time that suits you.",
          other: "About # minutes, at a time that suits you.",
        })
      : null;
  return (
    <>
      <article {...stylex.props(styles.article)}>
        <Back />
        <Meta content={content} />
        <PageTitle>{content.title}</PageTitle>
        <Text size="lg">{content.description}</Text>
        <ul {...stylex.props(styles.facts)}>
          <Fact icon={MicIcon}>
            {t`Spoken only: you talk with Stephen, Grasp’s AI interviewer. Audio is saved only if you choose to be recorded.`}
          </Fact>
          {minutes === null ? null : <Fact icon={ClockIcon}>{minutes}</Fact>}
          <Fact icon={LockIcon}>
            {t`A private link, just for you, by email.`}
          </Fact>
        </ul>
        <Body body={content.body} />
      </article>
      <Section title={t`How it works`}>
        <Steps labInviteDays={catalog.inviteDays} />
      </Section>
      <Section title={t`Take part`}>
        <TakePart catalog={catalog} />
      </Section>
      <Section title={t`Your privacy`}>
        <Text>
          <Trans>
            ElevenLabs processes your voice and Mistral reviews the transcript.
            Grasp researchers read your interview to improve the interviewer;
            nothing goes to your employer. If you play a fictional person, an AI
            review may also estimate how the role was played, for researchers
            only. Recording is optional, and you can delete the recordings or
            your whole interview at any time. Read the full{" "}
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
  withdraw: async () => await call("withdraw"),
  delete: async () => await call("delete"),
  remindLater: async () =>
    await Promise.reject(interviewErrors.create("interview.no_mail")),
  openVoice,
  closeVoice,
});

/**
 * A private link (`?i=<id>#<token>`): claimed only on an explicit press,
 * the token then dropped from the address. Without a token, or with a
 * damaged one, this browser's cookie resumes the interview it claimed.
 */
export const privateLinkOf = (id: string): PrivateLink => {
  // A call the Worker no longer holds ends on the page too, as one that dropped.
  const transport = labTransport(id, voiceLost);
  return {
    transport,
    api: apiOf(transport),
    recording: {
      participate: transport.participate,
      upload: transport.upload,
      remove: transport.removeRecording,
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
  const [session, setSession] = useState<Claimed | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [report, setReport] = useState<{
    assessment: Assessment;
    at: number;
  } | null>(null);
  const open = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const answer = await transport.claim(token);
      history.replaceState(null, "", location.pathname + location.search);
      await chooseLocale(answer.locale);
      setSession(answer);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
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
  // The interview stays as it is behind the report, so going back finds it unchanged.
  return (
    <>
      <div hidden={report !== null}>
        <LabInterview
          api={api}
          recordingHost={recording}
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
