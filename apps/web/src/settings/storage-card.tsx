import { storageOverageOf } from "@grasp-os/shared/org-storage";
import type {
  ClearCachesResult,
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardContent, CardFooter } from "@grasp-os/ui/components/card";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  CircleCheckIcon,
  Icon,
  RefreshCwIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { readWithin } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { deadline } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { FactRow, SettingsGroup } from "./section.tsx";
import { StorageMatrix } from "./storage-matrix.tsx";
import { euros, storageBytes, storageParts } from "./storage-parts.ts";
import { storageInks } from "./storage.stylex.ts";

// Settings › Storage, for admins: what the organization keeps, counted by
// core (`orgSettings.storage()`), as one card. At its head the total
// against the plan's storage, with one line under it that says what is
// going on: the room still free, a scan or a clear under way, what a clear
// freed, or the part pointed at; Rescan counts again. Then the dot matrix
// (storage-matrix.tsx), the nine parts as a legend whose rows point at
// theirs on the matrix and keep it pointed at when pressed, and at the
// card's foot what clearing the caches would free, with Clear caches
// (`orgSettings.clearCaches()`). Under the card, the plan's allowance and
// what storage past it costs now.

/** How long a count or a clear may take: a scan reads every file's listing. */
const storageCallMs = 30_000;

/** A count up or down to a new total: with a reveal's pass, or a clear's closing up. */
const countMs = { reveal: 600, settle: 300 } as const;

const styles = stylex.create({
  body: { display: "grid", gap: space["5"], minWidth: 0 },
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["2"],
  },
  readout: { display: "grid", gap: space["1"], minWidth: 0 },
  total: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.headingLgLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  used: {
    fontSize: font.headingLg,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingTitle,
    color: colors.foreground,
  },
  status: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: font.textSmLine,
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  success: { color: colors.success },
  note: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.subtleForeground,
  },
  dot: {
    flexShrink: 0,
    width: space["2"],
    height: space["2"],
    borderRadius: radius.full,
    backgroundColor: "currentColor",
  },
  legend: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.sm]: "repeat(2, minmax(0, 1fr))",
      [media.lg]: "repeat(3, minmax(0, 1fr))",
    },
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  part: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: "transparent", ":hover": colors.accent },
    },
    color: colors.bodyForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  pinned: { backgroundColor: colors.accent },
  name: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  size: {
    flexShrink: 0,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    width: "100%",
  },
  reclaim: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
  },
});

/** Each part's ink, for its marks: its legend icon and the status line's dot. */
const inkStyles = stylex.create({
  brain_sources: { color: storageInks.brainSources },
  brain_index: { color: storageInks.brainIndex },
  app_files: { color: storageInks.appFiles },
  workflow_files: { color: storageInks.workflowFiles },
  chat_files: { color: storageInks.chatFiles },
  caches: { color: storageInks.caches },
  apps_releases: { color: storageInks.appsReleases },
  audit_archive: { color: storageInks.auditArchive },
  workspace_db: { color: storageInks.workspaceDb },
});

const reducedMotion = (): boolean =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

const easeOut = (progress: number): number => 1 - (1 - progress) ** 3;

/**
 * `bytes`, counted up (or down) from what it showed before in `ms`, from
 * nothing the first time; at once under reduced motion. A screen reader
 * reads the total alone, never the count on its way.
 */
const CountingBytes = ({ bytes, ms }: { bytes: number; ms: number }) => {
  const [counted, setCounted] = useState(0);
  const shownRef = useRef(0);
  useEffect(() => {
    // Under reduced motion, the first frame shows the total.
    const span = reducedMotion() ? 0 : ms;
    const from = shownRef.current;
    const startedAt = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const progress = span === 0 ? 1 : Math.min(1, (now - startedAt) / span);
      const value = from + (bytes - from) * easeOut(progress);
      shownRef.current = value;
      setCounted(value);
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [bytes, ms]);
  return (
    <>
      <span aria-hidden="true">
        {storageBytes(reducedMotion() ? bytes : counted)}
      </span>
      <span {...stylex.props(visuallyHidden)}>{storageBytes(bytes)}</span>
    </>
  );
};

/** Part `id` of `summary`. */
const partOf = (
  summary: OrgStorageSummary,
  id: StorageCategoryId
): StorageCategory =>
  summary.categories.find((part) => part.id === id) ?? {
    id,
    bytes: 0,
    count: 0,
    largestBytes: 0,
    reclaimableBytes: 0,
  };

/** Where the storage is: a count or a clear under way, or neither. */
type Phase = "idle" | "scanning" | "clearing";

/** The line under the total: what is going on, or what the part pointed at holds. */
const StatusLine = ({
  summary,
  phase,
  focus,
  freed,
}: {
  summary: OrgStorageSummary;
  phase: Phase;
  focus: StorageCategoryId | undefined;
  freed: ClearCachesResult | undefined;
}) => {
  const { t, i18n } = useLingui();
  const available = storageBytes(
    Math.max(0, summary.includedBytes - summary.totalBytes)
  );
  if (phase === "scanning") {
    return (
      <p {...stylex.props(styles.status)}>{t`Scanning company storage…`}</p>
    );
  }
  if (phase === "clearing") {
    return <p {...stylex.props(styles.status)}>{t`Clearing caches…`}</p>;
  }
  if (focus !== undefined) {
    const part = partOf(summary, focus);
    const name = i18n._(storageParts[focus].label);
    const size = storageBytes(part.bytes);
    const largest = storageBytes(part.largestBytes);
    const files = part.count;
    let detail: string;
    if (part.bytes === 0) {
      detail = t`${name} · Nothing stored yet`;
    } else if (focus === "workspace_db") {
      detail = t`${name} · ${size}`;
    } else {
      detail = t`${plural(files, {
        one: `${name} · ${size} · # file · Largest ${largest}`,
        other: `${name} · ${size} · # files · Largest ${largest}`,
      })}`;
    }
    return (
      <p {...stylex.props(styles.status)}>
        <span {...stylex.props(styles.dot, inkStyles[focus])} />
        {detail}
      </p>
    );
  }
  if (freed !== undefined) {
    const cleared = storageBytes(freed.freedBytes);
    return (
      <p {...stylex.props(styles.status, styles.success)}>
        <Icon icon={CircleCheckIcon} />
        {freed.deletedCount > 0
          ? t`Freed ${cleared} · ${available} available`
          : t`Nothing needed clearing · ${available} available`}
      </p>
    );
  }
  const overage = storageOverageOf(summary.totalBytes);
  const added = storageBytes(overage.packs * summary.overageStepBytes);
  const price = euros(overage.monthlyEur);
  return (
    <p {...stylex.props(styles.status)}>
      {overage.packs === 0
        ? t`${available} available · Included in your plan`
        : t`${added} of added storage · ${price} a month`}
    </p>
  );
};

/** The nine parts, each a row that points at its part on the matrix, and keeps it pointed at when pressed. */
const Legend = ({
  summary,
  pinned,
  onPoint,
  onPin,
}: {
  summary: OrgStorageSummary;
  pinned: StorageCategoryId | undefined;
  onPoint: (id?: StorageCategoryId) => void;
  onPin: (id?: StorageCategoryId) => void;
}) => {
  const { i18n } = useLingui();
  return (
    <ul {...stylex.props(styles.legend)}>
      {summary.categories.map(({ id, bytes }) => (
        <li key={id}>
          <button
            aria-pressed={pinned === id}
            onBlur={() => {
              onPoint();
            }}
            onClick={() => {
              onPin(pinned === id ? undefined : id);
            }}
            onFocus={() => {
              onPoint(id);
            }}
            onPointerEnter={() => {
              onPoint(id);
            }}
            onPointerLeave={() => {
              onPoint();
            }}
            type="button"
            {...stylex.props(
              styles.part,
              pinned === id && styles.pinned,
              focusRing
            )}
          >
            <span {...stylex.props(inkStyles[id])}>
              <Icon icon={storageParts[id].icon} />
            </span>
            <span {...stylex.props(styles.name)}>
              {i18n._(storageParts[id].label)}
            </span>
            <span {...stylex.props(styles.size)}>{storageBytes(bytes)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
};

/** What storage past the plan's costs: the allowance, the price of more, and what it comes to now. */
const Allowance = ({ summary }: { summary: OrgStorageSummary }) => {
  const { t } = useLingui();
  const included = storageBytes(summary.includedBytes);
  const step = storageBytes(summary.overageStepBytes);
  const overage = storageOverageOf(summary.totalBytes);
  const monthly = euros(overage.monthlyEur);
  const price = euros(summary.overageStepEur);
  const added = storageBytes(overage.packs * summary.overageStepBytes);
  return (
    <SettingsGroup flush title={t`Allowance and overage`}>
      <FieldGroup>
        <FactRow
          help={t`Files, the Brain and the database, in your own deployment`}
          label={t`Included storage`}
        >
          {included}
        </FactRow>
        <FactRow
          help={t`Added automatically when usage goes over ${included}`}
          label={t`Additional storage`}
        >
          {t`${price} a month per ${step}`}
        </FactRow>
        <FactRow
          help={t`As of the last scan`}
          label={t`Current storage overage`}
        >
          {overage.packs === 0
            ? t`${monthly} a month`
            : t`${monthly} a month for ${added}`}
        </FactRow>
      </FieldGroup>
    </SettingsGroup>
  );
};

/** Settings › Storage: the storage card, then the allowance, from what core counted (`initial`). */
export const StorageSettings = ({
  initial,
}: {
  initial: OrgStorageSummary;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [shown, setShown] = useState<{
    summary: OrgStorageSummary;
    arrival: "reveal" | "settle";
  }>({ summary: initial, arrival: "reveal" });
  const [phase, setPhase] = useState<Phase>("idle");
  const [freed, setFreed] = useState<ClearCachesResult>();
  const [failure, setFailure] = useState<string>();
  const [pointed, setPointed] = useState<StorageCategoryId>();
  const [pinned, setPinned] = useState<StorageCategoryId>();
  const { summary } = shown;
  const caches = partOf(summary, "caches");
  const reclaimable = summary.reclaimableCacheBytes;

  const rescan = async (): Promise<void> => {
    setPhase("scanning");
    setFailure(undefined);
    setFreed(undefined);
    let counted: OrgStorageSummary;
    try {
      counted = await readWithin(
        core,
        async (session) => await session.orgSettings.storage(),
        deadline(storageCallMs)
      );
    } catch (error) {
      setPhase("idle");
      setFailure(failureText(error));
      // The Button says it failed; the reason stays under the card's head.
      throw error;
    }
    setPhase("idle");
    setShown({ summary: counted, arrival: "reveal" });
  };

  const clear = async (): Promise<void> => {
    setPhase("clearing");
    setFailure(undefined);
    setFreed(undefined);
    let result: ClearCachesResult;
    try {
      // Safe twice: a second clear finds nothing more to delete.
      result = await core.withSession(
        async (session) => await session.orgSettings.clearCaches(),
        deadline(storageCallMs),
        { repeatable: true }
      );
    } catch (error) {
      setPhase("idle");
      setFailure(changeFailureText(error));
      throw error;
    }
    setPhase("idle");
    setFreed(result);
    setShown({ summary: result.storage, arrival: "settle" });
  };

  const included = storageBytes(summary.includedBytes);
  const caching = storageBytes(reclaimable);
  return (
    <>
      <Card aria-label={t`Company storage`} asChild>
        <section>
          <CardContent>
            <div {...stylex.props(styles.body)}>
              <div {...stylex.props(styles.head)}>
                <div {...stylex.props(styles.readout)}>
                  <p {...stylex.props(styles.total)}>
                    <Trans>
                      <span {...stylex.props(styles.used)}>
                        <CountingBytes
                          bytes={summary.totalBytes}
                          ms={countMs[shown.arrival]}
                        />
                      </span>{" "}
                      of {included} used
                    </Trans>
                  </p>
                  <StatusLine
                    focus={pointed ?? pinned}
                    freed={freed}
                    phase={phase}
                    summary={summary}
                  />
                  {summary.truncated ? (
                    <p {...stylex.props(styles.note)}>
                      {t`Some files weren't counted: a store holds more than one scan reads.`}
                    </p>
                  ) : null}
                  <ErrorText>{failure}</ErrorText>
                </div>
                <Button
                  disabled={phase === "clearing"}
                  errorText={t`Not scanned`}
                  loadingText={t`Scanning`}
                  onClick={rescan}
                  size="sm"
                  variant="ghost"
                >
                  <Icon icon={RefreshCwIcon} />
                  {t`Rescan`}
                </Button>
              </div>
              <StorageMatrix
                arrival={shown.arrival}
                dissolving={
                  phase === "clearing" && caches.bytes > 0
                    ? caches.reclaimableBytes / caches.bytes
                    : 0
                }
                focus={pointed ?? pinned}
                onPoint={setPointed}
                scanning={phase === "scanning"}
                summary={summary}
              />
              <Legend
                onPin={setPinned}
                onPoint={setPointed}
                pinned={pinned}
                summary={summary}
              />
            </div>
          </CardContent>
          <CardFooter>
            <div {...stylex.props(styles.foot)}>
              {reclaimable > 0 ? (
                <p {...stylex.props(styles.reclaim)}>
                  <span {...stylex.props(inkStyles.caches)}>
                    <Icon icon={ZapIcon} />
                  </span>
                  {t`Caches are using ${caching}. Apps and voice rebuild them automatically when needed.`}
                </p>
              ) : (
                <p {...stylex.props(styles.reclaim, styles.success)}>
                  <Icon icon={CircleCheckIcon} />
                  {t`Nothing else needs clearing right now.`}
                </p>
              )}
              {reclaimable > 0 ? (
                <Button
                  disabled={phase === "scanning"}
                  errorText={t`Not cleared`}
                  loadingText={t`Clearing caches`}
                  onClick={clear}
                  size="sm"
                  successText={t`Cleared`}
                  variant="outline"
                >
                  {t`Clear caches`}
                </Button>
              ) : null}
            </div>
          </CardFooter>
        </section>
      </Card>
      <Allowance summary={summary} />
    </>
  );
};
