import type { PersonaOption } from "@grasp-os/shared/interview-lab";
import { interviewLocales } from "@grasp-os/shared/onboarding";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Link } from "@grasp-os/ui/components/link";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { ErrorText } from "../../web/src/error-text.tsx";
import { localeNames } from "../../web/src/i18n.ts";
import { Choice } from "./choice.tsx";
import { enrollmentOf } from "./enrollment.ts";
import type { Role } from "./enrollment.ts";
import { enroll } from "./transport.ts";
import type { Enrolled } from "./transport.ts";
import { loadTurnstile } from "./turnstile.ts";
import type { Turnstile } from "./turnstile.ts";

// Signing up for the interview with an email address: whom the participant
// talks about (their own work, or a fictional person's), then Turnstile's
// check, then the Worker emails a private link. Its answer is the same for
// every address, so the page never says whether one was known.

const styles = stylex.create({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
    maxWidth: "36rem",
  },
  pair: {
    display: "grid",
    gridTemplateColumns: { default: "1fr", [media.sm]: "1fr 1fr" },
    gap: space["4"],
  },
  fields: { display: "flex", flexDirection: "column", gap: space["4"] },
  // Turnstile's own box: its widget fills the width, at least 300px.
  check: { minHeight: "65px" },
  done: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["4"],
    maxWidth: "36rem",
  },
});

const refusals: Record<Exclude<Enrolled, "sent">, MessageDescriptor> = {
  invalid: msg`Check your email address and the fields above, then try again.`,
  refused: msg`The check that you’re a person didn’t pass. Try again.`,
  busy: msg`Too many sign-ups right now. Try again later.`,
  closed: msg`Sign-ups are paused right now. Try again later.`,
  offline: msg`Your sign-up didn’t reach Grasp Research. Check your connection and try again.`,
};

/** Turnstile's widget in its box, handing on each new token; `null` when none holds. */
const useTurnstile = (
  siteKey: string,
  onToken: (token: string | null) => void
) => {
  const { i18n } = useLingui();
  const box = useRef<HTMLDivElement>(null);
  const [api, setApi] = useState<{ turnstile: Turnstile; widget: string }>();
  const [failed, setFailed] = useState(false);
  const { locale } = i18n;
  useEffect(() => {
    let current = true;
    let shown: { turnstile: Turnstile; widget: string } | undefined;
    const show = async () => {
      try {
        const turnstile = await loadTurnstile();
        if (!current || box.current === null) {
          return;
        }
        const widget = turnstile.render(box.current, {
          sitekey: siteKey,
          action: "enroll",
          language: locale,
          theme: "auto",
          size: "flexible",
          callback: (token) => {
            onToken(token);
          },
          "expired-callback": () => {
            onToken(null);
          },
          "error-callback": () => {
            onToken(null);
          },
        });
        shown = { turnstile, widget };
        setApi(shown);
      } catch {
        if (current) {
          setFailed(true);
        }
      }
    };
    // After a failure, shown again once they ask to try again (`retry`).
    if (!failed) {
      void show();
    }
    return () => {
      current = false;
      if (shown !== undefined) {
        shown.turnstile.remove(shown.widget);
      }
    };
  }, [siteKey, locale, onToken, failed]);
  return {
    box,
    failed,
    retry: () => {
      setFailed(false);
    },
    reset: () => {
      onToken(null);
      if (api !== undefined) {
        api.turnstile.reset(api.widget);
      }
    },
  };
};

/** Someone's own profile, as Stephen reads it: their name, and what they talk about. */
export const SelfFields = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.fields)}>
      <Field name="name">
        <FieldLabel>{t`Your name`}</FieldLabel>
        <Input autoComplete="name" maxLength={80} pattern=".*\S.*" required />
        <FieldDescription>
          {t`Stephen uses it to address you. A first name is enough.`}
        </FieldDescription>
      </Field>
      <div {...stylex.props(styles.pair)}>
        <Field name="title">
          <FieldLabel>{t`Job title (optional)`}</FieldLabel>
          <Input autoComplete="organization-title" maxLength={80} />
        </Field>
        <Field name="team">
          <FieldLabel>{t`Team (optional)`}</FieldLabel>
          <Input maxLength={80} />
        </Field>
      </div>
      <Field name="company">
        <FieldLabel>{t`Company (optional)`}</FieldLabel>
        <Input autoComplete="organization" maxLength={80} />
      </Field>
      <Field name="kind">
        <FieldLabel>{t`What to talk about`}</FieldLabel>
        <Choice
          label={t`What to talk about`}
          items={[
            { value: "own", label: t`My own work` },
            { value: "lead", label: t`The work of a team I lead` },
          ]}
          defaultValue="own"
        />
      </Field>
    </div>
  );
};

/** The fictional person to play, found by name; the first is chosen at first. */
export const PersonaField = ({
  personas,
  description,
}: {
  personas: PersonaOption[];
  /** When they get the person's background and facts. */
  description: string;
}) => {
  const { t } = useLingui();
  return (
    <Field>
      <FieldLabel>{t`Fictional person`}</FieldLabel>
      <Combobox
        name="personaId"
        required
        placeholder={t`Search fictional people`}
        triggerLabel={t`Show the fictional people`}
        items={personas.map((persona) => ({
          value: persona.id,
          label: persona.name,
          description: [persona.title, persona.company]
            .filter((part) => part !== "")
            .join(" · "),
        }))}
        defaultValue={personas[0]?.id ?? null}
      />
      <FieldDescription>{description}</FieldDescription>
    </Field>
  );
};

/**
 * The language Stephen speaks: at first the page's. `onValueChange` hears
 * each new one as it is picked.
 */
export const LanguageField = ({
  defaultValue,
  onValueChange,
}: {
  defaultValue: InterviewLocale;
  onValueChange?: (locale: InterviewLocale) => void;
}) => {
  const { t } = useLingui();
  return (
    <Field name="locale">
      <FieldLabel>{t`Interview language`}</FieldLabel>
      <Choice
        label={t`Interview language`}
        items={interviewLocales.map((locale) => ({
          value: locale,
          label: localeNames[locale],
        }))}
        defaultValue={defaultValue}
        onValueChange={(value) => {
          const locale = interviewLocales.find((option) => option === value);
          if (locale !== undefined) {
            onValueChange?.(locale);
          }
        }}
      />
    </Field>
  );
};

/** The page's language, as an interview language: English for any other. */
export const pageInterviewLocale = (pageLocale: string): InterviewLocale =>
  interviewLocales.find((locale) => locale === pageLocale) ?? "en";

/** Whom the participant will be; asked only while there are fictional people to play. */
export const RoleChoice = ({
  role,
  onRole,
}: {
  role: Role;
  onRole: (role: Role) => void;
}) => {
  const { t } = useLingui();
  const choices: { value: Role; label: string; description: string }[] = [
    {
      value: "self",
      label: t`Myself`,
      description: t`Talk about your real work. Share only what you’re comfortable with.`,
    },
    {
      value: "random",
      label: t`A fictional person, chosen for me`,
      description: t`Play someone whose work and facts you’re given. Nothing of your own is asked.`,
    },
    {
      value: "persona",
      label: t`A fictional person I choose`,
      description: t`Pick whom to play from the list.`,
    },
  ];
  return (
    <Field>
      <FieldLabel>{t`Who will you be in the interview?`}</FieldLabel>
      <RadioGroup
        value={role}
        onValueChange={(value) => {
          const chosen = choices.find((choice) => choice.value === value);
          if (chosen !== undefined) {
            onRole(chosen.value);
          }
        }}
      >
        {choices.map((choice) => (
          <Field key={choice.value} orientation="horizontal">
            <RadioGroupItem value={choice.value} />
            <FieldContent>
              <FieldLabel>{choice.label}</FieldLabel>
              <FieldDescription>{choice.description}</FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </Field>
  );
};

const Sent = ({
  email,
  onAgain,
  labInviteDays,
}: {
  labInviteDays: number;
  email: string;
  onAgain: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.done)} aria-live="polite">
      <Alert variant="success">
        <AlertTitle>{t`Check your inbox`}</AlertTitle>
        <AlertDescription>
          {plural(labInviteDays, {
            one: `If ${email} can take part, a private link is on its way. It works for # day. Look in your spam folder if it doesn’t arrive within a few minutes.`,
            other: `If ${email} can take part, a private link is on its way. It works for # days. Look in your spam folder if it doesn’t arrive within a few minutes.`,
          })}
        </AlertDescription>
      </Alert>
      <Text>
        {t`Open the link on the phone or computer you’ll talk on. Keep it to yourself: it opens your interview.`}
      </Text>
      <Button variant="outline" onClick={onAgain}>
        {t`Sign up again`}
      </Button>
    </div>
  );
};

/** The form, with its own Turnstile widget: shown anew for each sign-up. */
const SignUp = ({
  siteKey,
  personas,
  onSent,
}: {
  siteKey: string;
  personas: PersonaOption[];
  onSent: (email: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const [role, setRole] = useState<Role>("self");
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { box, failed, retry, reset } = useTurnstile(siteKey, setToken);
  const submit = async (form: HTMLFormElement) => {
    if (token === null) {
      setFailure(t`Wait for the check that you’re a person to finish.`);
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const input = enrollmentOf(new FormData(form), role, token);
    const outcome = await enroll(input);
    // Each token works once, whatever the answer.
    reset();
    setBusy(false);
    if (outcome === "sent") {
      onSent(input.email);
    } else {
      setFailure(i18n._(refusals[outcome]));
    }
  };
  return (
    <form
      {...stylex.props(styles.form)}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      {personas.length > 0 ? <RoleChoice role={role} onRole={setRole} /> : null}
      {role === "self" ? <SelfFields /> : null}
      {role === "persona" ? (
        <PersonaField
          personas={personas}
          description={t`You get their background and facts once you open your link.`}
        />
      ) : null}
      <div {...stylex.props(styles.pair)}>
        <Field name="email">
          <FieldLabel>{t`Your email address`}</FieldLabel>
          <Input autoComplete="email" maxLength={254} required type="email" />
        </Field>
        <LanguageField defaultValue={pageInterviewLocale(i18n.locale)} />
      </div>
      {/* Privacy opens in a tab of its own: reading it keeps what they typed here. */}
      <Text size="sm" color="muted">
        <Trans>
          Grasp Research uses your address to send your link through Cloudflare
          and deletes it within 30 days. When you open the link, you decide
          whether to take part. To take part, you must agree that Grasp records
          both voices and may later use the audio to train and improve Stephen,
          our AI interviewer. You can stop future training later from your
          private link. Read more about{" "}
          <Link
            href="/privacy"
            rel="noopener noreferrer"
            target="_blank"
            variant="underline"
          >
            privacy
          </Link>
          .
        </Trans>
      </Text>
      <div ref={box} {...stylex.props(styles.check)} />
      {failed ? (
        <>
          <ErrorText>
            {t`The check that you’re a person couldn’t load. Turn off anything that blocks it, or try another browser.`}
          </ErrorText>
          <Button onClick={retry} type="button" variant="outline">
            {t`Try again`}
          </Button>
        </>
      ) : null}
      <ErrorText>{failure}</ErrorText>
      <Button disabled={busy} size="lg" type="submit">
        {busy ? t`Sending your link…` : t`Email me my link`}
      </Button>
    </form>
  );
};

export const Enroll = ({
  inviteDays,
  siteKey,
  personas,
}: {
  inviteDays: number;
  siteKey: string;
  personas: PersonaOption[];
}) => {
  const [sentTo, setSentTo] = useState<string | null>(null);
  return sentTo === null ? (
    <SignUp siteKey={siteKey} personas={personas} onSent={setSentTo} />
  ) : (
    <Sent
      labInviteDays={inviteDays}
      email={sentTo}
      onAgain={() => {
        setSentTo(null);
      }}
    />
  );
};
