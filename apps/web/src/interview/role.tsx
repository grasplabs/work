import type {
  PersonaBrief,
  PersonaVariant,
} from "@grasp-os/shared/interview-lab";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Heading } from "@grasp-os/ui/components/heading";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { CircleUserIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Actions, Page, Words } from "./calm.tsx";
import { tool } from "./frame.tsx";

// The role a research participant plays, when their invite pins a persona: read once before the
// sound check, and again whenever they like from the header while they talk. Only theirs: the
// interviewer is told who the persona is, never the background or the facts to get across.
// Everything here is plain text staff wrote, drawn as text.

const styles = stylex.create({
  details: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    textAlign: "start",
  },
  part: { display: "flex", flexDirection: "column", gap: space["2"] },
  facts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
  },
});

/** How to answer, by the persona's variant. */
const useHowWords = (): Record<PersonaVariant, string> => {
  const { t } = useLingui();
  return {
    open: t`Be open and talkative. Share details freely.`,
    reserved: t`Be reserved. Keep answers short and share details only when asked.`,
    distracted: t`Be a little distracted, as on a busy day. Drift off now and then.`,
  };
};

/** Who they play, what to get across and how to answer. */
const RoleDetails = ({ persona }: { persona: PersonaBrief }) => {
  const { t } = useLingui();
  const how = useHowWords();
  const about =
    persona.kind === "lead"
      ? t`The work of the team they lead`
      : t`Their own work`;
  const items: KeyValueItem[] = [
    { id: "name", label: t`Name`, value: persona.name },
    { id: "title", label: t`Job title`, value: persona.title },
    { id: "company", label: t`Company`, value: persona.company },
    { id: "team", label: t`Team`, value: persona.team },
    { id: "about", label: t`The interview is about`, value: about },
  ].filter(({ value }) => value !== "");
  return (
    <div {...stylex.props(styles.details)}>
      <KeyValueList divided items={items} />
      <section {...stylex.props(styles.part)}>
        <Heading level={2} size="xs">{t`Background`}</Heading>
        <Text>{persona.background}</Text>
      </section>
      <section {...stylex.props(styles.part)}>
        <Heading level={2} size="xs">{t`What to get across`}</Heading>
        <ul {...stylex.props(styles.facts)}>
          {persona.facts.map((fact) => (
            <li key={fact}>
              <Text as="span">{fact}</Text>
            </li>
          ))}
        </ul>
      </section>
      <section {...stylex.props(styles.part)}>
        <Heading level={2} size="xs">{t`How to answer`}</Heading>
        <Text>{how[persona.variant]}</Text>
      </section>
    </div>
  );
};

/** Before the sound check: the role they play, read first. */
export const RoleBriefing = ({
  persona,
  onContinue,
}: {
  persona: PersonaBrief;
  onContinue: () => void;
}) => {
  const { t } = useLingui();
  const { name } = persona;
  return (
    <Page wide>
      <Words
        title={t`Your role`}
        line={t`Answer as ${name} would, in your own words. Bring up what to get across when it fits. You can read this again during the interview.`}
      />
      <RoleDetails persona={persona} />
      <Actions>
        <Button size="lg" onClick={onContinue}>{t`Continue`}</Button>
      </Actions>
    </Page>
  );
};

/** In the header while they talk: the role, to read again, over the conversation. */
export const RoleAgain = ({ persona }: { persona: PersonaBrief }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const { name } = persona;
  return (
    <>
      <Button
        aria-label={t`Your role`}
        onClick={() => {
          setOpen(true);
        }}
        size={tool.button}
        tooltip={t`Your role`}
        variant="ghost"
      >
        <Icon icon={CircleUserIcon} />
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Your role`}</DialogTitle>
            <DialogDescription>
              {t`Answer as ${name} would, in your own words. The interview goes on meanwhile.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <RoleDetails persona={persona} />
          </DialogBody>
          <DialogFooter>
            <DialogClose variant="default">{t`Back to the interview`}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
