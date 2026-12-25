import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { chatNames } from "../chat/chat-details.ts";
import type { ChatApp } from "../chat/chat-details.ts";
import { canBeAsked } from "../chat/chat-soul.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { codeText } from "../error-words.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import { useMailboxes } from "./mailboxes.ts";
import type { Line } from "./plain-parts.tsx";

// The apps a Soul can use for the person who looks at it: their own mail and
// calendar, for what its job is, and what they connected, in their chats.

/** One of them, with what draws it. */
export interface App {
  id: string;
  name: string;
  logo: string | null;
}

/** Their mail before it is known whose it is: both stand there. */
export const either = "mail";

const styles = stylex.create({
  // As wide as one app's mark.
  either: {
    display: "grid",
    justifyItems: "center",
    rowGap: space["1"],
    width: "2.5rem",
  },
});

export type AppLine = Line & { app: App };

type Suite = "google" | "microsoft";
const isSuite = (provider: string): provider is Suite =>
  provider === "google" || provider === "microsoft";
const mailOf = { google: "gmail", microsoft: "outlook" } as const;
const calendarOf = { google: "google-calendar", microsoft: "outlook" } as const;

/** The line of the mail in a suite, under the name people know it by. */
const inMail = (suite: Suite, page: string | undefined) => {
  const id = mailOf[suite];
  const name = id === "gmail" ? "Gmail" : "Outlook";
  return { id: "mail", name, leads: page, app: { id, name, logo: null } };
};

/** The way to connect what isn't yet. */
const Connect = ({ label }: { label: string }) => (
  <Button asChild size="sm" variant="outline">
    <Link aria-label={label} to="/connectors">
      <Trans>Connect</Trans>
    </Link>
  </Button>
);

/** The line of the person's own mail; none while it can't be read. */
const useMail = (
  teammate: Profile,
  askable: boolean,
  sources: readonly ChatApp[]
): { suite: Suite | undefined; mail: AppLine | undefined } => {
  const { t } = useLingui();
  const { name, rights } = teammate;
  const { mailboxes, without } = useMailboxes(
    teammate,
    askable && rights.includes("mailboxes")
  );
  const [mailbox] = mailboxes;
  // Where their mail is, also while it may not send.
  const suite =
    mailbox?.provider ?? sources.map(({ provider }) => provider).find(isSuite);
  const page = sources.find(({ provider }) => provider === suite)?.key;
  if (mailbox !== undefined) {
    const { from, provider } = mailbox;
    const about = t`Sends a reply from ${from}, once you press Send.`;
    return { suite, mail: { ...inMail(provider, page), about } };
  }
  if (without !== "none" && without !== "off") {
    return { suite, mail: undefined };
  }
  const off = without === "off" ? codeText("home.sending_off", "") : undefined;
  if (suite !== undefined) {
    const about = `${t`${name} can look things up here in a chat with you.`} ${
      off ?? ""
    }`.trim();
    return { suite, mail: { ...inMail(suite, page), about } };
  }
  return {
    suite,
    mail: {
      id: "mail",
      name: t`Gmail or Outlook`,
      // Nothing to connect it for while the company sends nothing.
      ...(off === undefined
        ? {
            about: t`Sends a reply from your own mailbox, once you press Send.`,
            end: <Connect label={t`Connect your mail`} />,
          }
        : { about: off }),
      app: { id: either, name: t`Mail`, logo: null },
    },
  };
};

export const useApps = (
  teammate: Profile,
  /** Opens where its calendars are chosen. */
  onCalendars: () => void
): readonly AppLine[] => {
  const { t } = useLingui();
  const { name, rights, starter, calendar } = teammate;
  const askable = canBeAsked(teammate);
  const { value: names } = useFrameRead(chatNames);
  const sources =
    rights.includes("assign") && names?.state === "ready"
      ? names.data.chatApps
      : [];
  const { suite, mail } = useMail(teammate, askable, sources);
  if (!askable) {
    return [];
  }
  const lines: AppLine[] = mail === undefined ? [] : [mail];
  if (starter === "demos" && calendar !== null) {
    const id = suite === undefined ? ("calendar" as const) : calendarOf[suite];
    lines.push({
      id: "calendar",
      name: id === "google-calendar" ? "Google Calendar" : t`Your calendar`,
      about: t`Sees when you are free or busy, and never what a meeting is about.`,
      ...(calendar === "active"
        ? {}
        : {
            end: (
              <Button onClick={onCalendars} size="sm" variant="outline">
                <Trans>Choose a calendar</Trans>
              </Button>
            ),
          }),
      app: { id, name: t`Calendar`, logo: null },
    });
  }
  for (const { name: called, provider, logo, key } of sources) {
    // Their mail stands there already.
    if (provider === suite && mail !== undefined) {
      continue;
    }
    lines.push({
      id: provider,
      name: called,
      leads: key,
      about: t`${name} can use it in a chat with you, as far as its settings allow.`,
      app: { id: provider, name: called, logo },
    });
  }
  return lines.map((line) => ({
    ...line,
    mark:
      line.app.id === either ? (
        <span {...stylex.props(styles.either)}>
          <ProviderMark id="gmail" logo={null} name="Gmail" size="xs" />
          <ProviderMark id="outlook" logo={null} name="Outlook" size="xs" />
        </span>
      ) : (
        <ProviderMark {...line.app} size="default" />
      ),
  }));
};
