import type { Card, Input } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Label } from "@grasp-os/ui/components/label";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { failureText } from "../error-words.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { styles as s } from "./styles.ts";

const channelName = "grasp-teammates";
const tabId = crypto.randomUUID();
export const useDeskSync = () => {
  const router = useRouter();
  useEffect(() => {
    const channel = new BroadcastChannel(channelName);
    const read = () => {
      frameChanged();
      void router.invalidate();
    };
    channel.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (event.data !== tabId) {
        read();
      }
    });
    window.addEventListener("focus", read);
    window.addEventListener("online", read);
    const timer = window.setInterval(read, 60_000);
    return () => {
      channel.close();
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener("online", read);
    };
  }, [router]);
};
export const useRefreshDesk = () => {
  const router = useRouter();
  return async (_id: string) => {
    const channel = new BroadcastChannel(channelName);
    const broadcast = channel.postMessage.bind(channel);
    broadcast(tabId);
    channel.close();
    frameChanged();
    await router.invalidate({ sync: true });
  };
};
const Editor = ({
  card,
  refresh,
}: {
  card: Card;
  refresh: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const [body, setBody] = useState(card.body ?? "");
  const [copied, setCopied] = useState(false);
  const { run, busy, failure } = useCoreAction();
  const { teammateId, generation, draftId, revision } = card;
  const key = { teammateId, generation, draftId, revision };
  const warnings = {
    outside: t`Outside your company`,
    internal: t`Internal`,
    changed: t`The details changed. Redraft before continuing.`,
    file: t`A file couldn’t be read.`,
    missing: t`Missing information`,
    conflict: t`Sources disagree`,
    availability: t`Availability couldn’t be confirmed`,
  };
  return (
    <article {...stylex.props(s.stack)}>
      <strong {...stylex.props(s.title)}>{card.subject}</strong>
      <div>
        <Trans>To</Trans> {card.to ?? t`Former member`}
      </div>
      {card.reasons.map((reason) => (
        <div key={reason} {...stylex.props(s.hint)}>
          {warnings[reason]}
        </div>
      ))}
      <p {...stylex.props(s.body)}>{card.task || t`Former member`}</p>
      {card.sources.map((source) => (
        <details key={source.index}>
          <summary>
            {source.cited ? t`Cited source` : t`Source`} {source.index}
          </summary>
          <p {...stylex.props(s.body)}>{source.excerpt}</p>
        </details>
      ))}
      {card.failure === null ? null : (
        <p role="alert">
          <Trans>Couldn’t write a draft. Try again.</Trans>
        </p>
      )}
      {card.state === "writing" ? (
        <output>
          <Trans>Writing a draft…</Trans>
        </output>
      ) : null}
      {card.missing}
      {card.noReplyReason}
      {card.body === null ? null : (
        <Label style={s.field}>
          <Trans>Draft</Trans>
          <Textarea
            disabled={!card.actions.includes("copyDraft") || busy}
            onChange={(event) => {
              setBody(event.target.value);
              setCopied(false);
            }}
            rows={8}
            value={body}
          />
        </Label>
      )}
      {card.block ? <p {...stylex.props(s.body)}>{card.block}</p> : null}
      <div {...stylex.props(s.row, s.sticky)}>
        {card.actions.includes("copyDraft") ? (
          <Button
            disabled={busy || !body.trim()}
            onClick={() => {
              void run(async (session) => {
                const text = await session.teammates.copyDraft({
                  ...key,
                  body,
                });
                await navigator.clipboard.writeText(text);
                setCopied(true);
              });
            }}
          >
            <Trans>Copy draft</Trans>
          </Button>
        ) : null}
        {card.actions.includes("redraft") ? (
          <Button
            disabled={busy}
            onClick={() => {
              void run(async (session) => {
                await session.teammates.redraft(key);
                await refresh();
              });
            }}
            variant="outline"
          >
            <Trans>Redraft</Trans>
          </Button>
        ) : null}
        {card.actions.includes("dismissDraft") ? (
          <Button
            disabled={busy}
            onClick={() => {
              void run(async (session) => {
                await session.teammates.dismissDraft(key);
                await refresh();
              });
            }}
            variant="ghost"
          >
            <Trans>Dismiss</Trans>
          </Button>
        ) : null}
      </div>
      <output>{failure ?? (copied ? t`Copied to clipboard` : "")}</output>
    </article>
  );
};
export const DraftReview = ({ item }: { item: Input<"draft"> }) => {
  const { teammateId, generation, draftId } = item;
  const core = useCore();
  const refresh = useRefreshDesk();
  const [card, setCard] = useState<Card>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const delay = card?.state === "writing" ? 5000 : 60_000;
  useEffect(() => {
    let serial = version;
    const channel = new BroadcastChannel(channelName);
    const read = async () => {
      serial += 1;
      const current = serial;
      try {
        const value = await core.withSession(
          async (session) =>
            await session.teammates.draft({ teammateId, generation, draftId })
        );
        if (current === serial) {
          setCard(value);
          setError(undefined);
        }
      } catch (error_) {
        if (current === serial) {
          setCard(undefined);
          setError(failureText(error_));
        }
      }
    };
    const load = () => {
      void read();
    };
    load();
    const timer = window.setInterval(load, delay);
    window.addEventListener("focus", load);
    window.addEventListener("online", load);
    channel.addEventListener("message", load);
    return () => {
      serial += 1;
      window.clearInterval(timer);
      channel.close();
      window.removeEventListener("focus", load);
      window.removeEventListener("online", load);
    };
  }, [core, teammateId, generation, draftId, delay, version]);
  if (error !== undefined) {
    return (
      <div role="alert">
        {error}
        <Button
          onClick={() => {
            setVersion(version + 1);
          }}
          variant="outline"
        >
          <Trans>Try again</Trans>
        </Button>
      </div>
    );
  }
  if (!card || card.draftId !== draftId || card.generation !== generation) {
    return <LoadingLines />;
  }
  return (
    <Editor
      card={card}
      key={`${draftId}-${card.revision}`}
      refresh={async () => {
        setVersion(version + 1);
        await refresh(teammateId);
      }}
    />
  );
};
