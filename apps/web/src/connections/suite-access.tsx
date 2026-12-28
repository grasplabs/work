import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import type { ToolClassSetting } from "@grasp-os/shared/tool-classes";
import { Alert } from "@grasp-os/ui/components/alert";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Switch } from "@grasp-os/ui/components/switch";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { useSavedSwitch } from "../hooks/use-saved-switch.ts";
import { useChange } from "./use-change.ts";

// What Grasp may ask Microsoft 365 and Google Workspace for, for the whole
// company (core's connections/tool-classes.ts), on each suite's own page and
// for admins alone: one set of switches for both. What each tool may do in
// chats is chosen above it, on each connection.

const styles = stylex.create({
  section: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
  },
});

/** Each permission's name; core's `classOffForAgent` calls them the same. */
const names = {
  "read-own": msg`Read own mail, calendar and files`,
  "read-company": msg`Read shared mail, calendars and files`,
  "change-own": msg`Change own mail, calendar and files`,
  "change-company": msg`Change shared files, lists and tasks`,
  "reach-others": msg`Send mail and messages to others`,
  "read-others": msg`Read Teams chats and meetings`,
} as const satisfies Record<CompanyToolClass, MessageDescriptor>;

const details: Partial<Record<CompanyToolClass, MessageDescriptor>> = {
  "reach-others": msg`Shows every recipient before sending.`,
  "read-others": msg`Only chats and meetings the person was in.`,
};

const Permission = ({
  setting: { toolClass, audience },
  busy,
  onSave,
}: {
  setting: ToolClassSetting;
  busy: boolean;
  onSave: (toolClass: CompanyToolClass, on: boolean) => Promise<void>;
}) => {
  const { i18n } = useLingui();
  const detail = details[toolClass];
  const permission = useSavedSwitch(audience.who !== "nobody", async (on) => {
    await onSave(toolClass, on);
  });
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel>{i18n._(names[toolClass])}</FieldLabel>
        {detail === undefined ? null : (
          <FieldDescription>{i18n._(detail)}</FieldDescription>
        )}
      </FieldContent>
      <Switch {...permission} readOnly={busy} />
    </Field>
  );
};

export const SuiteAccess = ({
  settings,
  otherSuite,
  readTools,
}: {
  settings: readonly ToolClassSetting[];
  /** The other suite these count for, by name, where the company has it. */
  otherSuite: string | undefined;
  /** Reads the page's tools again: one may be on or off now. */
  readTools: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const id = useId();
  const { busy, change, failure } = useChange();
  const save = async (
    toolClass: CompanyToolClass,
    on: boolean
  ): Promise<void> => {
    await change(async (session) => {
      await session.connections.setToolClass(toolClass, {
        who: on ? "everyone" : "nobody",
      });
      await readTools();
    });
  };
  return (
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <SectionHeader
        description={
          otherSuite === undefined
            ? undefined
            : t`A change here counts for ${otherSuite} too.`
        }
        id={id}
        title={t`Permissions Grasp asks for`}
        variant="group"
      />
      {failure === undefined ? null : (
        <Alert variant="destructive">{failure}</Alert>
      )}
      <div>
        {settings.map((setting) => (
          <Permission
            busy={busy}
            key={setting.toolClass}
            onSave={save}
            setting={setting}
          />
        ))}
      </div>
    </section>
  );
};
