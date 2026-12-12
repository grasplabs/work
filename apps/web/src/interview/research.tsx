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
        line={t`Taking part is optional. Grasp researchers can read the transcript, facts and feedback you submit. Nothing goes to your employer or the Brain.`}
      />
      <Text>
        <Trans>
          External providers process your voice or text during the interview.
          Grasp uses external AI providers to review the interview. The lab
          keeps no audio.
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
          Withdrawing or deleting your interview immediately erases your
          interview and feedback. Neither action can be undone.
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
