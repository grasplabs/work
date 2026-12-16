/**
 * Platform's Readiness (apps/deployer/src/deploy/readiness.ts): a figure that says at a
 * glance whether anything stops onboarding, the checklist while a line
 * isn't ready (how far its required lines are, the open ones, the ready
 * ones folded), and the one-line banner across the frame while a required
 * line isn't ready.
 */
import type {
  CheckLink,
  CheckStatus,
  Readiness,
  ReadinessCheck,
} from "@grasp-os/shared/deployer/platform";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemDetail,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Stat } from "@grasp-os/ui/components/stat";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { PagePart } from "./page-part.tsx";
import { plural } from "./words.ts";

const styles = stylex.create({
  // How far the checklist has come, then its open lines, then the ready ones folded.
  checklist: { display: "flex", flexDirection: "column", gap: space["4"] },
});

/** Where Platform holds its checklist, for a link to it. */
export const readinessId = "readiness";

/** A check's status, as the checklist says it. */
const statusWords: Readonly<Record<CheckStatus, string>> = {
  ready: "Ready",
  blocked: "Blocked",
  waiting: "Waiting",
  not_configured: "Not configured",
};

const statusVariant: Readonly<
  Record<CheckStatus, "success" | "warning" | "default">
> = {
  ready: "success",
  blocked: "warning",
  waiting: "default",
  not_configured: "default",
};

/** Where each check leads, for its next step in the admin. */
const checkLinks: Readonly<
  Record<
    CheckLink,
    {
      label: string;
      to: "/platform/releases" | "/";
    }
  >
> = {
  releases: { label: "Open Releases", to: "/platform/releases" },
  organizations: { label: "Open Organizations", to: "/" },
};

/** A check's link, where its next step is done in the admin. */
const CheckLinkTo = ({ link }: { link: CheckLink }) => (
  <Button asChild size="sm" variant="ghost">
    <Link to={checkLinks[link].to}>{checkLinks[link].label}</Link>
  </Button>
);

const CheckRow = ({ check }: { check: ReadinessCheck }) => (
  <Item size="sm">
    <ItemContent>
      <ItemTitle>
        {check.title}
        {check.required ? null : <ItemDetail>Optional</ItemDetail>}
      </ItemTitle>
      <ItemDescription>{check.words}</ItemDescription>
    </ItemContent>
    <ItemActions>
      <Badge variant={statusVariant[check.status]}>
        {statusWords[check.status]}
      </Badge>
      {/* A ready line has nothing to do next. */}
      {check.link === undefined || check.status === "ready" ? null : (
        <CheckLinkTo link={check.link} />
      )}
    </ItemActions>
  </Item>
);

/** The lines that aren't ready, required ones first: a line that is has nothing to do next. */
const openChecks = (readiness: Readiness): ReadinessCheck[] => {
  const open = readiness.checks.filter(({ status }) => status !== "ready");
  return [
    ...open.filter(({ required }) => required),
    ...open.filter(({ required }) => !required),
  ];
};

/** The lines that are ready, required ones first: folded under the open ones. */
const readyChecks = (readiness: Readiness): ReadinessCheck[] => {
  const done = readiness.checks.filter(({ status }) => status === "ready");
  return [
    ...done.filter(({ required }) => required),
    ...done.filter(({ required }) => !required),
  ];
};

/** Whether anything stops onboarding an organization, as a figure. */
export const ReadinessFigure = ({ readiness }: { readiness: Readiness }) => {
  const { blocking } = readiness;
  const optional = openChecks(readiness).length - blocking;
  if (blocking > 0) {
    return (
      <Stat
        change={`${blocking} ${plural(blocking, "check blocks", "checks block")} new workspaces`}
        label="New workspaces"
        value="Blocked"
        variant="warning"
      />
    );
  }
  return (
    <Stat
      change={
        optional > 0
          ? `${optional} optional ${plural(optional, "check", "checks")} remaining`
          : "All required checks passed"
      }
      label="New workspaces"
      value="Ready"
    />
  );
};

/**
 * What isn't ready, each line saying what to do next: how many of the
 * required lines are ready, then the open lines, required ones first,
 * then the ready ones folded under a line that counts them. Nothing while
 * every line is ready, which the figure says.
 */
export const ReadinessPart = ({ readiness }: { readiness: Readiness }) => {
  const ordered = openChecks(readiness);
  if (ordered.length === 0) {
    return null;
  }
  const done = readyChecks(readiness);
  const required = readiness.checks.filter((check) => check.required).length;
  const requiredReady = required - readiness.blocking;
  return (
    <PagePart
      description={
        readiness.blocking === 0
          ? "You can create workspaces. Any remaining checks are optional."
          : `${readiness.blocking} required ${plural(readiness.blocking, "check blocks", "checks block")} new workspaces. Resolve the checks below.`
      }
      id={readinessId}
      title="Readiness"
    >
      <div {...stylex.props(styles.checklist)}>
        {required === 0 ? null : (
          <Meter
            getAriaValueText={() =>
              `${requiredReady} of ${required} required checks ready`
            }
            max={required}
            size="sm"
            value={requiredReady}
            variant={readiness.blocking === 0 ? "success" : "warning"}
          >
            <MeterLabel>Required for new workspaces</MeterLabel>
            <MeterValue>
              {() => `${requiredReady} of ${required} ready`}
            </MeterValue>
          </Meter>
        )}
        <ItemGroup aria-labelledby={readinessId} separated>
          {ordered.map((check) => (
            <CheckRow check={check} key={check.id} />
          ))}
        </ItemGroup>
        {done.length === 0 ? null : (
          <Collapsible>
            <CollapsibleTrigger>
              {`${done.length} ${plural(done.length, "check", "checks")} ready`}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ItemGroup separated>
                {done.map((check) => (
                  <CheckRow check={check} key={check.id} />
                ))}
              </ItemGroup>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </PagePart>
  );
};

/**
 * The banner across the top of the frame while a required line isn't
 * ready, in one line: how many things stop an organization being
 * onboarded, and the way to Readiness, which says what each is. Nothing
 * once all are. `onClose` sets it aside.
 */
export const ReadinessBanner = ({
  readiness,
  onClose,
}: {
  readiness: Readiness;
  onClose: () => void;
}) => {
  const { blocking, importFailures } = readiness;
  if (blocking === 0 && importFailures === 0) {
    return null;
  }
  const imports =
    importFailures === 0
      ? ""
      : `${importFailures} ${plural(importFailures, "release", "releases")} failed to import.`;
  return (
    <Alert
      appearance="banner"
      live="polite"
      onClose={onClose}
      variant="warning"
    >
      <AlertTitle>
        <TextLink asChild>
          <Link
            hash={blocking === 0 ? "needs-a-look" : readinessId}
            to="/platform"
          >
            {blocking === 0
              ? imports
              : `New workspaces blocked by ${blocking} platform ${plural(blocking, "check", "checks")}.`}
          </Link>
        </TextLink>
        {blocking > 0 && imports !== "" ? (
          <>
            {" "}
            <TextLink asChild>
              <Link hash="needs-a-look" to="/platform">
                {imports}
              </Link>
            </TextLink>
          </>
        ) : null}
      </AlertTitle>
    </Alert>
  );
};
