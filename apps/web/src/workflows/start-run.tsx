import { roleSchema } from "@grasp-os/shared/roles";
import type {
  WorkflowStartForm,
  WorkflowStartPeople,
} from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogClose,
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
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useState } from "react";
import type { ReactElement } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { roleLabel } from "../labels.ts";
import { usePeopleApart } from "../people/people-apart.ts";
import type { PeopleApart } from "../people/people-apart.ts";
import { subjectKey } from "../people/people-teams-picker.tsx";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { useCore } from "../use-core.ts";
import { inputSketchOf, startFieldsOf, startInputOf } from "./start-input.ts";
import type {
  StartField,
  StartFieldProblem,
  StartValues,
} from "./start-input.ts";
import { isUnapprovedStart, ToApprovals } from "./unapproved-start.tsx";

// Starting a workflow by hand from its page (GRA-1305), as the person
// who presses Start: a run at the version core says a start runs, with a
// form for its input from that version's schema
// (`workflowResources.startForm`, start-input.ts). A field that takes a
// person is picked from the organization's people, teams and roles: core
// gives the people and teams (`workflowResources.startPeople`, a read it
// records) only once the dialog opens on such a form, never as the page
// loads. Offered to anyone with a role in the workflow, who may start it;
// core decides again on the start, and what it refuses is said in the
// dialog. A start carries a key made for the input it sends, sent again
// with the same input, so pressing again after a lost answer starts
// nothing twice; input changed since is another start, under a new key.

/** What a start started, as the dialog says it. */
interface Started {
  kind: "listed";
  /** The run it started, where the page can open it. */
  runId?: string;
}

/**
 * How Run shows: its icon alone, named in its tooltip, after a separator
 * drawn with it (the canvas's toolbar), or its icon and its word (where
 * nothing is drawn yet).
 */
export type RunFace = "icon" | "words";

const styles = stylex.create({
  form: { display: "grid", rowGap: space["4"] },
});

/** What is said under a field whose value can't be sent. */
const useProblemText = () => {
  const { t } = useLingui();
  return (problem: StartFieldProblem): string => {
    if (problem === "missing") {
      return t`Fill this in.`;
    }
    return problem === "integer" ? t`Type a whole number.` : t`Type a number.`;
  };
};

/**
 * Whom a field that takes a person may name, as a search's items: the
 * people (told apart from a namesake), the teams, and everyone with a
 * role, each under the key a start's input names it by (`subjectKey`). A
 * group with nobody in it (an organization without teams) has no heading.
 */
const usePickable = () => {
  const { t } = useLingui();
  return (people: PeopleAndTeams | null, apart: PeopleApart): ComboboxItems =>
    [
      {
        type: "group" as const,
        label: t`People`,
        items: (people?.people ?? []).map((person) => ({
          value: subjectKey({ type: "person", id: person.id }),
          label: apart.named(person),
        })),
      },
      {
        type: "group" as const,
        label: t`Teams`,
        items: (people?.teams ?? []).map((team) => ({
          value: subjectKey({ type: "team", id: team.id }),
          label: team.name,
        })),
      },
      {
        type: "group" as const,
        label: t`Roles`,
        items: roleSchema.options.map((role) => {
          const name = roleLabel(role);
          return {
            value: subjectKey({ type: "role", id: role }),
            label: t`Everyone with the ${name} role`,
          };
        }),
      },
    ].filter((group) => group.items.length > 0);
};

/** One input field, as `field` asks for it. */
const FieldInput = ({
  field,
  value,
  people,
  onChange,
}: {
  field: StartField;
  value: string | boolean | undefined;
  /** Whom a field that takes a person may name, as core gave them. */
  people: PeopleAndTeams | null;
  onChange: (value: string | boolean) => void;
}) => {
  const { t } = useLingui();
  const apart = usePeopleApart(people?.people ?? []);
  const pickable = usePickable();
  const text = typeof value === "string" ? value : "";
  switch (field.kind) {
    case "person": {
      // Picked from the organization's people, teams and roles, as a
      // search; emptying its words picks nobody again (the Combobox's
      // own clearing). Core checks the start's input again.
      return (
        <Combobox
          items={pickable(people, apart)}
          onValueChange={(chosen) => {
            onChange(chosen ?? "");
          }}
          placeholder={t`Search people, teams and roles`}
          value={text === "" ? null : text}
        >
          <ComboboxEmpty>{t`Nobody has that name.`}</ComboboxEmpty>
        </Combobox>
      );
    }
    case "yes": {
      return (
        <Checkbox
          checked={value === true}
          onCheckedChange={(checked) => {
            onChange(checked === true);
          }}
        />
      );
    }
    case "choice": {
      return (
        <Select
          items={field.choices}
          onValueChange={(chosen) => {
            onChange(chosen ?? "");
          }}
          value={text === "" ? null : text}
        >
          <SelectTrigger>
            <SelectValue placeholder={t`Choose…`} />
          </SelectTrigger>
          <SelectContent />
        </Select>
      );
    }
    case "number": {
      return (
        <Input
          inputMode={field.integer ? "numeric" : "decimal"}
          onValueChange={(typed) => {
            onChange(typed);
          }}
          value={text}
        />
      );
    }
    case "text": {
      return (
        <Input
          onValueChange={(typed) => {
            onChange(typed);
          }}
          value={text}
        />
      );
    }
    default: {
      return field satisfies never;
    }
  }
};

/** Under an input typed as JSON: the fields the workflow's input takes, in one line. */
export const ExpectedInput = ({ keys }: { keys: readonly string[] }) => {
  const { t } = useLingui();
  const fields = formatList(keys);
  return <FieldDescription>{t`It takes ${fields}.`}</FieldDescription>;
};

/**
 * The Run button, and the dialog it opens: `fields` as a form, or JSON
 * when they are undefined;
 * `start` starts the run with the input and the dialog's key, and says
 * what it started.
 */
const StartDialog = ({
  description,
  version,
  fields,
  sketch,
  readPeople,
  start,
  onFiles,
  onOpenRun,
  face = "words",
}: {
  /** Opens a run beside the workflow's runs: "Open the run" once one started. */
  onOpenRun?: ((id: string) => void) | undefined;
  description: string;
  /** The version the form is for: another one live, it starts afresh. */
  version: number;
  fields: StartField[] | undefined;
  /** The input's shape, to start the JSON from: none when the page can't know it. */
  sketch?: { json: string; keys: string[] } | undefined;
  /** Reads whom a field that takes a person may name, as the dialog opens on one. */
  readPeople: () => Promise<PeopleAndTeams | null>;
  start: (input: unknown, key: string) => Promise<Started>;
  /** Shows the workflow's What it may use, where a refused binding is approved. */
  onFiles?: (() => void) | undefined;
  /** How its button shows. @default "words" */
  face?: RunFace;
}) => {
  const { t } = useLingui();
  const ids = useId();
  const runWord = t({
    message: "Run",
    context: "start a workflow's run by hand",
  });
  const problemText = useProblemText();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<StartValues>({});
  const [json, setJson] = useState(sketch?.json ?? "{}");
  const [problem, setProblem] = useState<{
    field: string;
    problem: StartFieldProblem;
  }>();
  const [failure, setFailure] = useState<string>();
  const [unapproved, setUnapproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<Started>();
  // The key the input last tried was sent under, sent again while the
  // input stays the same: a start whose answer was lost is answered
  // again, never made twice. Input changed since is another start.
  const [key, setKey] = useState<string>();
  const [people, setPeople] = useState<PeopleAndTeams | null>(null);
  const [formFor, setFormFor] = useState(version);
  if (formFor !== version) {
    // Another version went live: its form starts afresh, in place, so an
    // open dialog stays open.
    setFormFor(version);
    setValues({});
    setJson(sketch?.json ?? "{}");
    setProblem(undefined);
    setKey(undefined);
  }
  const takesPerson = fields?.some(({ kind }) => kind === "person") === true;

  const inputOf = ():
    | { ok: true; input: unknown }
    | { ok: false; failure?: string } => {
    if (fields !== undefined) {
      const taken = startInputOf(fields, values);
      if (!taken.ok) {
        setProblem({ field: taken.field, problem: taken.problem });
        return { ok: false };
      }
      return { ok: true, input: taken.input };
    }
    try {
      const parsed: unknown = JSON.parse(json);
      return { ok: true, input: parsed };
    } catch {
      return { ok: false, failure: t`The input isn't JSON.` };
    }
  };

  const submit = async (): Promise<void> => {
    setProblem(undefined);
    setFailure(undefined);
    setUnapproved(false);
    const taken = inputOf();
    if (!taken.ok) {
      setFailure(taken.failure);
      return;
    }
    setBusy(true);
    const sent = key ?? crypto.randomUUID();
    setKey(sent);
    try {
      setStarted(await start(taken.input, sent));
      // Another start is another run.
      setKey(undefined);
    } catch (error) {
      setFailure(changeFailureText(error));
      setUnapproved(isUnapprovedStart(error));
    }
    setBusy(false);
  };

  // Whom a field that takes a person may name: read only while open on a
  // form that names someone (including if a live update adds one in place).
  useEffect(() => {
    let stopped = false;
    if (open && takesPerson) {
      const read = async (): Promise<void> => {
        try {
          const given = await readPeople();
          if (!stopped) {
            setPeople(given);
          }
        } catch (error) {
          if (!stopped) {
            setFailure(failureText(error));
          }
        }
      };
      void read();
    }
    return () => {
      stopped = true;
    };
  }, [open, takesPerson, readPeople]);

  const formId = `${ids}-form`;
  const runId = started?.runId;
  return (
    <Dialog
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setStarted(undefined);
          setFailure(undefined);
          setUnapproved(false);
          setProblem(undefined);
        }
      }}
      open={open}
    >
      <DialogTrigger asChild>
        {face === "icon" ? (
          <Button aria-label={runWord} size="icon-sm" variant="outline">
            <Icon icon={PlayIcon} />
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <Icon icon={PlayIcon} />
            {runWord}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Start a run`}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            {...stylex.props(styles.form)}
          >
            {fields === undefined ? (
              <Field>
                <FieldLabel>{t`Input, as JSON`}</FieldLabel>
                <Textarea
                  mono
                  onValueChange={(typed) => {
                    setJson(typed);
                    setKey(undefined);
                  }}
                  spellCheck={false}
                  value={json}
                />
                {sketch === undefined ? null : (
                  <ExpectedInput keys={sketch.keys} />
                )}
              </Field>
            ) : (
              fields.map((field) => {
                const { name } = field;
                return (
                  <Field
                    {...(problem !== undefined && problem.field === name
                      ? { "data-invalid": true }
                      : {})}
                    key={name}
                  >
                    <FieldLabel>
                      {field.required ? name : t`${name} (optional)`}
                    </FieldLabel>
                    <FieldInput
                      field={field}
                      onChange={(value) => {
                        setValues({ ...values, [name]: value });
                        setKey(undefined);
                      }}
                      people={people}
                      value={values[name]}
                    />
                    {problem !== undefined && problem.field === name ? (
                      <ErrorText>{problemText(problem.problem)}</ErrorText>
                    ) : null}
                  </Field>
                );
              })
            )}
            <ErrorText>{failure}</ErrorText>
            {unapproved && onFiles !== undefined ? (
              <ToApprovals
                onFiles={() => {
                  setOpen(false);
                  onFiles();
                }}
              />
            ) : null}
            {started === undefined ? null : (
              <output>
                <Text size="sm">
                  {t`The run started. It is listed with the workflow's runs.`}
                </Text>
              </output>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Close`}</DialogClose>
          {/* Once started, the next step is to see it: Open the run takes
              Start's place, and Close closes as before. */}
          {runId !== undefined && onOpenRun !== undefined ? (
            <Button
              onClick={() => {
                setOpen(false);
                onOpenRun(runId);
              }}
            >
              {t`Open the run`}
            </Button>
          ) : (
            <Button disabled={busy} form={formId} type="submit">
              {busy ? t`Starting…` : t`Start the run`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/**
 * Start for independent workflow `workflow`, once core says how it starts;
 * why it can't when core couldn't say: in its tooltip, on the icon alone,
 * so it never stands as words in a toolbar. `onFiles` shows its Files and
 * apps.
 */
export const StartIndependentRun = ({
  workflow,
  live,
  onFiles,
  onOpenRun,
  onStarted,
  face = "words",
}: {
  workflow: string;
  /** The version live now: what Run starts is read again for each, in place, so a Run dialog already open stays open. None live, there is nothing to start. */
  live: number | null;
  onFiles?: () => void;
  /** Opens a run beside the workflow's runs. */
  onOpenRun?: (id: string) => void;
  /** Takes the run a start started, by its ID, before its runs are read again. */
  onStarted?: (id: string) => void;
  /** How its button shows. @default "words" */
  face?: RunFace;
}) => {
  const core = useCore();
  const router = useRouter();
  const { t } = useLingui();
  const [form, setForm] = useState<WorkflowStartForm>();
  const [unread, setUnread] = useState<string>();

  useEffect(() => {
    let stopped = false;
    const read = async (): Promise<void> => {
      if (live === null) {
        return;
      }
      try {
        const given = await core.withSession(
          async (session) =>
            await session.workflowResources.startForm(workflow),
          undefined,
          { repeatable: true }
        );
        if (!stopped) {
          setForm(given);
          setUnread(undefined);
        }
      } catch (error) {
        if (!stopped) {
          setUnread(failureText(error));
        }
      }
    };
    void read();
    return () => {
      stopped = true;
    };
  }, [core, workflow, live]);

  const readPeople = useCallback(
    async (): Promise<WorkflowStartPeople | null> =>
      await core.withSession(
        async (session) =>
          await session.workflowResources.startPeople(workflow),
        undefined,
        { repeatable: true }
      ),
    [core, workflow]
  );

  // In a toolbar, after a separator that stands only while it does.
  const placed = (button: ReactElement): ReactElement =>
    face === "icon" ? (
      <>
        <Separator decorative orientation="vertical" />
        {button}
      </>
    ) : (
      button
    );
  if (live === null) {
    return null;
  }
  if (unread !== undefined) {
    const why = t`Run isn't available: ${unread}`;
    return face === "icon" ? (
      placed(
        // Kept in reach, off, its tooltip saying why.
        <Button
          aria-label={t({
            message: "Run",
            context: "start a workflow's run by hand",
          })}
          disabled
          focusableWhenDisabled
          size="icon-sm"
          tooltip={why}
          variant="outline"
        >
          <Icon icon={PlayIcon} />
        </Button>
      )
    ) : (
      <ErrorText>{why}</ErrorText>
    );
  }
  const version = form?.version ?? null;
  if (version === null) {
    return null;
  }
  return placed(
    <StartDialog
      description={t`Starts version ${version} as you, with the input you give it.`}
      version={version}
      fields={startFieldsOf(form?.args)}
      sketch={inputSketchOf(form?.args)}
      readPeople={readPeople}
      face={face}
      onFiles={onFiles}
      onOpenRun={onOpenRun}
      start={async (input, key) => {
        // Keyed (`key`, a new one per start): core starts it once
        // however often it is asked, so it is asked again on the next
        // connection when the one it went on dropped.
        const started = await core.withSession(
          async (session) =>
            await session.workflowResources.start(workflow, {
              // The version the form was filled in for: core says so if
              // another went live meanwhile.
              expected: version,
              args: input,
              key,
            }),
          undefined,
          { repeatable: true }
        );
        onStarted?.(started.id);
        // Its runs, as core lists them now: the new one among them.
        await router.invalidate({ sync: true });
        return { kind: "listed", runId: started.id };
      }}
    />
  );
};
