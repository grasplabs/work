import type { ViewedApp } from "@grasp-os/shared/apps";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import { DownloadIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useCore } from "../core/use-core.ts";
import { downloadText } from "../download.ts";
import { failureText } from "../errors/error-words.ts";
import { buildsApp } from "./app-role.ts";

// Exporting an App's definition from its page: its App's current sealed
// release and the workflow versions it binds, as the portable package core
// builds (`apps.exportPackage`, apps/definition-export.ts), saved as JSON for
// another deployment or `vp run package:definition` to take. Core builds
// it without secrets, audits each export and refuses it to anyone but the
// App's builders; a page offers it to them alone, and only once a version
// is current, as there is nothing to export before.

const styles = stylex.create({
  // Across the row it sits in, under its words and the button.
  across: { gridColumn: "1 / -1", justifySelf: "stretch" },
});

const nonSlug = /[^a-z0-9]+/gu;
const slugEnds = /^-|-$/gu;

/** The file a definition package is saved as: "invoices-v3.json". */
const fileName = (name: string, version: number): string => {
  const slug = name
    .toLowerCase()
    .replaceAll(nonSlug, "-")
    .replaceAll(slugEnds, "");
  return `${slug === "" ? "App" : slug}-v${version}.json`;
};

/** Whether the viewer may export `app`'s definition. */
const exportsDefinition = (
  app: Pick<ViewedApp, "role" | "currentVersion">
): boolean => buildsApp(app) && app.currentVersion !== null;

/** Saves the App's definition package, for its builders. */
export const ExportDefinition = ({ app }: { app: ViewedApp }) => {
  const { t } = useLingui();
  const core = useCore();
  const save = useAction(
    async () => {
      const definition = await core.withSession(
        async (session) => await session.apps.exportPackage(app.id),
        undefined,
        { repeatable: true }
      );
      downloadText(
        fileName(app.name, definition.app.version),
        JSON.stringify(definition, null, 2),
        "application/json"
      );
    },
    {
      loadingText: t`Exporting`,
      successText: t`Exported`,
      errorText: t`Could not export`,
    }
  );
  if (!exportsDefinition(app)) {
    return null;
  }
  // The error goes under the button, across the settings row it sits in.
  return (
    <>
      <Button
        errorText={save.labels.error}
        loadingText={save.labels.loading}
        onClick={() => {
          void save.run();
        }}
        status={save.status}
        size="sm"
        successText={save.labels.success}
        variant="outline"
      >
        <Icon icon={DownloadIcon} />
        {t`Export definition`}
      </Button>
      {save.error === undefined ? null : (
        <Alert style={styles.across} variant="destructive">
          <AlertDescription>{failureText(save.error)}</AlertDescription>
        </Alert>
      )}
    </>
  );
};
