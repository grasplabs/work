import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";

import type { InfoPage } from "./routes.ts";
import { interviewPath } from "./routes.ts";
import { Hero, PageLink, PageTitle, Prose, Section } from "./site.tsx";

// The pages about the research itself. Each says only what the interview
// does today: the providers, what is kept, for how long, and who reads it.
// Keep them in step with the consent screen (web's interview/research.tsx).

const About = () => {
  const { t } = useLingui();
  return (
    <>
      <Hero>
        <PageTitle>{t`About Grasp Research`}</PageTitle>
        <Text size="lg">
          {t`Grasp builds AI that learns how a company works by talking with its people. Grasp Research is where we test that work in the open and share what we learn.`}
        </Text>
      </Hero>
      <Section title={t`What you’ll find here`}>
        <Prose>
          <Text>
            {t`Experiments you can take part in, and the studies, papers and other resources that come out of them. Each says what it is, how long it takes and what happens with what you share.`}
          </Text>
          <Text>
            <Trans>
              The first experiment is a spoken{" "}
              <PageLink to={interviewPath} variant="underline">
                interview with Stephen
              </PageLink>
              , Grasp’s AI interviewer.
            </Trans>
          </Text>
        </Prose>
      </Section>
      <Section title={t`Contact`}>
        <Prose>
          <Text>
            {t`Questions about the research, or about your own interview: info@joingrasp.com.`}
          </Text>
        </Prose>
      </Section>
    </>
  );
};

const Methodology = () => {
  const { t } = useLingui();
  return (
    <>
      <Hero>
        <PageTitle>{t`Methodology`}</PageTitle>
        <Text size="lg">
          {t`How the interview experiment works, and how we read its results.`}
        </Text>
      </Hero>
      <Section title={t`The interview`}>
        <Prose>
          <Text>
            {t`Stephen, Grasp’s AI interviewer, holds a spoken conversation about someone’s work and notes the facts he learns. You see those facts as you go and can correct them.`}
          </Text>
          <Text>
            {t`You can talk about your own work or play a fictional role. You’ll get a background, work notes and a way to answer — open, reserved or distracted. Draw on the notes in your own words. Stephen gets the basic job profile only. Your background and notes stay private during the conversation.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`The results`}>
        <Prose>
          <Text>
            {t`If you talk about your own work, you’ll see what the interviewer captured. For a fictional role, you’ll see which facts the interviewer found or missed. The raw score counts each fact once. Newer roles also have a weighted score that counts surface facts 1×, how the work runs 2× and hidden know-how 3×. Both scores measure the interviewer’s performance out of 100.`}
          </Text>
          <Text>
            {t`For newer roles, an AI review estimates how closely the answers followed the role and its style, how each fact came up and whether Stephen’s notes match what was said. Only Grasp researchers see these estimates. They can be wrong and are never used to judge you.`}
          </Text>
          <Text>
            {t`Grasp researchers use results, feedback and transcripts to compare interviewer versions over time. If the review can’t give a score, we leave it blank.`}
          </Text>
        </Prose>
      </Section>
    </>
  );
};

const Privacy = () => {
  const { t } = useLingui();
  return (
    <>
      <Hero>
        <PageTitle>{t`Privacy`}</PageTitle>
        <Text size="lg">
          {t`What happens with what you share in an experiment, and how to take it back.`}
        </Text>
      </Hero>
      <Section title={t`Signing up`}>
        <Prose>
          <Text>
            {t`The research is for people aged 18 or older. Grasp Research uses your email address to send your private link and keeps it no longer than your interview. Cloudflare Turnstile checks that a person is signing up.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`During the interview`}>
        <Prose>
          <Text>
            {t`Taking part is optional, and nothing starts before you agree. Grasp uses what you share only for this research, never to train AI models. Once you start the interview, ElevenLabs processes your voice and Mistral reviews the transcript. Providers may keep separate copies for up to 30 days after processing.`}
          </Text>
          <Text>
            {t`Grasp researchers can read your transcript, facts and feedback as you go. For fictional roles, only researchers can see estimates of how the role was played. They never use these estimates to judge you. Nothing goes to your employer or to any company’s Grasp.`}
          </Text>
          <Text>
            {t`For your latest visit, Grasp also keeps your screen size category, estimated speaking time, pauses, overlap, response delays and any microphone or connection problems. These measurements contain no audio.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`Recordings`}>
        <Prose>
          <Text>
            {t`Grasp keeps no audio unless you choose to be recorded, a separate choice next to your agreement that is off until you turn it on. Grasp records both voices during the interview. Muting stops recording your microphone. Stephen’s voice is still recorded. The sound check, guide and pauses are excluded. A sign shows while recording is on.`}
          </Text>
          <Text>
            {t`Recordings are stored privately in the EU. Only Grasp researchers listen to them, to check the quality of the interview. They are never used to train AI models and never shared outside Grasp.`}
          </Text>
          <Text>
            {t`You can stop recording at any time from your private link. That deletes every recording of your interview and records nothing more, while your interview stays. Deleting your interview deletes its recordings too.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`How long it’s kept`}>
        <Prose>
          <Text>
            {t`Grasp keeps your interview, feedback, review notes, measurements and any recordings, and your email address if you gave one, for a fixed period of up to one year, then deletes them. You see the exact date before you agree. An invite nobody agrees to is deleted within 30 days.`}
          </Text>
          <Text>
            {t`You can delete your interview at any time from your private link. That withdraws your consent. Backups may keep a copy for up to 30 days after deletion.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`Contact`}>
        <Prose>
          <Text>
            {t`If you lose access to your link, or want your interview deleted, write to info@joingrasp.com.`}
          </Text>
        </Prose>
      </Section>
    </>
  );
};

export const Info = ({ name }: { name: InfoPage }) => {
  if (name === "about") {
    return <About />;
  }
  if (name === "methodology") {
    return <Methodology />;
  }
  return <Privacy />;
};
