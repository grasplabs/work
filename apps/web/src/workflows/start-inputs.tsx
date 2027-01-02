import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Text } from "@grasp-os/ui/components/text";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { humanized } from "../humanized.ts";
import { FactRow, GroupLine, SettingsGroup } from "../settings/section.tsx";
import { asksOf } from "./trigger-inputs.ts";
import type { Ask } from "./trigger-inputs.ts";

// What a run of a workflow is given as it starts, as its live version asks
// for it (`workflowResources.startForm`, the form Run fills in): a row each,
// its name and what it takes. Read as What it asks for opens, as Run's
// dialog reads it, never as the page loads. Its parameters
// (resource-params.tsx) are another thing, values its builders set once
// for every run; a workflow with inputs and no parameters showed nothing
// at all where people looked for what it asks for, so both stand there.

/** What each kind of input takes, in words, required or not: each a whole message. */
const kindWords = {
  text: {
    required: msg({ message: "Text", context: "what a workflow input takes" }),
    optional: msg({
      message: "Text, optional",
      context: "what a workflow input takes",
    }),
  },
  number: {
    required: msg({
      message: "A number",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "A number, optional",
      context: "what a workflow input takes",
    }),
  },
  yes: {
    required: msg({
      message: "Yes or no",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "Yes or no, optional",
      context: "what a workflow input takes",
    }),
  },
  choice: {
    required: msg({
      message: "One of a few choices",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "One of a few choices, optional",
      context: "what a workflow input takes",
    }),
  },
  person: {
    required: msg({
      message: "A person or team",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "A person or team, optional",
      context: "what a workflow input takes",
    }),
  },
  date: {
    required: msg({
      message: "A date",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "A date, optional",
      context: "what a workflow input takes",
    }),
  },
  money: {
    required: msg({
      message: "An amount of money",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "An amount of money, optional",
      context: "what a workflow input takes",
    }),
  },
  list: {
    required: msg({
      message: "A list",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "A list, optional",
      context: "what a workflow input takes",
    }),
  },
  details: {
    required: msg({
      message: "Several details",
      context: "what a workflow input takes",
    }),
    optional: msg({
      message: "Several details, optional",
      context: "what a workflow input takes",
    }),
  },
} satisfies Record<
  string,
  { required: MessageDescriptor; optional: MessageDescriptor }
>;

/** Which of the words above say what `ask` takes. */
const kindOf = ({ person, shape }: Ask): keyof typeof kindWords => {
  if (person) {
    return "person";
  }
  return shape.kind === "group" ||
    shape.kind === "any" ||
    shape.kind === "fixed"
    ? "details"
    : shape.kind;
};

/** The rows of a live version's inputs, or one calm line. */
const InputRows = ({ form }: { form: WorkflowStartForm }) => {
  const { t, i18n } = useLingui();
  const asks = asksOf(form.args);
  if (asks === undefined) {
    return <GroupLine>{t`A run starts with one value.`}</GroupLine>;
  }
  if (asks.length === 0) {
    return <GroupLine>{t`A run asks for nothing to start.`}</GroupLine>;
  }
  return (
    <FieldGroup controls="fit">
      {asks.map((ask) => {
        const words = kindWords[kindOf(ask)];
        return (
          <FactRow key={ask.name} label={humanized(ask.name)}>
            <Text as="span" color="muted" size="sm">
              {i18n._(ask.required ? words.required : words.optional)}
            </Text>
          </FactRow>
        );
      })}
    </FieldGroup>
  );
};

/** A live version's start form, read as this shows. */
const LiveInputs = ({ workflow, live }: { workflow: string; live: number }) => {
  // Read here, not by the page's loaders: Try again reads it again.
  const { loaded: form, again } = useHeldCoreRead(
    `${workflow}/${live}`,
    async (session) => await session.workflowResources.startForm(workflow)
  );
  if (form === undefined) {
    return <LoadingLines lines={2} />;
  }
  return form.state === "ready" ? (
    <InputRows form={form.data} />
  ) : (
    <NotLoadedState again={again} page={form} />
  );
};

/** The inputs a run of the workflow's live version starts with. */
export const StartInputs = ({
  workflow,
  live,
  editable,
}: {
  workflow: string;
  /** Its live version; null before the first. */
  live: number | null;
  /** Whether the reader builds it, and so can publish it. */
  editable: boolean;
}) => {
  const { t } = useLingui();
  const unpublished = editable
    ? t`Publish it to see what a run asks for.`
    : t`It isn't published yet.`;
  return (
    <SettingsGroup
      flush
      headOnEdge
      info={t`What a run is given as it starts, by hand or by a trigger, as its live version asks for it.`}
      title={t`Inputs`}
    >
      {live === null ? (
        <GroupLine>{unpublished}</GroupLine>
      ) : (
        <LiveInputs live={live} workflow={workflow} />
      )}
    </SettingsGroup>
  );
};
