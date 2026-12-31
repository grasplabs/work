import type { App } from "@grasp-os/shared/apps";
import type { ChatWork } from "@grasp-os/shared/chat";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { notLoadedText } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";
import { takesPointer } from "./over-log.tsx";

// While a chat's agent builds Apps and workflows: what is read of them
// (`useChatBuilds`), the Apps and workflows whose drafts it worked on, as
// the chat's follow sends them (`ChatUpdate.worked`), which an App's
// workspace previews (apps/app-workspace.tsx) and a workflow's page draws.

/** The person's Apps and workflows, as read. */
interface Lists {
  apps: App[];
  workflows: WorkflowResource[];
}

/** Those, and what the chat worked on, as its follow last sent it. */
interface Builds extends Lists {
  worked: readonly ChatWork[];
}

/**
 * The person's Apps and workflows, read after what the chat worked on
 * came: an App or workflow it names was made before it named it, so the
 * lists hold every one that is still there and the person's, one Build it
 * made a moment ago too, and `workOf` leaves out only what is gone or no
 * longer theirs. Outside the component, as the React Compiler can't
 * compile `try`.
 */
const readLists = async (core: CoreConnection): Promise<Loaded<Lists>> => {
  try {
    const { apps, workflows } = await core.withSession(
      async (session) => {
        const [listed, flows] = await Promise.all([
          session.apps.list(),
          session.workflowResources.list(),
        ]);
        return { apps: listed, workflows: flows };
      },
      undefined,
      { repeatable: true }
    );
    return { state: "ready", data: { apps, workflows } };
  } catch (error) {
    return { state: "refused", message: failureText(error) };
  }
};

/** A read of the builds that came back without them. */
type BuildsFailed = Exclude<Loaded<Lists>, { state: "ready" }>;

/** What the chat's builds read. */
export interface ChatBuildsRead {
  /**
   * The latest builds read; undefined until a read succeeds. A read that
   * fails later leaves them, so the App being built stays in view.
   */
  builds: Builds | undefined;
  /** Why the latest read failed; undefined once one succeeds. */
  failure: BuildsFailed | undefined;
  /** Whether a read the person asked for is under way. */
  retrying: boolean;
  /** Reads the builds again, as after a failed read. */
  retry: () => void;
}

/**
 * What the chat worked on (`worked`, as its follow sends it), with the
 * person's Apps and workflows, which name it: read again whenever the
 * agent stops working (`running` turns false) or works on another one, and
 * when the person asks again, whatever the agent does. Each of its writes
 * changes `worked`, and reads nothing.
 */
export const useChatBuilds = (
  /** The chat; none while it is found, and nothing is read. */
  chatId: string | undefined,
  running: boolean,
  worked: readonly ChatWork[]
): ChatBuildsRead => {
  // Each answer with the chat it is of: another chat's never shows.
  const [answer, setAnswer] = useState<{
    chatId: string;
    lists?: Lists;
    failure?: BuildsFailed;
  }>();
  const ofChat = answer?.chatId === chatId ? answer : undefined;
  const lists = ofChat?.lists;
  const failure = ofChat?.failure;
  const [reads, setReads] = useState(0);
  // The read the person asked for last, until it ends.
  const [retried, setRetried] = useState<number>();
  // Only the latest read shows, whichever ends last.
  const latest = useRef(0);
  // The chat the reads are of: another one starts afresh.
  const readFor = useRef<string | null>(null);
  // The reads asked for (again after a failure) done so far: those go whether the agent works or not.
  const handledReads = useRef(0);
  // What the chat worked on, by ID alone, now and as of the last read: a
  // new one is read whether the agent works or not. None before the first.
  const named = worked
    .map(({ kind, id }) => `${kind} ${id}`)
    .toSorted()
    .join("\n");
  const handledNamed = useRef<string | null>(null);
  const core = useCore();
  useEffect(() => {
    // A read under way for a chat no longer shown never lands.
    if ((chatId ?? null) !== readFor.current) {
      readFor.current = chatId ?? null;
      latest.current += 1;
      handledReads.current = -1;
    }
    if (chatId === undefined) {
      return;
    }
    if (
      running &&
      reads === handledReads.current &&
      named === handledNamed.current
    ) {
      return;
    }
    handledReads.current = reads;
    handledNamed.current = named;
    latest.current += 1;
    const read = latest.current;
    const load = async (): Promise<void> => {
      const found = await readLists(core);
      if (latest.current !== read) {
        return;
      }
      setRetried(undefined);
      if (found.state === "ready") {
        setAnswer({ chatId, lists: found.data });
      } else {
        // A read that fails later leaves the lists read before.
        setAnswer((before) => ({
          chatId,
          ...(before?.chatId === chatId && before.lists !== undefined
            ? { lists: before.lists }
            : {}),
          failure: found,
        }));
      }
    };
    void load();
  }, [core, chatId, running, reads, named]);
  return {
    builds: lists && { ...lists, worked },
    failure,
    retrying: retried !== undefined,
    retry: () => {
      setRetried(reads + 1);
      setReads(reads + 1);
    },
  };
};

/**
 * Why the builds didn't load, beside the chat, and a way to read them
 * again: the App being built would otherwise be missing without a word.
 */
export const BuildsFailure = ({ read }: { read: ChatBuildsRead }) => {
  const { t, i18n } = useLingui();
  const { failure, retrying, retry } = read;
  if (failure === undefined) {
    return null;
  }
  return (
    <div {...stylex.props(takesPointer)}>
      <Alert variant="warning">
        <AlertTitle>
          <Trans>The Apps this chat builds didn&apos;t load.</Trans>
        </AlertTitle>
        {/* Gone while trying, so the alert is announced again if it fails again. */}
        {retrying ? null : (
          <AlertDescription>{notLoadedText(failure, i18n)}</AlertDescription>
        )}
        <AlertAction>
          <Button
            disabled={retrying}
            onClick={retry}
            size="sm"
            variant="outline"
          >
            {retrying ? t`Trying again…` : t`Try again`}
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
};

/** An App or a workflow the chat's agent worked on, with its name. */
export interface NamedWork {
  work: ChatWork;
  name: string;
}

/**
 * What the chat worked on, as core lists it in the latest builds read;
 * none until one succeeds. Only what the person's own lists hold, by its
 * name there: never one removed since, or one they lost, which core lists
 * by its ID alone. Not an archived App, which has no preview.
 */
export const workOf = ({ builds }: ChatBuildsRead): NamedWork[] => {
  if (builds === undefined) {
    return [];
  }
  const apps = new Map<string, App>(builds.apps.map((app) => [app.id, app]));
  const workflows = new Map<string, string>(
    builds.workflows.map(({ id, name }) => [id, name])
  );
  return builds.worked.flatMap((work) => {
    if (work.kind === "workflow") {
      const name = workflows.get(work.id);
      return name === undefined ? [] : [{ work, name }];
    }
    const app = apps.get(work.id);
    return app === undefined || app.archived ? [] : [{ work, name: app.name }];
  });
};
