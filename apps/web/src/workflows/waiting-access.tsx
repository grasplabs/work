import type {
  WorkflowResource,
  WorkflowResourceVersion,
} from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ComponentProps } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { asksGone, uncoveredOf } from "../decisions/decision-asks.tsx";
import { OverPage } from "../frame/page-banner.tsx";
import { listedVersion, readVersion } from "./live-version.ts";
import type { WorkflowView } from "./page-search.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { servingApproval } from "./workflow-apps.ts";

// Published isn't yet able to run: core refuses each start while something
// the live version uses has no admin's approval (`workflow.binding_unapproved`).
// Its builders are told so as they publish it, with the way to What it may
// use, rather than by a first run that is refused; and wherever its page
// says how it stands, which never says Live while it can't run. Admins are
// asked by themselves (core's bindings/requests.ts), so nothing is asked for
// here. Read once for each version, for its builders and admins, and again
// after What it may use closes.
// A live version the page's own list lacks is read with its approvals
// (live-version.ts): not knowing what it uses is never taken as nothing.
// It says what waits, and never that a workflow can run: an approved
// connection can still have gone. Someone it asks to decide who can no longer
// answer is said apart, on its Settings too: no approval mends that, only
// its builder, in the step that asks them.

/** What of a workflow's live version waits for an admin's approval. */
export interface WaitingAccess {
  /** How many of the things it uses; undefined while that isn't known. */
  waiting: number | undefined;
  /** Whether an approval leaves out someone the live version asks to decide: its runs stop there. */
  leavesOut: boolean;
  /** Whether it asks someone to decide who can no longer answer, whatever is approved: its runs stop there. */
  asksGone: boolean;
  /** The workflow's ID, where its steps aren't what the page shows. */
  stepsOf: string | undefined;
  /** Whether it couldn't be read. */
  failed: boolean;
  /** Whether this version went live while the page was open, and whether as its first. */
  published: "first" | "again" | undefined;
  again: () => void;
}

export const useWaitingAccess = ({
  resource: { id, role, currentVersion: live },
  versions,
  admin,
  view,
  section,
}: {
  resource: Pick<WorkflowResource, "id" | "role" | "currentVersion">;
  /** Its versions as the page read them, each with what it uses. */
  versions: Loaded<WorkflowResourceVersion[]>;
  admin: boolean;
  /** What the page shows. */
  view: WorkflowView | undefined;
  /** The section open: What it may use reads what waits itself. */
  section: WorkflowSettingsSection | undefined;
}): WaitingAccess => {
  const [seen, setSeen] = useState(live);
  const [published, setPublished] = useState<"first" | "again">();
  if (live !== seen) {
    setSeen(live);
    if (live !== null) {
      setPublished(seen === null ? "first" : "again");
    }
  }
  const known = listedVersion(versions, live);
  const usesNothing = known?.bindings.length === 0;
  const reads = role === "builder" || admin;
  const wanted = live !== null && reads && section !== "files" && !usesNothing;
  // By the version alone: the page's versions landing later read nothing again.
  const { loaded, current, again } = useHeldCoreRead(
    wanted ? `${id}/${live}` : "none",
    async (session) => {
      if (!wanted) {
        return { waiting: 0, leavesOut: false, asksGone: false };
      }
      const [version, approvals, asks] = await Promise.all([
        known ?? readVersion(session, id, live),
        session.bindingApprovals.list({ type: "workflow", id }),
        session.bindingApprovals.asks(id),
      ]);
      return {
        waiting: version.bindings.filter(
          (binding) =>
            servingApproval(binding, version.version, approvals) === undefined
        ).length,
        leavesOut: asks.some(
          (each) =>
            each.version === live &&
            each.approval !== null &&
            uncoveredOf(each).length > 0
        ),
        asksGone: asks.some((each) => each.version === live && asksGone(each)),
      };
    }
  );
  const read = wanted && current ? loaded : undefined;
  const found = read?.state === "ready" ? read.data : undefined;
  return {
    waiting: usesNothing ? 0 : found?.waiting,
    leavesOut: found?.leavesOut === true,
    asksGone: found?.asksGone === true,
    stepsOf: view === undefined ? undefined : id,
    failed: read !== undefined && read.state !== "ready",
    published,
    again,
  };
};

/** That the live version asks someone who can no longer answer, and the way to its steps. */
const AsksGoneNotice = ({ stepsOf }: Pick<WaitingAccess, "stepsOf">) => {
  const { t } = useLingui();
  return (
    <OverPage>
      <Alert appearance="banner" variant="warning">
        <AlertTitle>
          {t`Published, but it asks someone who can no longer answer`}
        </AlertTitle>
        <AlertDescription>
          {t`Runs stop when they ask them. Change who decides in that step, then publish again.`}
        </AlertDescription>
        {stepsOf === undefined ? null : (
          <AlertAction>
            <Button asChild size="xs" variant="outline">
              <Link params={{ workflow: stepsOf }} to="/workflows/$workflow">
                {t`See the steps on the canvas`}
              </Link>
            </Button>
          </AlertAction>
        )}
      </Alert>
    </OverPage>
  );
};

/** Over the page, once a version is published: that something it uses waits, and the way to it. */
const WaitsNotice = ({
  access: { waiting, leavesOut, failed, published, again },
  admin,
  onFiles,
  byHand,
  onStarts,
}: {
  access: WaitingAccess;
  /** Whether the reader is an admin, who approves it. */
  admin: boolean;
  /** Opens What it may use. */
  onFiles: () => void;
  /** Whether nothing but a person starts it yet. */
  byHand: boolean;
  /** Opens what starts it. */
  onStarts: () => void;
}) => {
  const { t } = useLingui();
  const [closed, setClosed] = useState(false);
  if (published === undefined || (waiting === undefined && !failed)) {
    return null;
  }
  if (waiting === 0 && !leavesOut) {
    // Ready: the way on, once, for one that only people start.
    return published === "first" && byHand && !closed ? (
      <OverPage>
        <Alert
          appearance="banner"
          onClose={() => {
            setClosed(true);
          }}
          variant="success"
        >
          <AlertTitle>{t`Published and ready to run`}</AlertTitle>
          <AlertDescription>
            {t`People start it by hand. It can start by itself too.`}
          </AlertDescription>
          <AlertAction>
            <Button onClick={onStarts} size="xs" variant="outline">
              {t`Choose what starts it`}
            </Button>
          </AlertAction>
        </Alert>
      </OverPage>
    ) : null;
  }
  // One approval for each thing it uses: an AI model, a connection, who decides.
  const approvals = waiting ?? 0;
  const needs = admin
    ? plural(approvals, {
        one: "It still needs # approval, which you can give.",
        other: "It still needs # approvals, which you can give.",
      })
    : plural(approvals, {
        one: "It still needs # approval from an admin. Admins see it on Home.",
        other:
          "It still needs # approvals from an admin. Admins see them on Home.",
      });
  // It starts, and stops as it asks who was left out: said as what it is.
  const said =
    waiting === 0
      ? {
          title: t`Published, but its approval leaves someone out`,
          about: t`Runs stop when they ask someone who isn't included.`,
        }
      : { title: t`Published, but it can't run yet`, about: needs };
  return (
    <OverPage>
      <Alert appearance="banner" variant="warning">
        <AlertTitle>
          {failed ? t`Grasp couldn't check whether it can run yet` : said.title}
        </AlertTitle>
        {failed ? null : <AlertDescription>{said.about}</AlertDescription>}
        <AlertAction>
          {failed ? (
            <Button onClick={again} size="xs" variant="outline">
              {t`Try again`}
            </Button>
          ) : (
            <Button onClick={onFiles} size="xs" variant="outline">
              {t`See what it needs`}
            </Button>
          )}
        </AlertAction>
      </Alert>
    </OverPage>
  );
};

/**
 * Over the page: what a version just published waits for, and, wherever it
 * was read (its Settings too), that it asks someone who can no longer
 * answer.
 */
export const WaitingAccessNotice = (
  props: ComponentProps<typeof WaitsNotice>
) => {
  const { asksGone: gone, stepsOf } = props.access;
  return (
    <>
      <WaitsNotice {...props} />
      {gone ? <AsksGoneNotice stepsOf={stepsOf} /> : null}
    </>
  );
};
