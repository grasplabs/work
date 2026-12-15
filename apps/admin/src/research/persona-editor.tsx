/**
 * Creating a persona, or saving a new revision of one. A revision is never
 * changed once saved: editing writes the next revision, and invites keep
 * the revision they were created with.
 *
 * Two tabs, so neither part buries the other on a phone: Profile (who they
 * are and their background) and Facts (what an interviewer should uncover,
 * filed by topic, each topic closed until opened, each fact with a depth).
 * Both stay in the form while the other shows, so nothing typed is lost
 * moving between them. A search finds a fact among many; it only narrows
 * what shows, so every fact is still saved, and a refused save shows the
 * tab, the topic and the field to fix, ending a search that hides it.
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
import { Combobox } from "@grasp-os/ui/components/combobox";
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
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PencilIcon, PlusIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { Choice } from "./choice.tsx";
import { requestLab } from "./manage.ts";
import {
  depthHints,
  depthWords,
  FactSearchStatus,
  FactTools,
  guidesOf,
  topicHints,
  topicWords,
  useFactSearch,
} from "./persona-facts.tsx";
import { kindWords } from "./words.ts";

const styles = stylex.create({
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  panel: { display: "grid", gap: space["4"] },
  facts: { display: "grid", gap: space["4"] },
  // The fact's words on a line of their own; under them its topic, its depth
  // and its removal on one line where they fit, the removal beside the last
  // choice that fits when the dialog is narrow.
  fact: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  words: { flexBasis: "100%", minWidth: 0 },
  choice: { flexGrow: 1, flexBasis: "10rem", minWidth: 0 },
  add: { justifySelf: "start" },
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
  // What to fix, between the part that scrolls and the actions: always in view beside Save.
  problem: { marginInline: space["6"], marginBlockStart: space["4"] },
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

/** What to fix, and where: a field of the form by its name, or a fact's row by its key. */
interface Problem {
  words: string;
  field?: string;
  row?: string;
  /** The topic whose Add fact button to go to, when there is no fact at all. */
  add?: PersonaTopic;
}

/** The facts and their guides to save, with the rows they came from, or what to fix first. */
const factsOf = (
  rows: readonly FactRow[]
):
  | { facts: string[]; factGuides?: FactGuide[]; kept: FactRow[] }
  | { problem: Problem } => {
  const kept = rows
    .map((row) => ({ ...row, text: row.text.trim() }))
    .filter((row) => row.text !== "");
  const guides = kept.flatMap((row) => (row.guide === null ? [] : [row.guide]));
  if (kept.length === 0) {
    return {
      problem: { words: "Add at least one fact.", add: personaTopics[0] },
    };
  }
  if (guides.length > 0 && guides.length < kept.length) {
    return {
      problem: {
        words: "Choose a topic for every fact under “Needs a topic”.",
        row: kept.find((row) => row.guide === null)?.key,
      },
    };
  }
  const facts = kept.map((row) => row.text);
  return guides.length === 0
    ? { facts, kept }
    : { facts, factGuides: guides, kept };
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

/** What to fix first, and where, for the first field the persona's schema refused. */
const problemOf = (
  issues: readonly { path: PropertyKey[] }[],
  kept: readonly FactRow[]
): Problem => {
  const [field, index] = issues[0]?.path ?? [];
  if (typeof field !== "string" || !Object.hasOwn(fieldWords, field)) {
    return { words: "Check the persona details and try again." };
  }
  const words = fieldWords[field] ?? "";
  if (field === "facts" || field === "factGuides") {
    return {
      words,
      row: typeof index === "number" ? kept[index]?.key : undefined,
    };
  }
  return { words, field };
};

type Section = PersonaTopic | "none";
type Part = "profile" | "facts";

const sectionOf = (row: FactRow): Section => row.guide?.topic ?? "none";

const sectionWords = (section: Section) =>
  section === "none" ? "Needs a topic" : topicWords[section];

/**
 * A fact's own name, so each of its controls says which fact it is for:
 * "Workflow fact 2", "fact 1 without a topic".
 */
const factName = (section: Section, place: number) =>
  section === "none"
    ? `fact ${place} without a topic`
    : `${topicWords[section]} fact ${place}`;

const topicItems = personaTopics.map((topic) => ({
  value: topic,
  label: topicWords[topic],
}));
const depthItems = factDepths.map((depth) => ({
  value: depth,
  label: depthWords(depth),
}));
const kindItems = (["own", "lead"] as const).map((kind) => ({
  value: kind,
  label: kindWords[kind],
}));

const capital = (words: string) =>
  `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}`;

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
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [rows, setRows] = useState<FactRow[]>([]);
  const [part, setPart] = useState<Part>("profile");
  const search = useFactSearch();
  const opened = search.open;
  const setOpened = search.setOpen;
  const idOf = (name: string) => `${formId}-${name}`;
  const focusOn = (id: string) => {
    const target = document.querySelector(`#${CSS.escape(idOf(id))}`);
    if (target instanceof HTMLElement) {
      target.focus();
    }
  };
  const change = (next: boolean) => {
    if (!busy) {
      if (next) {
        const start = rowsOf(persona);
        setRows(start);
        setPart("profile");
        search.reset(openedFor(start));
      }
      setOpen(next);
      setProblem(null);
    }
  };
  const edit = (key: string, patch: Partial<FactRow>) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
  };
  // A new fact in its topic, with focus in it to type at once.
  const add = (topic: PersonaTopic) => {
    const key = crypto.randomUUID();
    flushSync(() => {
      setRows((current) => [
        ...current,
        { key, text: "", guide: { topic, depth: topicDepths[topic] } },
      ]);
      // A fact added while searching shows, though it holds none of the words yet.
      search.keep(key);
    });
    focusOn(`fact-${key}`);
  };
  // The fact filed under another topic, that topic opened and focus in the fact there.
  const move = (row: FactRow, topic: PersonaTopic) => {
    flushSync(() => {
      edit(row.key, {
        guide: { topic, depth: row.guide?.depth ?? topicDepths[topic] },
      });
      setOpened((current) => [...new Set([...current, topic])]);
    });
    focusOn(`fact-${row.key}`);
  };
  // The fact gone, and focus on its topic's Add fact, or the topic itself when it has none.
  const remove = (row: FactRow) => {
    const section = sectionOf(row);
    flushSync(() => {
      setRows((current) => current.filter((each) => each.key !== row.key));
    });
    focusOn(section === "none" ? "facts-tab" : `add-${section}`);
  };
  // Every fact still without a topic, filed under one.
  const fileAll = (topic: PersonaTopic) => {
    flushSync(() => {
      setRows((current) =>
        current.map((row) =>
          row.guide === null
            ? { ...row, guide: { topic, depth: topicDepths[topic] } }
            : row
        )
      );
      setOpened((current) => [
        ...new Set([...current.filter((each) => each !== "none"), topic]),
      ]);
    });
    focusOn(`add-${topic}`);
  };
  // Says what to fix, shows its tab, ends a search that hides it, opens the
  // topic that holds it and puts focus on it, so it is in view however long
  // the persona is. Nothing typed is lost: the dialog stays open with every
  // field as it was, on both tabs.
  const refuse = (found: Problem, form: HTMLFormElement | null) => {
    setProblem(found);
    const row = rows.find((each) => each.key === found.row);
    flushSync(() => {
      if (found.field === undefined) {
        setPart("facts");
        search.reveal(row === undefined ? found.add : sectionOf(row), row?.key);
      } else {
        setPart("profile");
      }
    });
    const target =
      found.field === undefined
        ? form?.querySelector(
            `#${CSS.escape(
              row === undefined
                ? idOf(`add-${found.add ?? ""}`)
                : idOf(`${row.guide === null ? "topic" : "fact"}-${row.key}`)
            )}`
          )
        : form?.elements.namedItem(found.field);
    if (target instanceof HTMLElement) {
      target.focus();
    }
  };
  const save = async (form: HTMLFormElement) => {
    const facts = factsOf(rows);
    if ("problem" in facts) {
      refuse(facts.problem, form);
      return;
    }
    const { kept, ...chosen } = facts;
    const input = personaInputSchema.safeParse({
      ...Object.fromEntries(new FormData(form)),
      ...chosen,
    });
    if (!input.success) {
      refuse(problemOf(input.error.issues, kept), form);
      return;
    }
    setProblem(null);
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
      setProblem({ words: result.message });
      return;
    }
    setOpen(false);
    saved(persona?.id);
  };
  const sections: Section[] = [
    ...(rows.some((row) => row.guide === null) ? (["none"] as const) : []),
    ...personaTopics,
  ];
  // Each section's facts, numbered in it, and those the search shows: while
  // searching, only the sections holding a fact it found.
  const { found } = search;
  const listed = sections.flatMap((section) => {
    const all = rows
      .filter((row) => sectionOf(row) === section)
      .map((row, index) => ({ row, place: index + 1 }));
    const shown =
      found === null ? all : all.filter(({ row }) => found.includes(row.key));
    return found !== null && shown.length === 0
      ? []
      : [{ section, all, shown }];
  });
  const matched = listed.reduce((sum, each) => sum + each.shown.length, 0);
  const unfiled = rows.filter((row) => row.guide === null).length;
  const problemId = idOf("problem");
  // The field or fact refused, marked as wrong until the next try.
  const wrong = (field: string) =>
    problem?.field === field
      ? {
          "aria-invalid": true as const,
          "aria-describedby": problemId,
        }
      : {};
  const wrongRow = (row: FactRow) =>
    problem?.row === row.key
      ? {
          "aria-invalid": true as const,
          "aria-describedby": problemId,
        }
      : {};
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
              ? "A fictional person participants can play, the same in its Open, Reserved, and Distracted variants."
              : `Saves as revision ${persona.version + 1}. Interviews keep revision ${persona.version}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Form
            id={formId}
            aria-label={
              persona === undefined ? "New persona" : `Edit ${persona.name}`
            }
            autoComplete="off"
            // The persona's own check says what to fix, on whichever tab it is.
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) {
                void save(event.currentTarget);
              }
            }}
          >
            <Tabs
              keepMounted
              value={part}
              onValueChange={(next) => {
                setPart(next === "facts" ? "facts" : "profile");
              }}
            >
              <TabsList aria-label="Persona" fullWidth>
                <TabsTrigger value="profile">Profile</TabsTrigger>
                <TabsTrigger value="facts" id={idOf("facts-tab")}>
                  {`Facts · ${rows.length}`}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="profile">
                <FieldGroup>
                  <div {...stylex.props(styles.pair)}>
                    <Field>
                      <FieldLabel>Name</FieldLabel>
                      <Input
                        name="name"
                        required
                        maxLength={80}
                        defaultValue={persona?.name}
                        {...wrong("name")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Job title</FieldLabel>
                      <Input
                        name="title"
                        maxLength={80}
                        defaultValue={persona?.title}
                        {...wrong("title")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Company</FieldLabel>
                      <Input
                        name="company"
                        maxLength={80}
                        defaultValue={persona?.company}
                        {...wrong("company")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Team</FieldLabel>
                      <Input
                        name="team"
                        maxLength={80}
                        defaultValue={persona?.team}
                        {...wrong("team")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>Interview focus</FieldLabel>
                      <Choice
                        label="Interview focus"
                        name="kind"
                        items={kindItems}
                        defaultValue={persona?.kind ?? "own"}
                      />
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
                      {...wrong("background")}
                    />
                    <FieldDescription>
                      Context the participant needs to stay in character.
                      Stephen never sees this.
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </TabsContent>
              <TabsContent value="facts">
                <div {...stylex.props(styles.panel)}>
                  <Text size="sm" color="muted">
                    {`Up to ${maxPersonaFacts} clear, standalone facts, by topic. A fact’s depth sets its weight in the score.`}
                  </Text>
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
                  <FactTools
                    search={search}
                    facts={rows.map((row) => ({
                      key: row.key,
                      section: sectionOf(row),
                      text: row.text,
                    }))}
                    sections={listed.map(({ section }) => section)}
                  />
                  {found === null ? null : (
                    <FactSearchStatus
                      search={search}
                      found={matched}
                      total={rows.length}
                    />
                  )}
                  <Accordion multiple value={opened} onValueChange={setOpened}>
                    {listed.map(({ section, all, shown }) => {
                      const name = sectionWords(section);
                      let count = "";
                      if (found !== null) {
                        count = ` · ${shown.length} of ${all.length}`;
                      } else if (all.length > 0) {
                        count = ` · ${all.length}`;
                      }
                      return (
                        <AccordionItem key={section} value={section}>
                          <AccordionTrigger>{`${name}${count}`}</AccordionTrigger>
                          <AccordionContent>
                            <div {...stylex.props(styles.facts)}>
                              <Text size="xs" color="muted">
                                {section === "none"
                                  ? "Facts from an earlier revision. Give each one a topic, or leave them all without one."
                                  : topicHints[section]}
                              </Text>
                              {section === "none" && unfiled > 1 ? (
                                <Combobox
                                  aria-label={`Topic for all ${unfiled} facts without one`}
                                  triggerLabel={`Show the topics for all ${unfiled} facts without one`}
                                  placeholder={`File all ${unfiled} under…`}
                                  items={topicItems}
                                  value={null}
                                  style={styles.add}
                                  onValueChange={(value) => {
                                    const next = personaTopics.find(
                                      (each) => each === value
                                    );
                                    if (next !== undefined) {
                                      fileAll(next);
                                    }
                                  }}
                                />
                              ) : null}
                              {shown.map(({ row, place }) => {
                                const fact = factName(section, place);
                                return (
                                  <div
                                    key={row.key}
                                    {...stylex.props(styles.fact)}
                                  >
                                    <Textarea
                                      id={idOf(`fact-${row.key}`)}
                                      aria-label={capital(fact)}
                                      rows={1}
                                      value={row.text}
                                      maxLength={500}
                                      style={styles.words}
                                      {...(row.guide === null
                                        ? {}
                                        : wrongRow(row))}
                                      onKeyDown={(event) => {
                                        // One fact is one line: Enter never breaks it, nor sends the form.
                                        if (
                                          event.key === "Enter" &&
                                          !event.nativeEvent.isComposing
                                        ) {
                                          event.preventDefault();
                                        }
                                      }}
                                      onChange={(event) => {
                                        edit(row.key, {
                                          text: event.currentTarget.value,
                                        });
                                      }}
                                    />
                                    <Combobox
                                      id={idOf(`topic-${row.key}`)}
                                      aria-label={`Topic for ${fact}`}
                                      triggerLabel={`Show the topics for ${fact}`}
                                      placeholder="Choose topic"
                                      items={topicItems}
                                      value={row.guide?.topic ?? null}
                                      style={styles.choice}
                                      aria-invalid={
                                        row.guide === null &&
                                        problem?.row === row.key
                                      }
                                      onValueChange={(value) => {
                                        const next = personaTopics.find(
                                          (each) => each === value
                                        );
                                        if (next !== undefined) {
                                          move(row, next);
                                        }
                                      }}
                                    />
                                    <Choice
                                      label={`Depth for ${fact}`}
                                      items={depthItems}
                                      disabled={row.guide === null}
                                      value={row.guide?.depth ?? ""}
                                      onValueChange={(value) => {
                                        const depth = factDepths.find(
                                          (each) => each === value
                                        );
                                        if (depth !== undefined && row.guide) {
                                          edit(row.key, {
                                            guide: { ...row.guide, depth },
                                          });
                                        }
                                      }}
                                    />
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Remove ${fact}`}
                                      onClick={() => {
                                        remove(row);
                                      }}
                                    >
                                      <Icon icon={TrashIcon} />
                                    </Button>
                                  </div>
                                );
                              })}
                              {section === "none" ? null : (
                                <Button
                                  type="button"
                                  id={idOf(`add-${section}`)}
                                  variant="outline"
                                  size="sm"
                                  aria-label={`Add fact to ${topicWords[section]}`}
                                  disabled={rows.length >= maxPersonaFacts}
                                  style={styles.add}
                                  onClick={() => {
                                    add(section);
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
                </div>
              </TabsContent>
            </Tabs>
          </Form>
        </DialogBody>
        {problem === null ? null : (
          <Alert variant="destructive" id={problemId} style={styles.problem}>
            <AlertTitle>{problem.words}</AlertTitle>
          </Alert>
        )}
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
          <Button type="submit" form={formId} disabled={busy}>
            {persona === undefined
              ? "Create persona"
              : `Save revision ${persona.version + 1}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
