import type {
  InterviewChoice,
  PersonaBrief,
  PersonaOption,
} from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { failureText } from "../../web/src/error-words.ts";
import { TopError } from "../../web/src/frame/top-error.tsx";
import { chooseLocale } from "../../web/src/i18n.ts";
import { Actions } from "../../web/src/interview/band.tsx";
import { Page, Words } from "../../web/src/interview/calm.tsx";
import { Frame } from "../../web/src/interview/frame.tsx";
import {
  LanguageField,
  pageInterviewLocale,
  PersonaField,
  RoleChoice,
  SelfFields,
} from "./enroll.tsx";
import { choiceOf, localeOf } from "./enrollment.ts";
import type { Role } from "./enrollment.ts";
import type { Claimed } from "./transport.ts";

// A staff invitation's first screen, before the microphone, the guide or
// any notice to agree to: the language Stephen speaks and, unless staff
// gave a fictional person, whom the participant will be. Answered once:
// whatever the Worker holds after a press, the visit goes on from there.

const styles = stylex.create({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    textAlign: "start",
  },
});

/** What the Worker holds once the answer was sent, or why it holds none. */
type Settled =
  | { answer: Claimed; error?: undefined }
  | { answer?: undefined; error: unknown };

const settle = async (run: () => Promise<Claimed>): Promise<Settled> => {
  try {
    return { answer: await run() };
  } catch (error) {
    return { error };
  }
};

/** Deleting the interview stays open here, as on every screen of the link. */
const DeleteInterview = ({
  api,
  disabled,
  onDeleted,
}: {
  api: Pick<InterviewApi, "delete">;
  disabled: boolean;
  onDeleted: () => void;
}) => {
  const { t } = useLingui();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await api.delete();
      onDeleted();
    } catch (error) {
      setFailed(failureText(error));
      setBusy(false);
    }
  };
  return (
    <>
      {failed === null ? null : <TopError>{failed}</TopError>}
      <Button
        disabled={disabled || busy}
        onClick={() => {
          setAsking(true);
        }}
        size="lg"
        variant="ghost"
      >
        {t`Delete my interview`}
      </Button>
      <AlertDialog onOpenChange={setAsking} open={asking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Delete your interview?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Your private link stops working and your interview is deleted. Backups may keep a copy for up to 30 days.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t`Keep my interview`}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void remove();
              }}
              variant="destructive"
            >
              {t`Delete it`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

/** The role staff gave, fixed: theirs to read, not to change. */
const AssignedRole = ({ persona }: { persona: PersonaBrief }) => {
  const { t } = useLingui();
  const { name } = persona;
  return (
    <Alert variant="info">
      <AlertDescription>
        {t`The research team chose your role: you’ll play ${name}, a fictional person. You’ll read their background and facts after you agree to take part.`}
      </AlertDescription>
    </Alert>
  );
};

/**
 * The first screen of a staff invitation (`choice` on its claim). `submit`
 * sends the answer; `reclaim` reads the claim again through this browser's
 * session, for when an answer's outcome is unknown. `onSettled` hears the
 * claim once it needs no answer any more; `onClosed`, that the link no
 * longer opens.
 */
export const ChooseInterview = ({
  persona,
  personas: offered,
  submit,
  reclaim,
  api,
  onSettled,
  onClosed,
}: {
  persona: PersonaBrief | undefined;
  personas: PersonaOption[];
  submit: (choice: InterviewChoice) => Promise<Claimed>;
  reclaim: () => Promise<Claimed>;
  api: Pick<InterviewApi, "delete">;
  onSettled: (claimed: Claimed) => void;
  onClosed: () => void;
}) => {
  const { t, i18n } = useLingui();
  const [personas, setPersonas] = useState(offered);
  // Picked anew whenever the list of fictional people changed under them.
  const [listed, setListed] = useState(0);
  const [role, setRole] = useState<Role>("self");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const formId = useId();
  // With no fictional person to play, they talk about their own work.
  const shown: Role = personas.length === 0 ? "self" : role;
  const changeLanguage = async (locale: InterviewChoice["locale"]) => {
    setFailure(null);
    try {
      await chooseLocale(locale);
    } catch {
      setFailure(
        t`We couldn’t load that language. Check your connection and try again.`
      );
    }
  };
  const send = async (form: HTMLFormElement) => {
    setBusy(true);
    setFailure(null);
    const data = new FormData(form);
    const choice: InterviewChoice =
      persona === undefined
        ? choiceOf(data, shown)
        : { locale: localeOf(data), role: "assigned" };
    const sent = await settle(async () => await submit(choice));
    // The answer may have been taken though its reply was lost, or an
    // earlier press (here or in another tab) took one: the claim says.
    const read = sent.answer === undefined ? await settle(reclaim) : sent;
    const now = read.answer;
    if (now === undefined) {
      setBusy(false);
      if (interviewErrors.codeOf(read.error) === "interview.closed") {
        onClosed();
        return;
      }
      setFailure(
        t`Your choice wasn’t saved. Check your connection and try again.`
      );
      return;
    }
    if (now.revoked || now.choice === undefined) {
      onSettled(now);
      return;
    }
    setBusy(false);
    if (
      now.choice.personas.map(({ id }) => id).join(",") !==
      personas.map(({ id }) => id).join(",")
    ) {
      setPersonas(now.choice.personas);
      setListed((previous) => previous + 1);
    }
    setFailure(
      interviewErrors.codeOf(sent.error) === "interview.invalid"
        ? t`That choice is no longer available. Choose again.`
        : t`Your choice wasn’t saved. Check your connection and try again.`
    );
  };
  if (deleted) {
    return (
      <Frame startOver={false}>
        <Page>
          <Words
            live
            title={t`Your interview and any recordings have been deleted.`}
          />
        </Page>
      </Frame>
    );
  }
  return (
    <Frame startOver={false} language={false}>
      <Page wide>
        <Words
          title={t`Before you start`}
          line={
            persona === undefined
              ? t`Choose the language Stephen speaks and who you’ll be in the interview. Your role can’t be changed later.`
              : t`Choose the language Stephen speaks.`
          }
        />
        <form
          id={formId}
          {...stylex.props(styles.form)}
          onSubmit={(event) => {
            event.preventDefault();
            void send(event.currentTarget);
          }}
        >
          <LanguageField
            // Read once, as the field holds its own value from then on.
            defaultValue={pageInterviewLocale(i18n.locale)}
            onValueChange={(locale) => {
              // The page speaks it too, from here on.
              void changeLanguage(locale);
            }}
          />
          {persona === undefined ? null : <AssignedRole persona={persona} />}
          {persona === undefined && personas.length > 0 ? (
            <RoleChoice role={shown} onRole={setRole} />
          ) : null}
          {persona === undefined && shown === "self" ? <SelfFields /> : null}
          {persona === undefined && shown === "persona" ? (
            <PersonaField
              key={listed}
              personas={personas}
              description={t`You’ll read their background and facts after you agree to take part.`}
            />
          ) : null}
          {failure === null ? null : <TopError>{failure}</TopError>}
        </form>
        <Actions>
          {/* In the band, outside the form it sends. */}
          <Button disabled={busy} form={formId} size="lg" type="submit">
            {busy ? t`Saving your choice…` : t`Continue`}
          </Button>
          <DeleteInterview
            api={api}
            disabled={busy}
            onDeleted={() => {
              setDeleted(true);
            }}
          />
        </Actions>
      </Page>
    </Frame>
  );
};
