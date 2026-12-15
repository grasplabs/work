/**
 * Creating a persona, or saving a new revision of one. A revision is never
 * changed once saved: editing writes the next revision, and invites keep
 * the revision they were created with.
 *
 * The form reads top to bottom as staff think about a person: who they
 * are, their background, then the facts an interviewer should uncover,
 * filed by topic, each topic with a prompt and each fact with a depth.
 */
import {
  factDepths,
  maxPersonaFacts,
  topicDepths,
  personaInputSchema,
  personaTopics,
} from "@grasp-os/shared/interview-lab";
import type {
  FactGuide,
  PersonaTopic,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PencilIcon, PlusIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { requestLab } from "./manage.ts";
import {
  depthHints,
  depthWords,
  guidesOf,
  topicHints,
  topicWords,
} from "./persona-facts.tsx";
import { kindWords } from "./words.ts";

const styles = stylex.create({
  form: { display: "grid", gap: space["8"] },
  group: { display: "grid", gap: space["4"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  facts: { display: "grid", gap: space["4"] },
  // The fact's words on a line of their own, its topic, depth and removal under them.
  fact: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto",
    gap: space["2"],
  },
  words: { gridColumn: "1 / -1" },
  add: { justifySelf: "start" },
  figure: { fontVariantNumeric: "tabular-nums" },
  depths: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingBlockStart: space["2"],
    paddingInlineStart: space["5"],
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/**
 * A fact being edited. Its words and its guide stay in one row, so removing
 * or moving a fact never shifts another fact's topic or depth. Facts of an
 * older revision have no guide until staff choose a topic.
 */
interface FactRow {
  key: string;
  text: string;
  guide: FactGuide | null;
}

const rowsOf = (persona: PersonaVersion | undefined): FactRow[] => {
  const guides = persona === undefined ? null : guidesOf(persona);
  return (persona?.facts ?? []).map((text, index) => ({
    key: crypto.randomUUID(),
    text,
    guide: guides?.[index] ?? null,
  }));
};

/** The facts and their guides to save, or what to fix first. */
const factsOf = (
  rows: readonly FactRow[]
): { facts: string[]; factGuides?: FactGuide[] } | { error: string } => {
  const kept = rows
    .map((row) => ({ ...row, text: row.text.trim() }))
    .filter((row) => row.text !== "");
  const guides = kept.flatMap((row) => (row.guide === null ? [] : [row.guide]));
  if (kept.length === 0) {
    return { error: "Add at least one fact." };
  }
  if (guides.length > 0 && guides.length < kept.length) {
    return { error: "Choose a topic for every fact under “Needs a topic”." };
  }
  const facts = kept.map((row) => row.text);
  return guides.length === 0 ? { facts } : { facts, factGuides: guides };
};

const profileWords = "Keep job title, company, and team to 80 characters each.";
const factWords = `Keep up to ${maxPersonaFacts} facts, at most 500 characters each.`;
/** What to fix in each field the persona's schema may refuse. */
const fieldWords: Record<string, string> = {
  name: "Enter a name (up to 80 characters).",
  background: "Enter a background (up to 4,000 characters).",
  title: profileWords,
  company: profileWords,
  team: profileWords,
  facts: factWords,
  factGuides: factWords,
};

/** What to fix first, for the first field the persona's schema refused. */
const problemOf = (issues: readonly { path: PropertyKey[] }[]): string => {
  const [field] = issues[0]?.path ?? [];
  return typeof field === "string" && Object.hasOwn(fieldWords, field)
    ? (fieldWords[field] ?? "")
    : "Check the persona details and try again.";
};

// Sections open at first: an older revision's facts without a topic, or the
// first topic of a new persona, so the first fact is one press away.
const openedFor = (rows: readonly FactRow[]): string[] => {
  if (rows.some((row) => row.guide === null)) {
    return ["none"];
  }
  return rows.length === 0 ? [personaTopics[0]] : [];
};

export const PersonaEditor = ({
  persona,
  saved,
}: {
  /** The revision to start from; none for a new persona. */
  persona?: PersonaVersion;
  saved: (id: string | undefined) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<FactRow[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const change = (next: boolean) => {
    if (!busy) {
      if (next) {
        const start = rowsOf(persona);
        setRows(start);
        setOpened(openedFor(start));
      }
      setOpen(next);
      setError(null);
    }
  };
  const edit = (key: string, patch: Partial<FactRow>) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
  };
  const add = (topic: PersonaTopic) => {
    setRows((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        text: "",
        guide: { topic, depth: topicDepths[topic] },
      },
    ]);
  };
  const move = (row: FactRow, topic: PersonaTopic) => {
    edit(row.key, {
      guide: { topic, depth: row.guide?.depth ?? topicDepths[topic] },
    });
    setOpened((current) => [...new Set([...current, topic])]);
  };
  const save = async (form: FormData) => {
    const facts = factsOf(rows);
    if ("error" in facts) {
      setError(facts.error);
      return;
    }
    const input = personaInputSchema.safeParse({
      ...Object.fromEntries(form),
      ...facts,
    });
    if (!input.success) {
      setError(problemOf(input.error.issues));
      return;
    }
    setError(null);
    setBusy(true);
    const result = await requestLab(
      persona === undefined
        ? { action: "savePersona", persona: input.data }
        : {
            action: "savePersona",
            id: persona.id,
            version: persona.version,
            persona: input.data,
          }
    );
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    setOpen(false);
    saved(persona?.id);
  };
  return (
    <Dialog open={open} dismissible={!busy} onOpenChange={change}>
      <DialogTrigger asChild>
        {persona === undefined ? (
          <Button>
            <Icon icon={PlusIcon} />
            New persona
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <Icon icon={PencilIcon} />
            Edit persona
          </Button>
        )}
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {persona === undefined ? "New persona" : `Edit ${persona.name}`}
          </DialogTitle>
          <DialogDescription>
            {persona === undefined
              ? "Define a fictional person participants can play. The same background and facts are shared across Open, Reserved, and Distracted variants."
              : `Saving creates revision ${persona.version + 1}. Revision ${persona.version} and interviews pinned to it won’t change.`}
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) {
              void save(new FormData(event.currentTarget));
            }
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
              <FieldSet>
                <FieldLegend>Who they are</FieldLegend>
                <FieldGroup>
                  <div {...stylex.props(styles.pair)}>
                    <Field>
                      <FieldLabel>Name</FieldLabel>
                      <Input
                        name="name"
                        required
                        maxLength={80}
                        defaultValue={persona?.name}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Job title</FieldLabel>
                      <Input
                        name="title"
                        maxLength={80}
                        defaultValue={persona?.title}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Company</FieldLabel>
                      <Input
                        name="company"
                        maxLength={80}
                        defaultValue={persona?.company}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Team</FieldLabel>
                      <Input
                        name="team"
                        maxLength={80}
                        defaultValue={persona?.team}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Interview focus</FieldLabel>
                      <NativeSelect
                        name="kind"
                        defaultValue={persona?.kind ?? "own"}
                      >
                        <NativeSelectOption value="own">
                          {kindWords.own}
                        </NativeSelectOption>
                        <NativeSelectOption value="lead">
                          {kindWords.lead}
                        </NativeSelectOption>
                      </NativeSelect>
                      <FieldDescription>
                        Whether they talk about their own work or lead a team.
                      </FieldDescription>
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel>Background</FieldLabel>
                    <Textarea
                      name="background"
                      required
                      rows={4}
                      maxLength={4000}
                      defaultValue={persona?.background}
                    />
                    <FieldDescription>
                      Context the participant needs to stay in character.
                      Stephen never sees this.
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </FieldSet>
              <FieldSet>
                <FieldLegend>
                  {"Facts · "}
                  <span {...stylex.props(styles.figure)}>
                    {`${rows.length} of ${maxPersonaFacts}`}
                  </span>
                </FieldLegend>
                <FieldGroup>
                  <FieldDescription>
                    {`Write clear, standalone facts grouped by topic. Depth sets each fact’s weight in the weighted score (${factDepths.map(depthWords).join(", ")}).`}
                  </FieldDescription>
                  <Collapsible variant="plain" fitContent>
                    <CollapsibleTrigger>How depth counts</CollapsibleTrigger>
                    <CollapsibleContent>
                      <ul {...stylex.props(styles.depths)}>
                        {factDepths.map((depth) => (
                          <li key={depth}>
                            {`${depthWords(depth)}: ${depthHints[depth]}`}
                          </li>
                        ))}
                        <li>
                          Each topic starts its facts at its usual depth. Change
                          it for any fact.
                        </li>
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                  <Accordion multiple value={opened} onValueChange={setOpened}>
                    {[
                      ...(rows.some((row) => row.guide === null)
                        ? (["none"] as const)
                        : []),
                      ...personaTopics,
                    ].map((topic) => {
                      const shown = rows.filter(
                        (row) => (row.guide?.topic ?? "none") === topic
                      );
                      const name =
                        topic === "none" ? "Needs a topic" : topicWords[topic];
                      return (
                        <AccordionItem key={topic} value={topic}>
                          <AccordionTrigger>
                            {shown.length === 0
                              ? name
                              : `${name} · ${shown.length}`}
                          </AccordionTrigger>
                          <AccordionContent>
                            <div {...stylex.props(styles.facts)}>
                              <Text size="xs" color="muted">
                                {topic === "none"
                                  ? "Facts from an earlier revision. Give each one a topic, or leave them all without one."
                                  : topicHints[topic]}
                              </Text>
                              {shown.map((row) => (
                                <div
                                  key={row.key}
                                  {...stylex.props(styles.fact)}
                                >
                                  <Input
                                    aria-label="Fact"
                                    value={row.text}
                                    maxLength={500}
                                    style={styles.words}
                                    onChange={(event) => {
                                      edit(row.key, {
                                        text: event.currentTarget.value,
                                      });
                                    }}
                                  />
                                  <NativeSelect
                                    aria-label="Topic"
                                    size="sm"
                                    value={row.guide?.topic ?? ""}
                                    onChange={(event) => {
                                      const next = personaTopics.find(
                                        (each) =>
                                          each === event.currentTarget.value
                                      );
                                      if (next !== undefined) {
                                        move(row, next);
                                      }
                                    }}
                                  >
                                    {[
                                      ...(row.guide === null
                                        ? [
                                            <NativeSelectOption key="" value="">
                                              Choose topic
                                            </NativeSelectOption>,
                                          ]
                                        : []),
                                      ...personaTopics.map((each) => (
                                        <NativeSelectOption
                                          key={each}
                                          value={each}
                                        >
                                          {topicWords[each]}
                                        </NativeSelectOption>
                                      )),
                                    ]}
                                  </NativeSelect>
                                  <NativeSelect
                                    aria-label="Depth"
                                    size="sm"
                                    disabled={row.guide === null}
                                    value={row.guide?.depth ?? ""}
                                    onChange={(event) => {
                                      const depth = factDepths.find(
                                        (each) =>
                                          each === event.currentTarget.value
                                      );
                                      if (depth !== undefined && row.guide) {
                                        edit(row.key, {
                                          guide: { ...row.guide, depth },
                                        });
                                      }
                                    }}
                                  >
                                    {[
                                      ...(row.guide === null
                                        ? [
                                            <NativeSelectOption key="" value="">
                                              Depth
                                            </NativeSelectOption>,
                                          ]
                                        : []),
                                      ...factDepths.map((each) => (
                                        <NativeSelectOption
                                          key={each}
                                          value={each}
                                        >
                                          {depthWords(each)}
                                        </NativeSelectOption>
                                      )),
                                    ]}
                                  </NativeSelect>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label="Remove fact"
                                    onClick={() => {
                                      setRows((current) =>
                                        current.filter(
                                          (each) => each.key !== row.key
                                        )
                                      );
                                    }}
                                  >
                                    <Icon icon={TrashIcon} />
                                  </Button>
                                </div>
                              ))}
                              {topic === "none" ? null : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={rows.length >= maxPersonaFacts}
                                  style={styles.add}
                                  onClick={() => {
                                    add(topic);
                                  }}
                                >
                                  <Icon icon={PlusIcon} />
                                  Add fact
                                </Button>
                              )}
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      );
                    })}
                  </Accordion>
                </FieldGroup>
              </FieldSet>
              {error === null ? null : (
                <Alert variant="destructive">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                change(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {persona === undefined
                ? "Create persona"
                : `Save revision ${persona.version + 1}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
