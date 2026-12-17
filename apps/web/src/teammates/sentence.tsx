import type { Brief, TeammatePage } from "@grasp-os/shared/teammate-actions";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { styles } from "./styles.ts";

const Sentence = <T extends string>({
  label,
  value,
  choices,
  pick,
}: {
  label: string;
  value: T;
  choices: { id: T; text: string }[];
  pick?: ((id: T) => void) | undefined;
}) => {
  const { t } = useLingui();
  const text = choices.find((item) => item.id === value)?.text;
  return (
    <div {...stylex.props(styles.row)}>
      <Text color="muted" size="sm">
        {label}
      </Text>
      {pick ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              {text ?? t`Choose a sponsor`}
              <Icon icon={ChevronDownIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {choices.map((choice) => (
              <DropdownMenuItem
                key={choice.id}
                onSelect={() => {
                  pick(choice.id);
                }}
              >
                {choice.text}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Text>{text}</Text>
      )}
    </div>
  );
};
export const Mission = ({
  brief,
  change,
}: {
  brief: Brief;
  change?: ((brief: Brief) => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Sentence<Brief["focus"]>
        label={t`Focus`}
        value={brief.focus}
        choices={[
          { id: "reply", text: t`Answers every prospect who replies.` },
          { id: "warm", text: t`Answers, and keeps quiet leads moving.` },
          {
            id: "book",
            text: t`Runs follow-up from first reply to booked call.`,
          },
        ]}
        pick={
          change
            ? (focus) => {
                change({ ...brief, focus });
              }
            : undefined
        }
      />
      <Sentence<Brief["tone"]>
        label={t`Tone`}
        value={brief.tone}
        choices={[
          { id: "warm", text: t`Writes warm and short.` },
          { id: "direct", text: t`Writes direct and to the point.` },
          { id: "formal", text: t`Writes formally.` },
        ]}
        pick={
          change
            ? (tone) => {
                change({ ...brief, tone });
              }
            : undefined
        }
      />
      {brief.focus !== "reply" && (
        <Text
          size="sm"
          color="muted"
        >{t`Only replies are available today.`}</Text>
      )}
    </>
  );
};
export const Sponsor = ({
  members,
  value,
  pick,
}: {
  members: TeammatePage["members"];
  value: string;
  pick: (value: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <Sentence
      label={t`Sponsor`}
      value={value}
      choices={members.map(({ name, email, id }) => ({
        id,
        text: `${name} · ${email}`,
      }))}
      pick={pick}
    />
  );
};
