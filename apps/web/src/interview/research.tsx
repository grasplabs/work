import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { createContext, use } from "react";

import { formatDateTime } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { Actions, Page, Words } from "./calm.tsx";

export interface ResearchInvite {
  locale: InterviewLocale;
  expiresAt: number;
}

export const ResearchContext = createContext<ResearchInvite | null>(null);
export const useResearch = (): ResearchInvite | null => use(ResearchContext);

/** Keep the disclosure in step with labNotice. No voice requests until they agree. */
export const ResearchConsent = ({
  expiresAt,
  onAgree,
  asking,
  refusal,
}: {
  expiresAt: number;
  onAgree: () => void;
  asking: boolean;
  refusal: string | null;
}) => {
  const { t } = useLingui();
  const date = formatDateTime(expiresAt);
  return (
    <Page wide>
      <Words
        title={t`Help Grasp improve its AI interviewer`}
        line={t`Taking part is optional. Grasp researchers can read your transcript, facts and feedback as you go. Nothing goes to your employer or the Brain.`}
      />
      <Text>
        <Trans>
          ElevenLabs processes your voice or text. Mistral reviews the
          transcript. The lab saves no audio. Providers may keep separate copies
          for up to 30 days after processing.
        </Trans>
      </Text>
      <Text>
        <Trans>
          To compare interviewer versions over time, Grasp keeps your interview,
          feedback and review notes until {date}, then deletes them. Keep your
          link private and return in this browser.
        </Trans>
      </Text>
      <Text>
        <Trans>
          Deleting your interview withdraws consent and removes your interview
          and feedback from the lab. Backups may retain a copy for up to 30
          days.
        </Trans>
      </Text>
      <Text>
        <Trans>
          You can withdraw at any time. If you lose access, contact
          info@joingrasp.com.
        </Trans>
      </Text>
      <Actions>
        <TopError>{refusal}</TopError>
        <Button
          disabled={asking}
          onClick={onAgree}
          size="lg"
        >{t`I agree to participate`}</Button>
      </Actions>
    </Page>
  );
};
