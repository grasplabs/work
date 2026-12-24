import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { chatNames } from "../chat/chat-details.ts";
import type { SourceName } from "../chat/sources.tsx";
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
type AppLine = Line & { app: App };

const mailOf = { google: "gmail", microsoft: "outlook" } as const;
const calendarOf = { google: "google-calendar", microsoft: "outlook" } as const;

/** The way to connect what isn't yet. */
const Connect = ({ label }: { label: string }) => (
  <Button asChild size="sm" variant="outline">
    <Link aria-label={label} to="/connectors">
      <Trans>Connect</Trans>
    </Link>
  </Button>
);

/** What the person connected, each app once, as their chats name it. */
const once = (sources: Iterable<SourceName>): SourceName[] => [
  ...new Map(
    [...sources].map((source) => [source.provider, source] as const)
  ).values(),
];

export const useApps = (
  teammate: Profile,
  /** Opens where its calendars are chosen. */
  onCalendars: () => void
): readonly AppLine[] => {
  const { t } = useLingui();
  const { name, rights, starter, calendar } = teammate;
  const { value: names } = useFrameRead(chatNames);
  const { mailboxes, without } = useMailboxes(
    teammate,
    rights.includes("mailboxes")
  );
  const lines: AppLine[] = [];
  const [mailbox] = mailboxes;
  const suite = mailbox?.provider;
  if (mailbox !== undefined) {
    const id = mailOf[mailbox.provider];
    lines.push({
      id: "mail",
      name: id === "gmail" ? "Gmail" : "Outlook",
      about: t`Sends a reply from ${mailbox.from}, once you press Send.`,
      app: { id, name: t`Mail`, logo: null },
    });
  } else if (without === "none") {
    lines.push({
      id: "mail",
      name: t`Your mail`,
      about: t`Sends a reply from your own mailbox, once you press Send.`,
      end: <Connect label={t`Connect your mail`} />,
      app: { id: "mail", name: t`Mail`, logo: null },
    });
  } else if (without === "off") {
    lines.push({
      id: "mail",
      name: t`Your mail`,
      about: codeText("home.sending_off", ""),
      app: { id: "mail", name: t`Mail`, logo: null },
    });
  }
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
  const sources =
    names?.state === "ready" ? once(names.data.sourceNames.values()) : [];
  for (const { name: called, provider, logo } of sources) {
    // Their mail stands there already.
    if (provider === suite) {
      continue;
    }
    lines.push({
      id: provider,
      name: called,
      about: t`${name} can look things up here in a chat with you.`,
      app: { id: provider, name: called, logo },
    });
  }
  return lines.map((line) => ({
    ...line,
    mark: <ProviderMark {...line.app} size="default" />,
  }));
};
