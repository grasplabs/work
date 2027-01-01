import type {
  PersonaBrief,
  PersonaTopic,
  PersonaVariant,
} from "@grasp-os/shared/interview-lab";
import { interviewerName } from "@grasp-os/shared/onboarding";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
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
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { windowTitle } from "../onboarding/room-windows.ts";
import { Actions, Page, Words } from "./calm-screen.tsx";
import { tool } from "./frame.tsx";
import { useProgress } from "./kept.ts";
import { byTopic, factsFor, roleFacts } from "./role-match.ts";
import type { RoleFact } from "./role-match.ts";

// The role a research participant plays, when their invite pins a persona: read once before the
// sound check as a briefing, and looked up whenever they like from the header while they talk.
// Only theirs: the interviewer is told who the persona is, never the background or the facts.
// Everything of the persona is plain text staff wrote, drawn as text. How deep a fact goes, and
// what it weighs in the score, is never shown: they play the role, they don't play to a score.
//
// The facts are what they know, not a list to get through: they answer the questions they are
// asked, in their own words, as the persona would. While they talk, the role picks out the facts
// that fit the interviewer's last question (role-match.ts), in this browser alone; it never opens
// by itself.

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
  // An illustration of the manner, set apart from the role's own facts.
  example: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
});

interface Manner {
  /** What to do, in a sentence or two. */
  how: string;
  /** How someone playing this manner might answer it. */
  answer: string;
}

/** How to answer, by the persona's variant, with an everyday example. */
const useManners = (): Record<PersonaVariant, Manner> => {
  const { t } = useLingui();
  return {
    open: {
      how: t`Be open and talkative. Share details freely, say why things are the way they are, and bring up related things yourself.`,
      answer: t`“Good! We went to the coast on Saturday. It was windy, so we ended up in a café for hours, and on Sunday I finally fixed my bike.”`,
    },
    reserved: {
      how: t`Keep answers short and share details only when asked. Say more when they ask you to.`,
      answer: t`“Fine, thanks.” If they ask what you did, add “We went to the coast.”`,
    },
    distracted: {
      how: t`Be a little distracted, as on a busy day. Now and then lose your thread or ask them to repeat the question, then answer it.`,
      answer: t`“Good, yes… sorry, I was just reading something. What did you ask? Oh, the weekend. We went to the coast.”`,
    },
  };
};

/** The name of each topic of a role's facts. */
const useTopicNames = (): Record<PersonaTopic, string> => {
  const { t } = useLingui();
  return {
    responsibilities: t`What you’re responsible for`,
    workflow: t`How your work goes`,
    tools: t`The tools you use`,
    handoffs: t`Working with others`,
    exceptions: t`When things go differently`,
    workarounds: t`Your own ways around things`,
    knowledge: t`What experience taught you`,
    friction: t`What gets in the way`,
    improvements: t`What you’d change`,
  };
};

/** Who the persona is: name, job, company, team and what the interview is about. */
const Profile = ({ persona }: { persona: PersonaBrief }) => {
  const { t } = useLingui();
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
  return <KeyValueList divided items={items} />;
};

/** A list of the role's facts. */
const FactList = ({ facts }: { facts: RoleFact[] }) => (
  <ul {...stylex.props(styles.facts)}>
    {facts.map((fact) => (
      <li key={fact.at}>
        <Text as="span">{fact.text}</Text>
      </li>
    ))}
  </ul>
);

/** How to answer in this role, and an example from everyday life to show the manner. */
const HowToAnswer = ({ variant }: { variant: PersonaVariant }) => {
  const { t } = useLingui();
  const { how, answer } = useManners()[variant];
  return (
    <section {...stylex.props(styles.part)}>
      <Heading level={2} size="xs">{t`How to answer`}</Heading>
      <Text>{how}</Text>
      <figure {...stylex.props(styles.example)}>
        <Text as="div" size="sm" color="muted">
          {t`Imagine someone asks “How was your weekend?”`}
        </Text>
        <Text as="div" size="sm">
          {answer}
        </Text>
      </figure>
      <Text>{t`Stick to your role. If your notes don’t cover something, say you don’t know or aren’t sure.`}</Text>
    </section>
  );
};

/**
 * The role's facts by topic, each to open on its own: on a phone, two dozen facts stay a short
 * list of topics. With `background`, the persona's background opens first among them. A persona
 * from before facts had topics shows its facts under one.
 */
const FactGroups = ({
  facts,
  background,
}: {
  facts: RoleFact[];
  background?: string;
}) => {
  const { t } = useLingui();
  const names = useTopicNames();
  const groups = byTopic(facts);
  return (
    <Accordion multiple>
      {background === undefined ? null : (
        <AccordionItem value="background">
          <AccordionTrigger>{t`Your background`}</AccordionTrigger>
          <AccordionContent>
            <Text>{background}</Text>
          </AccordionContent>
        </AccordionItem>
      )}
      {groups.length === 0 ? (
        <AccordionItem value="facts">
          <AccordionTrigger>{t`What you know`}</AccordionTrigger>
          <AccordionContent>
            <FactList facts={facts} />
          </AccordionContent>
        </AccordionItem>
      ) : (
        groups.map((group) => (
          <AccordionItem key={group.topic} value={group.topic}>
            <AccordionTrigger>{names[group.topic]}</AccordionTrigger>
            <AccordionContent>
              <FactList facts={group.facts} />
            </AccordionContent>
          </AccordionItem>
        ))
      )}
    </Accordion>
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
  const facts = roleFacts(persona);
  return (
    <Page wide>
      <Words
        title={t`Your role`}
        line={t`Answer as ${name} would, in your own words. You can read this again during the interview.`}
      />
      <div {...stylex.props(styles.details)}>
        <Text>{persona.background}</Text>
        <Profile persona={persona} />
        <HowToAnswer variant={persona.variant} />
        <section {...stylex.props(styles.part)}>
          <Heading level={2} size="xs">{t`What you know`}</Heading>
          <Text>{t`Use these notes when they fit. You don’t need to memorise them or cover everything. During the interview, open your role at the top of the screen for notes related to the last question.`}</Text>
          {byTopic(facts).length > 0 ? (
            <FactGroups facts={facts} />
          ) : (
            <FactList facts={facts} />
          )}
        </section>
      </div>
      <Actions>
        <Button onClick={onContinue}>{t`Continue`}</Button>
      </Actions>
    </Page>
  );
};

/** The interviewer's last line, when there is one: what the role is looked up for. */
const useLastQuestion = (): string | undefined => {
  const said = useProgress()
    .lines.findLast((line) => line.from === "stephen" && line.removed !== true)
    ?.text.trim();
  return said === "" ? undefined : said;
};

/** What of the role fits the interviewer's last question, or a word that nothing does. */
const ForTheQuestion = ({
  question,
  facts,
}: {
  question: string;
  facts: RoleFact[];
}) => {
  const { t } = useLingui();
  const who = interviewerName;
  const fitting = factsFor(question, facts);
  return (
    <section {...stylex.props(styles.part)}>
      <Heading level={2} size="xs">{t`For ${who}’s last question`}</Heading>
      <Text size="sm" color="muted">
        {question}
      </Text>
      {fitting.length === 0 ? (
        <Text>{t`We couldn’t find a close match. Check your notes below or say you don’t know.`}</Text>
      ) : (
        <FactList facts={fitting} />
      )}
    </section>
  );
};

/** In the header while they talk: the role, to look up, over the conversation. */
export const RoleAgain = ({ persona }: { persona: PersonaBrief }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const { name } = persona;
  const manner = useManners()[persona.variant];
  const facts = roleFacts(persona);
  const question = useLastQuestion();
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
            <DialogTitle>
              <span {...stylex.props(windowTitle.serif)}>{t`Your role`}</span>
            </DialogTitle>
            <DialogDescription>
              {t`Answer as ${name} would, in your own words. The interview goes on meanwhile.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(styles.details)}>
              <section {...stylex.props(styles.part)}>
                <Heading level={2} size="xs">{t`How to answer`}</Heading>
                <Text>{manner.how}</Text>
              </section>
              {question === undefined ? null : (
                <ForTheQuestion facts={facts} question={question} />
              )}
              <section {...stylex.props(styles.part)}>
                <Heading level={2} size="xs">{t`Your whole role`}</Heading>
                <FactGroups background={persona.background} facts={facts} />
              </section>
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose variant="default">{t`Back to the interview`}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
