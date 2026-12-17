import type { ReplyBriefEntry } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, ChevronUpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";

import type { Session } from "../core.ts";
import { formatDateTime } from "../format.ts";
import { useCore } from "../use-core.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";
import { cardStyles } from "./home-card-styles.ts";

const styles = stylex.create({
  disclosure: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
    marginInlineStart: `calc(-1 * ${space["2"]})`,
    paddingBlockStart: space["1"],
  },
  message: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
    paddingBlock: space["3"],
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  earlier: { marginBlockStart: space["3"], width: "100%" },
});

// Home cites synced messages newest first. Pin the latest to the version
// behind the draft. Earlier messages have only a source key. Core checks
// read access on each call. Render source text verbatim, never as HTML.
const readThread = async (session: Session, entry: ReplyBriefEntry) =>
  await Promise.all(
    entry.cites.map(async ({ key }, index) => {
      const source = {
        producer: "sync" as const,
        id: key.slice("sync:".length),
      };
      let version: number | undefined = entry.version;
      if (index > 0) {
        const history = await session.brainSources.versions(source);
        version = history.versions[0]?.version;
      }
      if (version === undefined) {
        return null;
      }
      const message = await session.brainSources.read(source, version);
      return message?.text ?? null;
    })
  );

const OriginalMessages = ({ entry }: { entry: ReplyBriefEntry }) => {
  const { t } = useLingui();
  const core = useCore();
  const [messages, setMessages] = useState<readonly (string | null)[]>();
  useEffect(() => {
    let left = false;
    const load = async () => {
      const result = await core
        .withSession(async (session) => await readThread(session, entry))
        .catch(() => []);
      if (!left) {
        setMessages(result);
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [core, entry]);
  const latest = messages?.[0] ?? entry.snippet;
  return (
    <div {...stylex.props(styles.message)} aria-busy={messages === undefined}>
      <Text size="xs" color="muted">
        {formatDateTime(entry.latestAt)}
      </Text>
      {latest !== null && <Text size="sm">{latest}</Text>}
      {messages?.slice(1).map(
        (text, index) =>
          text !== null && (
            <Text
              key={entry.cites[index + 1]?.key}
              size="sm"
              style={styles.earlier}
            >
              {text}
            </Text>
          )
      )}
      {messages === undefined ? (
        <Text size="sm" color="muted">{t`Loading messages…`}</Text>
      ) : null}
      {messages !== undefined &&
        messages.filter(Boolean).length < entry.messages && (
          <Text
            size="sm"
            color="muted"
          >{t`Some messages are only available in your mailbox.`}</Text>
        )}
    </div>
  );
};

export const MailDetails = ({ entry }: { entry: ReplyBriefEntry }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const id = useId();
  const count = entry.messages;
  const google =
    entry.mailUrl !== null &&
    new URL(entry.mailUrl).hostname === "mail.google.com";
  return (
    <div>
      {(entry.summary !== null || entry.subject !== null) && (
        <Text size="sm">{entry.summary ?? entry.text}</Text>
      )}
      <div {...stylex.props(styles.disclosure)}>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {t`Original email`}
          <Icon icon={open ? ChevronUpIcon : ChevronDownIcon} />
        </Button>
        {entry.mailUrl !== null && (
          <Text size="xs" color="muted">
            <Link external href={entry.mailUrl}>
              {google ? t`Open in Gmail` : t`Open in Outlook`}
            </Link>
          </Text>
        )}
      </div>
      <CollapsibleSection open={open}>
        <div id={id} {...stylex.props(cardStyles.under)}>
          {count > 1 && (
            <Text size="xs" color="muted">
              {plural(count, { one: "# message", other: "# messages" })}
            </Text>
          )}
          <OriginalMessages
            key={`${entry.cites[0]?.key ?? ""}:${entry.version}`}
            entry={entry}
          />
        </div>
      </CollapsibleSection>
    </div>
  );
};
