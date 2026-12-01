import type {
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { useLingui } from "@lingui/react/macro";

import { PagePanel } from "../../frame/page-panel.tsx";
import { kindOf } from "./step-kinds.ts";

// Concept E's step panel (concept/workflow-canvas only), on Damsko's
// inspector pattern: pressing a step opens it beside the canvas in the
// frame's page panel, its head naming the step with its kind's tile and
// word, then one card a section: what it does, to change in the
// person's words, and how the last run left it. On the concept it
// changes the sample in the page's own state; a real one would write
// the draft (`use-workflow-draft.ts`) or ask Grasp's chat to.

/** What each field of a step's settings is called, and whether it takes a few lines. */
const useFields = () => {
  const { t } = useLingui();
  const fields: Readonly<
    Record<string, { label: string; long: boolean } | undefined>
  > = {
    app: { label: t`App`, long: false },
    action: { label: t`What it does there`, long: false },
    condition: { label: t`Go on when`, long: true },
    instructions: { label: t`Instructions for AI`, long: true },
    reason: { label: t`What it says when it stops`, long: true },
    items: { label: t`Repeat for`, long: false },
    who: { label: t`Who approves`, long: false },
    question: { label: t`What they are asked`, long: false },
    event: { label: t`Waits until`, long: false },
    timeout: { label: t`Gives up after`, long: false },
  };
  return fields;
};

/** How the last run left a step: its word and the status it is. */
const useRunWord = () => {
  const { t } = useLingui();
  return (state: TraceState | undefined) => {
    if (state === "reached") {
      return { word: t`Done`, variant: "success" } as const;
    }
    if (state === "failed") {
      return { word: t`Failed`, variant: "destructive" } as const;
    }
    if (state === "waiting") {
      return { word: t`Waiting`, variant: "warning" } as const;
    }
    if (state === "running") {
      return { word: t`Running`, variant: "info" } as const;
    }
    return { word: t`Not reached`, variant: "default" } as const;
  };
};

/** The open step, beside the canvas: its title and settings to change. */
export const StepPanel = ({
  task,
  settings,
  state,
  onTitle,
  onSetting,
  onRemove,
  onClose,
}: {
  task: DiagramTask;
  settings: Readonly<Record<string, string>>;
  /** How the last run left it. */
  state: TraceState | undefined;
  onTitle: (title: string) => void;
  onSetting: (key: string, value: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const fields = useFields();
  const runWord = useRunWord();
  const kind = kindOf(task);
  const ran = runWord(state);
  const label = t`Step`;
  return (
    <PagePanel
      label={label}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <SidePanel aria-label={label}>
        <SidePanelHeader
          actions={
            <Button onClick={onRemove} size="sm" variant="outline">
              {t`Remove step`}
            </Button>
          }
          icon={<IconTile icon={kind.icon} />}
          meta={[i18n._(kind.word)]}
          onClose={onClose}
          title={task.label ?? task.id}
        />
        <SidePanelContent>
          <SidePanelSection title={t`What it does`}>
            <FieldGroup>
              <Field name="title">
                <FieldLabel>{t`Title`}</FieldLabel>
                <Textarea
                  autoResize
                  onValueChange={onTitle}
                  rows={1}
                  value={task.label ?? ""}
                />
              </Field>
              {Object.entries(settings).map(([key, value]) => {
                const field = fields[key];
                if (field === undefined) {
                  return null;
                }
                return (
                  <Field key={key} name={key}>
                    <FieldLabel>{field.label}</FieldLabel>
                    {field.long ? (
                      <Textarea
                        autoResize
                        onValueChange={(next) => {
                          onSetting(key, next);
                        }}
                        rows={2}
                        value={value}
                      />
                    ) : (
                      <Input
                        onValueChange={(next) => {
                          onSetting(key, next);
                        }}
                        value={value}
                      />
                    )}
                  </Field>
                );
              })}
            </FieldGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Last run`}>
            <KeyValueList
              items={[
                {
                  id: "status",
                  label: t`This step`,
                  value: (
                    <Badge size="sm" variant={ran.variant}>
                      {ran.word}
                    </Badge>
                  ),
                },
              ]}
              orientation="horizontal"
            />
          </SidePanelSection>
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
