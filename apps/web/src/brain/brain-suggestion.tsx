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
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useChatRemovalRevision } from "../chat/chat-list.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { useTabShown } from "../use-tab-shown.ts";

type Suggestion =
  | { key: string; routine?: never }
  | { key: string; routine: string; name: string };
interface Surface {
  userId: string;
  chatId?: string;
}

const day = 24 * 60 * 60 * 1000;

// Keep only opaque receipts on this browser. Never persist a chat id,
// draft, routine or title. A local hide has no effect on anyone's review.
const SuggestionRow = ({ userId, chatId }: Surface) => {
  const { t } = useLingui();
  const core = useCore();
  const [shown, setShown] = useState<Suggestion>();
  useEffect(() => {
    const left = new AbortController();
    const read = async () => {
      const checked = `grasp.home.opportunities:${userId}`;
      try {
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
              const { highlight } = await session.opportunities.discovery();
              return highlight;
            }
            const key = await session.skills.suggestedSkill(chatId);
            return key === null ? null : { key };
          },
          left.signal
        );
        if (left.signal.aborted || loaded.state !== "ready") {
          return;
        }
        if (chatId === undefined) {
          localStorage.setItem(checked, String(Date.now()));
        }
        const suggestion = loaded.data;
        if (suggestion === null) {
          return;
        }
        const receipt = `grasp.brain.shown:${userId}:${suggestion.key}`;
        if (localStorage.getItem(receipt) === null) {
          localStorage.setItem(receipt, "1");
          setShown(suggestion);
        }
      } catch {
        // With storage blocked, stay quiet instead of asking repeatedly.
      }
    };
    void read();
    return () => {
      left.abort();
    };
  }, [core, userId, chatId]);
  if (shown === undefined) {
    return null;
  }
  const name = shown.routine === undefined ? undefined : shown.name;
  return (
    <Item size="xs">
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
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={t`Hide this suggestion`}
          onClick={() => {
            setShown(undefined);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </ItemActions>
    </Item>
  );
};

export const ChatSkillSuggestion = ({ userId, chatId }: Required<Surface>) => {
  const removals = useChatRemovalRevision();
  return useTabShown() ? (
    <SuggestionRow
      key={JSON.stringify([userId, chatId, removals])}
      userId={userId}
      chatId={chatId}
    />
  ) : null;
};

export const HomeOpportunity = ({ identity }: { identity: Identity }) =>
  useTabShown() && isAdmin(identity.role) && !identity.staff ? (
    <SuggestionRow key={identity.userId} userId={identity.userId} />
  ) : null;
