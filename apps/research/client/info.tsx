import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";

import type { InfoPage } from "./routes.ts";
import { Hero, PageTitle, Prose, Section } from "./site.tsx";

// The pages about the research itself. Each says only what the interview
// does today: the providers, what is kept, for how long, and who reads it.
// Keep them in step with the consent screen on the private link.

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
            {t`If you talk about your own work, you’ll see what the interviewer captured. For a fictional role, you’ll see which facts the interviewer found or missed. The raw score counts each fact once. Most fictional roles also have a weighted score that counts surface facts 1×, how the work runs 2× and hidden know-how 3×. Both scores measure the interviewer’s performance out of 100.`}
          </Text>
          <Text>
            {t`For most fictional roles, an AI review estimates how closely the answers followed the role and its style, how each fact came up and whether Stephen’s notes match what was said. Only Grasp researchers see these estimates. They can be wrong and are never used to judge you.`}
          </Text>
          <Text>
            {t`Grasp researchers compare interviewer versions using results, feedback, transcripts and recordings. If the review can’t give a score, we leave it blank.`}
          </Text>
          <Text>
            {t`Recording is required for research and quality review. Only if you agree separately may Grasp use your interview recordings to train and improve Stephen, our AI interviewer. You can withdraw that permission for future use from your private link and still take part.`}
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
          {t`What happens with what you share in an interview, and how to take it back.`}
        </Text>
      </Hero>
      <Section title={t`Signing up`}>
        <Prose>
          <Text>
            {t`The research is for people aged 18 or older. Grasp Research uses your email address to send your private link, which Cloudflare delivers, and deletes it within 30 days. Cloudflare hosts this site, and Cloudflare Turnstile checks that a person is signing up.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`During the interview`}>
        <Prose>
          <Text>
            {t`Taking part is optional, and nothing starts before you agree. Grasp uses your interview for research and quality review. ElevenLabs processes your voice in the United States and may keep transcript data there for up to 30 days. Mistral reviews the transcript and may keep it for up to 30 days. If you talk about your own work, ElevenLabs also receives your first name, role, team and company, for Stephen to ask about them.`}
          </Text>
          <Text>
            {t`ElevenLabs’ data processing terms describe safeguards for transfers to the United States, including the European Commission’s standard contractual clauses. For details of the safeguards that apply to your interview or a copy of them, write to info@joingrasp.com.`}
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
            {t`Taking part means being recorded: you confirm it with its own tick box before the interview starts. Grasp records both voices during the interview. Muting stops recording your microphone. Stephen’s voice is still recorded. The sound check, guide and pauses are excluded. A sign shows while recording is on.`}
          </Text>
          <Text>
            {t`Grasp stores recordings privately in the EU with Cloudflare. Grasp researchers listen to them for research and quality review.`}
          </Text>
          <Text>
            {t`Only with your separate, optional consent may Grasp use your interview recordings to train and improve Stephen, Grasp’s AI interviewer. Earlier agreements don’t give this permission.`}
          </Text>
          <Text>
            {t`You can withdraw training consent at any time from your private link. This stops future use for training without ending your interview or changing research and quality review. Removing your recordings or deleting your interview also stops future use for training.`}
          </Text>
          <Text>
            {t`You can stop recording at any time from your private link, or by writing to info@joingrasp.com. That withdraws you from the interview: it ends, Grasp deletes every recording of it, and no statistics are kept of it. Your transcript is kept until you delete your interview, at most until the date you saw when you agreed. Deleting your interview deletes its recordings too.`}
          </Text>
          <Text>
            {t`If you agreed to your interview before recording became part of taking part, your choice stands: Grasp records only if you turned recording on, and stopping it deletes the recordings while your interview goes on.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`How long it’s kept`}>
        <Prose>
          <Text>
            {t`Grasp deletes your interview, recordings, feedback, review notes and measurements by the date you agree to. The default is 1,825 days (up to five years) from the invitation. It can be shorter. You see the exact date before you agree. Grasp deletes your email address and invite details within 30 days of invitation. Anything said in the interview, by you or Stephen, including your first name, job title, team or company, stays in the transcript until the interview expires or you delete your interview. An invite nobody agrees to is deleted within 30 days.`}
          </Text>
          <Text>
            {t`Grasp keeps anonymous statistics only if you complete the interview and neither you nor Grasp ends your participation before the agreed deletion date. Withdrawing training consent alone doesn’t affect these statistics. Grasp uses these to compare interviewer versions over time. They include scores, your rating, review grades, how many facts were found and corrected, duration, conversation measurements, device type, language and the month you were invited. They contain no audio, transcript or personal details and can’t be linked to you.`}
          </Text>
          <Text>
            {t`You can delete your interview at any time from your private link, recordings and all, or by writing to info@joingrasp.com. That withdraws your consent, and no statistics are kept. Backups may keep a copy for up to 30 days after deletion.`}
          </Text>
          <Text>
            {t`If you agreed to an earlier version of these terms, the original rules for keeping your interview and anonymous statistics still apply.`}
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

export const Info = ({ name }: { name: InfoPage }) =>
  name === "methodology" ? <Methodology /> : <Privacy />;
