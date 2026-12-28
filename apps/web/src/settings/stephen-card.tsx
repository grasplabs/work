import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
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
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { setActiveChat } from "../chat/active-chat.ts";
import { openChat } from "../chat/chat-layout.ts";
import { readChoice, resolveChoice } from "../chat/composer/model-choice.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useSavedSwitch } from "../hooks/use-saved-switch.ts";
import { FactRow, NamedRows, SettingRow, SettingsCard } from "./section.tsx";
import { AudienceControl, audienceOf, chosenOf } from "./stephen-audience.tsx";
import type { Change } from "./use-agent-change.ts";

// The card on top of Settings › Chat apps: whether Stephen answers in chat
// apps, who can talk to him there, and once there are any, how many people
// asked him this week and what five or more asked that he couldn't answer.
// Counts only: never what anyone wrote, and never per person.

/**
 * Asks Grasp, in a new chat in the corner, what `prompt` says, with the
 * model and effort `userId` last chose; null, making no chat, when no
 * model is set up to ask with.
 */
const askGrasp = async (
  session: Session,
  userId: string,
  title: string,
  prompt: string
): Promise<string | null> => {
  const { models, efforts } = await session.chats.offered();
  if (models.length === 0) {
    return null;
  }
  const { model, effort } = resolveChoice(models, efforts, readChoice(userId));
  // A chat the page names, which the question makes (`ChatStart`).
  const chatId = crypto.randomUUID();
  const key = crypto.randomUUID();
  await session.chats.send(chatId, {
    text: prompt,
    model,
    ...(effort === undefined ? {} : { effort }),
    key,
    start: { key, title },
  });
  return chatId;
};

/**
 * Asks Grasp in the corner chat, in a chat of its own named `title`, and
 * opens it; resolves whether it was asked.
 */
const useAskGrasp = () => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { busy, failure, run } = useCoreAction();
  const [noModel, setNoModel] = useState(false);
  const ask = async (title: string, prompt: string): Promise<boolean> => {
    setNoModel(false);
    const chatId = await run(
      async (session) => await askGrasp(session, identity.userId, title, prompt)
    );
    if (chatId === null) {
      setNoModel(true);
      return false;
    }
    if (chatId === undefined) {
      return false;
    }
    setActiveChat(chatId, "chat");
    openChat();
    return true;
  };
  return {
    busy,
    failure:
      failure ??
      (noModel ? t`No model is set up for this deployment yet.` : undefined),
    ask,
  };
};

/** One question he could not answer: how many asked, and Grasp asks who knows in the corner chat. */
const UnansweredRow = ({
  row: { people, wording, role },
}: {
  row: StephenWeek["unanswered"][number];
}) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAskGrasp();
  return (
    <SettingRow
      error={failure}
      help={t`${plural(people, { one: "# person asked", other: "# people asked" })}`}
      label={wording}
    >
      <Button
        aria-label={
          role === null ? t`Ask: ${wording}` : t`Ask the ${role}: ${wording}`
        }
        disabled={busy}
        focusableWhenDisabled
        tooltip={busy ? t`Loading…` : undefined}
        onClick={() => {
          void ask(
            wording,
            role === null
              ? t`Five or more people asked Stephen “${wording}” and he didn't know. Who in the company can answer it, so he knows it from now on?`
              : t`Five or more people asked Stephen “${wording}” and he didn't know. Ask the ${role} for the answer, so he knows it from now on.`
          );
        }}
        size="sm"
        variant="outline"
      >
        {role === null ? t`Ask` : t`Ask the ${role}`}
      </Button>
    </SettingRow>
  );
};

/** Whether Stephen answers in chat apps, who can talk to him there, and how that goes. */
export const StephenCard = ({
  reach,
  week,
  busy,
  change,
}: {
  reach: StephenReach;
  week: StephenWeek | null;
  busy: boolean;
  change: Change;
}) => {
  const { t } = useLingui();
  const [pausing, setPausing] = useState(false);
  const answer = useSavedSwitch(
    reach.on,
    async (on) =>
      await change(async (session) => {
        await session.connections.setStephenReach(on, undefined);
      })
  );
  const people = week?.asked ?? 0;
  return (
    <SettingsCard aria-label={t`Stephen in chat apps`}>
      <FieldGroup controls="fit">
        <SettingRow
          help={
            answer.checked
              ? t`Teams, Slack and other chat apps. Chat in Grasp stays on.`
              : t`Paused in chat apps. Chat in Grasp stays on.`
          }
          label={t`Answer in chat apps`}
        >
          <Switch
            checked={answer.checked}
            readOnly={busy}
            onCheckedChange={(on) => {
              if (on) {
                answer.onCheckedChange(true);
                return;
              }
              setPausing(true);
            }}
          />
        </SettingRow>
        <SettingRow label={t`Who can talk to Stephen`}>
          <AudienceControl
            busy={busy}
            label={t`Who can talk to Stephen`}
            offers={["everyone", "teams", "nobody"]}
            teams={reach.teams}
            value={chosenOf(reach.audience)}
            onSave={async (chosen) => {
              await change(async (session) => {
                await session.connections.setStephenReach(
                  undefined,
                  audienceOf(chosen)
                );
              });
            }}
          />
        </SettingRow>
        {people === 0 ? null : (
          <FactRow label={t`Asked Stephen this week`}>
            {t`${plural(people, { one: "# person", other: "# people" })}`}
          </FactRow>
        )}
      </FieldGroup>
      {week === null || week.unanswered.length === 0 ? null : (
        <NamedRows label={t`Questions Stephen couldn't answer`}>
          <FieldGroup controls="fit">
            {week.unanswered.map((row) => (
              <UnansweredRow key={row.question} row={row} />
            ))}
          </FieldGroup>
        </NamedRows>
      )}
      <AlertDialog onOpenChange={setPausing} open={pausing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Pause Stephen in chat apps?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                Stephen stops answering in Teams and other chat apps, and says
                so once to whoever writes. Chat in Grasp keeps working.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onClick={() => {
                answer.onCheckedChange(false);
              }}
              variant="default"
            >
              {t`Pause`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
};
