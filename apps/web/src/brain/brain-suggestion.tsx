import type { OpportunityHighlight } from "@grasp-os/shared/opportunities";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, useRef } from "react";
import type { RefObject } from "react";

import { useChatRemovalRevision } from "../chat/list/chat-list.ts";
import { takesPointer } from "../chat/over-log.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { useTabShown } from "../hooks/use-tab-shown.ts";
import { titleOf } from "./opportunity-drafts.ts";

type Suggestion = { key: string; routine?: never } | OpportunityHighlight;
interface Surface {
  userId: string;
  chatId?: string;
  onHide: () => void;
}

const OpportunityReason = ({
  reason,
}: Pick<OpportunityHighlight, "reason">) => {
  if (reason === "repeated") {
    return (
      <Trans>
        At least five teammates completed this sequence more than once.
      </Trans>
    );
  }
  if (reason === "shared-system") {
    return (
      <Trans>
        The team’s interviews and activity have at least one system in common.
      </Trans>
    );
  }
  const hours = Math.round(reason.hoursPerWeek);
  return (
    <Plural
      value={hours}
      one="The team spends an estimated # hour a week on this."
      other="The team spends an estimated # hours a week on this."
    />
  );
};

const day = 24 * 60 * 60 * 1000;
const receiptOf = (userId: string, key: string) =>
  `grasp.brain.shown:${userId}:${key}`;

const styles = stylex.create({
  // In a chat it floats over the thread, as wide as the box under it: Item
  // defaults to width 100%, which would add onto the side margins and run
  // past the edge on phones.
  overBox: {
    width: "auto",
    marginInline: { default: space["4"], [media.maxSm]: space["3"] },
  },
});

// Keep only opaque receipts on this browser. Never persist a chat id,
// draft, routine or title. A local hide has no effect on anyone's review.
const SuggestionRow = ({
  userId,
  chatId,
  unreadRef,
  onHide,
}: Surface & { unreadRef?: RefObject<string | undefined> }) => {
  const visible = useTabShown();
  const { t, i18n } = useLingui();
  const core = useCore();
  const [shown, setShown] = useState<Suggestion>();
  useEffect(() => {
    const left = new AbortController();
    const read = async () => {
      const checked = `grasp.home.opportunities:${userId}`;
      try {
        // Avoid reading private proposals if this browser blocks receipts.
        if (chatId !== undefined) {
          localStorage.getItem("grasp.brain.shown");
        }
        // Home is visited frequently. Even an empty ranking need only
        // be checked once a day. Brain itself always reads live.
        if (
          chatId === undefined &&
          Date.now() - Number(localStorage.getItem(checked)) < day
        ) {
          return;
        }
        const loaded = await loadFromCore<Suggestion | null>(
          core,
          async (session) => {
            if (chatId === undefined) {
              const { highlight } =
                await session.opportunities.discovery("highlight");
              return highlight;
            }
            const key = await session.skills.suggestedSkill(chatId);
            return key === null ? null : { key };
          },
          left.signal
        );
        if (left.signal.aborted) {
          return;
        }
        // A tab can outlive Home's daily snapshot.
        setShown(undefined);
        if (loaded.state !== "ready") {
          return;
        }
        if (chatId === undefined) {
          localStorage.setItem(checked, String(Date.now()));
        }
        const suggestion = loaded.data;
        if (suggestion === null) {
          return;
        }
        const receipt = receiptOf(userId, suggestion.key);
        // An idle chat may remount after a reconnect, a turn or a tab
        // switch. Only restore this visit's prompt after a fresh check.
        const seen = localStorage.getItem(receipt);
        if (
          seen === null ||
          (seen === "shown" && unreadRef?.current === suggestion.key)
        ) {
          localStorage.setItem(receipt, "shown");
          if (unreadRef !== undefined) {
            unreadRef.current = suggestion.key;
          }
          setShown(suggestion);
        }
      } catch {
        // With storage blocked, stay quiet instead of asking repeatedly.
      }
    };
    if (visible) {
      void read();
    }
    return () => {
      left.abort();
    };
  }, [core, userId, chatId, unreadRef, visible]);
  useEffect(() => {
    const receipt = shown && receiptOf(userId, shown.key);
    const hiddenElsewhere = (event: StorageEvent) => {
      if (event.key === receipt && event.newValue === "hidden") {
        setShown(undefined);
      }
    };
    if (receipt !== undefined) {
      window.addEventListener("storage", hiddenElsewhere);
    }
    return () => {
      window.removeEventListener("storage", hiddenElsewhere);
    };
  }, [shown, userId]);
  if (shown === undefined) {
    return null;
  }
  const name =
    shown.routine === undefined ? undefined : titleOf(shown, i18n.locale);
  const row = (
    <Item
      size="xs"
      {...(chatId === undefined
        ? {}
        : { style: styles.overBox, variant: "outline" })}
    >
      <ItemContent>
        <ItemDescription>
          <TextLink asChild>
            {shown.routine === undefined ? (
              <Link
                preload={false}
                to="/brain/skills"
                search={{ proposal: shown.key }}
              >
                <Trans>
                  You’ve asked for these steps in three chats. Review a
                  suggested skill.
                </Trans>
              </Link>
            ) : (
              <Link
                preload={false}
                to="/brain/opportunities"
                search={{ opportunity: shown.routine }}
              >
                <Trans>See how to automate “{name}”</Trans>
              </Link>
            )}
          </TextLink>
        </ItemDescription>
        {shown.routine === undefined ? null : (
          <ItemDescription>
            <OpportunityReason reason={shown.reason} />
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={t`Hide this suggestion`}
          onClick={() => {
            try {
              localStorage.setItem(receiptOf(userId, shown.key), "hidden");
            } catch {
              // Storage can be withdrawn after the suggestion was shown.
            }
            if (unreadRef !== undefined) {
              unreadRef.current = undefined;
            }
            setShown(undefined);
            onHide();
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </ItemActions>
    </Item>
  );
  return chatId === undefined ? (
    row
  ) : (
    <div {...stylex.props(takesPointer)}>{row}</div>
  );
};

export const ChatSkillSuggestion = ({
  userId,
  chatId,
  idle,
  onHide,
}: Required<Surface> & { idle: boolean }) => {
  const unreadRef = useRef<string | undefined>(undefined);
  const removals = useChatRemovalRevision();
  return useTabShown() && idle ? (
    <SuggestionRow
      key={removals}
      userId={userId}
      chatId={chatId}
      unreadRef={unreadRef}
      onHide={onHide}
    />
  ) : null;
};

export const HomeOpportunity = ({
  identity,
  onHide,
}: {
  identity: Identity;
  onHide: () => void;
}) =>
  isAdmin(identity.role) && !identity.staff ? (
    <SuggestionRow
      key={identity.userId}
      userId={identity.userId}
      onHide={onHide}
    />
  ) : null;
