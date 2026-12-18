import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import {
  flowAgreements,
  flowOpening,
  flowOpenings,
  flowPresets,
  flowProblemOf,
} from "@grasp-os/shared/onboarding-flow";
import type {
  FlowAgreement,
  FlowOpens,
  FlowPreset,
  FlowProblem,
  FlowStep,
  OnboardingFlow,
} from "@grasp-os/shared/onboarding-flow";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import {
  SortableList,
  SortableListHandle,
  SortableListItem,
} from "@grasp-os/ui/components/sortable-list";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { CommandFailure, useCommand } from "./commands.tsx";

const styles = stylex.create({
  // The page's parts, a step further apart than the lines within each.
  parts: { display: "flex", flexDirection: "column", gap: space["8"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  foot: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The switches at a readable width, each label its row's.
  switches: { display: "flex", flexDirection: "column", maxWidth: "36rem" },
  readable: { maxWidth: "36rem" },
  // The presets as wide as their words.
  presets: { width: "fit-content" },
  field: { flexGrow: 1 },
});

// An organization's Flow: how much onboarding it goes through, as Grasp's
// staff set it. Whether there is an onboarding at all, the admin's steps
// in order with each on or off, which of Grasp's own steps are asked of
// this company (the first conversation, and each agreement), and how its
// Grasp opens: as its admin finishes, or only on Grasp's go. Staff change
// a draft on the page: nothing reaches the company's Grasp until they
// save, which gives one command with the whole flow (`onboarding.flow`);
// taking all of it back gives it with none. No onboarding at all is a
// preset like the others: picking another one switches it back on. A
// preset leaves how it opens as it was. Beside the save, how the
// company's Grasp opens, in a sentence. A flow kept that its Grasp can't
// read is said to be so, and staff set it again from a preset they pick:
// nothing stands in for it until they save.

/** Each of the admin's steps, as staff read it. */
const stepWords: Record<FlowStep, string> = {
  welcome: "Welcome",
  ai: "AI setup",
  about: "How Grasp works",
  company: "Who’s who",
  sources: "Document sources",
  documents: "Documents",
  leads: "Team leads",
  interviews: "Interviews",
};

/** Each agreement Grasp can ask for, as the Steps page names them. */
const agreementWords: Record<FlowAgreement, string> = {
  processing: "Data processing agreement",
  assessment: "Risk assessment",
  council: "Works council",
};

/** The flows staff start from, in the order they are offered. */
const presets: { id: FlowPreset; name: string }[] = [
  { id: "full", name: "Full" },
  { id: "short", name: "Short" },
  { id: "setup", name: "Setup only" },
  { id: "none", name: "No onboarding" },
];

/** Why a flow can't be saved, in words. */
const problemWords: Record<FlowProblem, string> = {
  steps: "At least one step is missing from the list.",
  staff_list:
    "Team leads and Interviews depend on the staff list: turn on Who’s who and place it above them.",
};

/** Each way the company's Grasp can open, as staff choose it. */
const opensWords: Record<FlowOpens, string> = {
  finished: "When the admin finishes",
  go: "When Grasp approves",
};

/**
 * What staff are told under how its Grasp opens: who comes in until then;
 * where it opens at once, why, and that there is nothing to choose.
 */
const opensNote = (flow: OnboardingFlow): string => {
  if (!flow.on) {
    return "No onboarding: everyone signs in directly to the platform.";
  }
  return flowOpening(flow) === "at_once"
    ? "No admin steps are enabled: everyone signs in directly to the platform."
    : "Until then, only organization admins and Grasp staff can sign in, and invited people can only access their interview.";
};

/** How the company's Grasp opens in a flow, in a sentence. */
const openingWords: Record<ReturnType<typeof flowOpening>, string> = {
  finished:
    "Grasp opens when the organization’s admin finishes the last step, or immediately on save if they already have.",
  go: "Grasp opens only when Grasp staff approve it. After finishing the last step, the organization’s admin also waits for approval.",
  at_once:
    "Grasp opens immediately: everyone signs in directly to the platform.",
};

/** A setting turned on or off: its words, and the switch at the row's end. */
const Switched = ({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) => (
  <Field disabled={disabled} orientation="horizontal" style={styles.field}>
    <FieldLabel>{label}</FieldLabel>
    <Switch checked={checked} onCheckedChange={onChange} />
  </Field>
);

/** The admin's steps: each on or off, and moved by its handle, by hand or from the keyboard. */
const Steps = ({
  flow,
  disabled,
  onChange,
}: {
  flow: OnboardingFlow;
  disabled: boolean;
  onChange: (flow: OnboardingFlow) => void;
}) => (
  <SortableList
    aria-label="Admin onboarding steps, in order"
    disabled={disabled}
    onValueChange={(order) => {
      onChange({
        ...flow,
        steps: order.flatMap((id) =>
          flow.steps.filter((step) => step.id === id)
        ),
      });
    }}
    style={styles.readable}
    value={flow.steps.map(({ id }) => id)}
  >
    {flow.steps.map((step) => {
      const name = stepWords[step.id];
      return (
        <SortableListItem key={step.id} textValue={name} value={step.id}>
          <SortableListHandle aria-label={`Move ${name}`} />
          <Switched
            checked={step.on}
            disabled={disabled}
            label={name}
            onChange={(on) => {
              onChange({
                ...flow,
                steps: flow.steps.map((each) =>
                  each.id === step.id ? { ...each, on } : each
                ),
              });
            }}
          />
        </SortableListItem>
      );
    })}
  </SortableList>
);

/** Preset `id`, opening as `opens`: a preset leaves how the company's Grasp opens as it was. */
const presetFlow = (id: FlowPreset, opens: FlowOpens): OnboardingFlow => ({
  ...flowPresets[id],
  opens,
});

/** The preset `flow` is, as it stands, however it opens; none once it was changed by hand. */
const presetOf = (flow: OnboardingFlow): FlowPreset | undefined =>
  presets.find(
    ({ id }) =>
      JSON.stringify(presetFlow(id, flow.opens)) === JSON.stringify(flow)
  )?.id;

/** The presets to start from, one of them picked (`value`) where the flow is one. */
const Presets = ({
  value,
  disabled,
  onPick,
}: {
  value: FlowPreset | undefined;
  disabled: boolean;
  onPick: (preset: FlowPreset) => void;
}) => (
  <ToggleGroup
    aria-label="Onboarding preset"
    disabled={disabled}
    onValueChange={(next) => {
      const chosen = presets.find(({ id }) => id === next[0]);
      if (chosen !== undefined) {
        onPick(chosen.id);
      }
    }}
    size="sm"
    style={styles.presets}
    value={value === undefined ? [] : [value]}
  >
    {presets.map(({ id, name }) => (
      <ToggleGroupItem key={id} value={id}>
        {name}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

/** What staff are told of a flow kept that its Grasp can't read. */
const unreadableWords =
  "The flow saved in this organization’s Grasp can’t be read, so its interviews stay closed and its admin can’t continue setup. Pick a preset and save it to set the flow again.";

/**
 * An organization's Flow, on what its Grasp says it is now (`flow`; none
 * from a Grasp that keeps no flow yet, which can't take one either, and a
 * null flow where the one kept can't be read).
 */
export const OrgFlow = ({
  clientId,
  flow: kept,
}: {
  clientId: string;
  flow: AdminSnapshot["flow"];
}) => {
  const { busy, failure, give } = useCommand(clientId);
  // What staff changed and haven't saved; none while the page shows what is kept.
  const [draft, setDraft] = useState<OnboardingFlow | null>(null);
  if (kept === undefined) {
    return (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyTitle>Custom flow not supported yet</EmptyTitle>
          <EmptyDescription>
            This organization’s Grasp doesn’t support custom onboarding flows
            yet, so it runs the full onboarding. Deploy a newer release from
            Setup to configure it.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const saved = kept.flow;
  const unreadable =
    saved === null ? (
      <Alert live="polite" variant="warning">
        <AlertDescription>{unreadableWords}</AlertDescription>
      </Alert>
    ) : null;
  const flow = draft ?? saved;
  if (flow === null) {
    return (
      <div {...stylex.props(styles.parts)}>
        {unreadable}
        <Part aria-labelledby="how-much">
          <SectionHeader
            description="Start from a preset, then customize the steps and save."
            id="how-much"
            title="Onboarding preset"
            variant="group"
          />
          <Presets
            disabled={busy}
            onPick={(id) => {
              setDraft(flowPresets[id]);
            }}
            value={undefined}
          />
        </Part>
      </div>
    );
  }
  const preset = presetOf(flow);
  const problem = flow.on ? flowProblemOf(flow.steps) : null;
  const changed =
    draft !== null &&
    (saved === null || JSON.stringify(draft) !== JSON.stringify(saved));
  const save = async (next: OnboardingFlow | null) => {
    if (await give({ type: "onboarding.flow", payload: { flow: next } })) {
      setDraft(null);
    }
  };
  return (
    <div {...stylex.props(styles.parts)}>
      {unreadable}
      <Part aria-labelledby="how-much">
        <SectionHeader
          description={
            flow.on
              ? "Start from a preset, then customize the steps below."
              : "Onboarding is off. Pick a preset to turn steps back on."
          }
          id="how-much"
          title="Onboarding preset"
          variant="group"
        />
        <Presets
          disabled={busy}
          onPick={(id) => {
            setDraft(presetFlow(id, flow.opens));
          }}
          value={preset}
        />
      </Part>
      <Part aria-labelledby="admin-steps">
        <SectionHeader
          description={
            flow.on
              ? `${flow.steps.filter((step) => step.on).length} of ${flow.steps.length} enabled. The organization’s admin completes them in this order.`
              : "None enabled. The organization’s admin skips onboarding."
          }
          id="admin-steps"
          title="Organization admin steps"
          variant="group"
        />
        <Steps disabled={busy || !flow.on} flow={flow} onChange={setDraft} />
      </Part>
      <Part aria-labelledby="grasp-steps">
        <SectionHeader
          description="Interview links are held until every enabled agreement is complete."
          id="grasp-steps"
          title="Grasp steps"
          variant="group"
        />
        <div {...stylex.props(styles.switches)}>
          <Switched
            checked={flow.grasp.kickoff}
            disabled={busy || !flow.on}
            label="First conversation"
            onChange={(kickoff) => {
              setDraft({ ...flow, grasp: { ...flow.grasp, kickoff } });
            }}
          />
          {flowAgreements.map((agreement) => (
            <Switched
              checked={flow.grasp.agreements[agreement]}
              disabled={busy || !flow.on}
              key={agreement}
              label={agreementWords[agreement]}
              onChange={(on) => {
                setDraft({
                  ...flow,
                  grasp: {
                    ...flow.grasp,
                    agreements: { ...flow.grasp.agreements, [agreement]: on },
                  },
                });
              }}
            />
          ))}
        </div>
      </Part>
      <Part aria-labelledby="opens">
        <SectionHeader
          description={opensNote(flow)}
          id="opens"
          title="When Grasp opens"
          variant="group"
        />
        <ToggleGroup
          aria-label="When Grasp opens"
          disabled={busy || flowOpening(flow) === "at_once"}
          onValueChange={(next) => {
            const opens = flowOpenings.find((each) => each === next[0]);
            if (opens !== undefined) {
              setDraft({ ...flow, opens });
            }
          }}
          size="sm"
          style={styles.presets}
          value={[flow.opens]}
        >
          {flowOpenings.map((opens) => (
            <ToggleGroupItem key={opens} value={opens}>
              {opensWords[opens]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </Part>
      <div {...stylex.props(styles.foot)}>
        {problem === null ? null : (
          <Alert live="polite" variant="warning">
            <AlertDescription>{problemWords[problem]}</AlertDescription>
          </Alert>
        )}
        <CommandFailure failure={failure} />
        <div {...stylex.props(styles.row)}>
          <Button
            disabled={busy || !changed || problem !== null}
            onClick={() => {
              void save(flow);
            }}
          >
            Save flow
          </Button>
          {changed ? (
            <Button
              disabled={busy}
              onClick={() => {
                setDraft(null);
              }}
              variant="outline"
            >
              Discard changes
            </Button>
          ) : null}
          {kept.changed && !changed ? (
            <Button
              disabled={busy}
              onClick={() => {
                void save(null);
              }}
              variant="outline"
            >
              Reset to default flow
            </Button>
          ) : null}
          <Text color="muted" size="sm">
            {changed
              ? "Not saved yet: changes haven’t been sent to the organization’s Grasp."
              : "Saved in the organization’s Grasp."}
          </Text>
        </div>
        <Text color="muted" size="sm">
          {openingWords[flowOpening(flow)]}
        </Text>
      </div>
    </div>
  );
};
