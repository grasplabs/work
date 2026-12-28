import type { RunBookmark } from "@grasp-os/shared/brain-sources";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { loadFromCore } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** Keyed by run and, in the Brain inspector, the version being shown. */
export const RunBookmarkAction = ({
  runId,
  version,
  onChanged,
}: {
  runId: string;
  version?: number;
  onChanged?: () => void;
}) => {
  const core = useCore();
  const action = useCoreAction();
  const [bookmark, setBookmark] = useState<RunBookmark | null>();
  useEffect(() => {
    let current = true;
    void (async () => {
      const read = await loadFromCore(
        core,
        async (session) => await session.brainSources.runBookmark(runId)
      );
      if (current) {
        setBookmark(read.state === "ready" ? read.data : null);
      }
    })();
    return () => {
      current = false;
    };
  }, [core, runId]);

  if (bookmark === undefined) {
    return null;
  }
  const available =
    bookmark !== null &&
    (version === undefined || version === bookmark.version);
  const change = async () => {
    const next = await action.run(
      async (session) =>
        await session.brainSources.runBookmark(
          runId,
          available ? !bookmark.saved : undefined
        )
    );
    if (next !== undefined) {
      setBookmark(next);
      if (available) {
        onChanged?.();
      }
    }
  };
  let label = <Trans>Check again</Trans>;
  // The run's own result is there: only its copy in Brain, which arrives
  // after the run ends, isn't, or couldn't be checked.
  let description = (
    <Trans>
      This result can&apos;t be saved in Brain right now. After a run ends, it
      can take a moment to get there.
    </Trans>
  );
  if (available) {
    label = bookmark.saved ? (
      <Trans>Unsave</Trans>
    ) : (
      <Trans>Save privately</Trans>
    );
    description = bookmark.saved ? (
      <Trans>
        Saved privately for up to 30 days after the run ends, while you have
        access. Unsaving removes only the bookmark.
      </Trans>
    ) : (
      <Trans>
        Bookmark this searchable result in Brain for up to 30 days after the run
        ends, while you have access.
      </Trans>
    );
  }
  return (
    <div {...stylex.props(styles.row)}>
      <Button
        disabled={action.busy}
        onClick={() => {
          void change();
        }}
        size="sm"
        variant="outline"
      >
        {label}
      </Button>
      {available && bookmark.saved && version === undefined ? (
        <Button asChild size="sm" variant="ghost">
          <Link
            to="/brain/sources"
            search={{
              scope: "saved",
              producer: "run",
              id: runId,
              version: bookmark.version,
            }}
          >
            <Trans>View in Brain</Trans>
          </Link>
        </Button>
      ) : null}
      <Text color="muted" size="sm">
        {description}
      </Text>
      {action.failure === undefined ? null : (
        <ErrorText>{action.failure}</ErrorText>
      )}
    </div>
  );
};

export const RunResultBookmark = ({
  run,
  person,
}: {
  run: WorkflowResourceRun;
  person: string;
}) =>
  run.status === "completed" && run.principal === person ? (
    <RunBookmarkAction key={run.id} runId={run.id} />
  ) : null;
