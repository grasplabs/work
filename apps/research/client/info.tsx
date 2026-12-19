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
            {t`To take part, you must agree that Grasp records both voices and may later use the audio to train and improve Stephen, our AI interviewer. You can stop future training from your private link anytime and still take part.`}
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
            {t`Across visits, Grasp keeps your first screen size category, estimated speaking time, pauses, overlap, response delays and any microphone or connection problems. These measurements contain no audio.`}
          </Text>
        </Prose>
      </Section>
      <Section title={t`Recordings`}>
        <Prose>
          <Text>
            {t`Before you start a new interview, you must check a box to agree that Grasp records both voices and may later use the audio to train and improve Stephen. Muting stops recording your microphone, not Stephen’s voice. The sound check, guide and pauses are excluded. A sign shows while recording is on.`}
          </Text>
          <Text>
            {t`Grasp stores recordings privately in the EU with Cloudflare. Only Grasp may use them for research, quality review and training Stephen.`}
          </Text>
          <Text>
            {t`Earlier agreements don’t grant training permission unless you explicitly chose it.`}
          </Text>
          <Text>
            {t`To withdraw permission for future training, pause or finish your interview. If you resume, recording continues for research and quality review.`}
          </Text>
          <Text>
            {t`Pause to stop the conversation and recording together. Your saved audio and transcript stay with the interview. Open your private link in the same browser to continue. To remove both, delete the interview.`}
          </Text>
          <Text>
            {t`If you agreed to an interview without recording, you need a new invitation to start a recorded call. If your earlier agreement lets you delete only the audio, that option is under “Delete my interview”. It ends the interview and keeps the transcript until deletion or expiry.`}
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
