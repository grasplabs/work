import type { ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { BrainIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useId } from "react";

import { briefOf, titleOf } from "../brain/opportunity-drafts.ts";
import { changeThenRefresh } from "../change-then-refresh.ts";
import { useGoToChat } from "../chat/chat-link.ts";
import { Composer } from "../chat/composer.tsx";
import { useGlobalChat } from "../chat/global-chat.tsx";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "../chat/models-unavailable.tsx";
import { useAsk } from "../chat/use-ask.ts";
import { useCoreAction } from "../use-core-action.ts";
import { hoursOf } from "./brain-first.ts";
import { starterIdeas } from "./examples.ts";
import { StartColumn, StartRows } from "./start-rows.tsx";
import type { StartRow } from "./start-rows.tsx";

// What the Apps and Workflows pages show who builds while they are empty
// (start-rows.tsx): one line, Make something's box to describe one in,
// and under it a few rows to start from. Sending from the box, or picking
// a row, asks at once in a new chat made to make `kind` (`ChatMake`), the
// same chat Make something starts (chat/chat-start.tsx), which opens over
// the page. For an admin, the first row is the largest routine the Brain
// found for it (brain-first.ts): its name and its hours a week, marked
// with the Brain's icon; picking it asks with its brief (what Brain ›
// Opportunities drafts from, systems to connect first included), and its
// X puts it aside for every admin until its evidence changes, as Brain ›
// Opportunities' Not now does. The rest are three ideas (examples.ts).

// The box across the column, so the rows' ends meet its own (start-rows.tsx).
const styles = stylex.create({ box: { maxWidth: "100%" } });

/** The way to make one, as the page's main action. */
export const MakeLink = ({ kind }: { kind: ChatPlanKind }) => (
  <Button asChild>
    <Link search={{ make: kind }} to="/">
      <Icon icon={PlusIcon} />
      {kind === "app" ? (
        <Trans>Build new app</Trans>
      ) : (
        <Trans>Describe a workflow</Trans>
      )}
    </Link>
  </Button>
);

/** A routine's row words: its name, and its hours a week where known. */
const useFindingWords = (): ((opportunity: Opportunity) => string) => {
  const { t, i18n } = useLingui();
  return (opportunity) => {
    const name = titleOf(opportunity, i18n.locale);
    const hours = hoursOf(opportunity.hoursPerWeek);
    if (hours === undefined) {
      return name;
    }
    if (hours === "under") {
      return t`${name}, under an hour a week`;
    }
    return t`${plural(hours, {
      one: `${name}, about # hour a week`,
      other: `${name}, about # hours a week`,
    })}`;
  };
};

/**
 * The empty page's start for who builds `kind`: the box, and rows from
 * `findings` (the Brain's routines, the largest first) and the ideas.
 */
export const MakeStart = ({
  kind,
  findings,
}: {
  kind: ChatPlanKind;
  findings: readonly Opportunity[];
}) => {
  const { t, i18n } = useLingui();
  const id = useId();
  const router = useRouter();
  const goToChat = useGoToChat();
  const { offered, modelsUnavailable, retry } = useGlobalChat();
  const unavailable = unavailableText(modelsUnavailable);
  const { composer, ask } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      onChat: (chatId) => {
        goToChat(chatId);
      },
      make: { kind },
      draft: `make.${kind}`,
    }
  );
  const putAside = useCoreAction();
  const findingWords = useFindingWords();
  const [first] = findings;
  const askFor = (question: string): void => {
    void ask(question);
  };
  const found: StartRow[] =
    first === undefined
      ? []
      : [
          {
            key: `finding.${first.routine}`,
            icon: BrainIcon,
            words: findingWords(first),
            more: t`Found in how your company works`,
            onPick: () => {
              askFor(briefOf(first, kind, i18n));
            },
            dismiss: {
              label: t({
                message: "Not now",
                context:
                  "puts an opportunity aside for every admin until its evidence changes",
              }),
              busy: putAside.busy,
              onDismiss: () => {
                const { routine, evidence } = first;
                void putAside.run(
                  async (session) => {
                    await changeThenRefresh(
                      async () => {
                        await session.opportunities.dismiss({
                          routine,
                          evidence,
                        });
                      },
                      async () => {
                        await router.invalidate({ sync: true });
                      }
                    );
                  },
                  (reason) => {
                    toast.error(reason);
                  }
                );
              },
            },
          },
        ];
  const ideas: StartRow[] = starterIdeas[kind].map((idea) => ({
    key: idea.process,
    icon: idea.icon,
    words: i18n._(idea.title),
    onPick: () => {
      askFor(i18n._(idea.idea));
    },
  }));
  return (
    <StartColumn
      id={id}
      line={
        kind === "app" ? (
          <Trans>Build your first App</Trans>
        ) : (
          <Trans>Let routine work run itself</Trans>
        )
      }
    >
      <Composer
        compact
        style={styles.box}
        placeholder={
          kind === "app" ? t`Describe an App` : t`Describe a workflow`
        }
        {...(unavailable === undefined ? {} : { unavailable })}
        {...composer}
      />
      <ModelsUnavailableNotice onRetry={retry} why={modelsUnavailable} />
      <StartRows
        busy={composer.busy}
        label={t`Ways to start`}
        rows={[...found, ...ideas]}
      />
    </StartColumn>
  );
};
