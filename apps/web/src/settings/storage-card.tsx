import type {
  ClearCachesResult,
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardContent, CardFooter } from "@grasp-os/ui/components/card";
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
import { StorageMatrix } from "./storage-matrix.tsx";
import {
  durationTokenMs,
  storageBytes,
  storageParts,
} from "./storage-parts.ts";
import { storageInks } from "./storage.stylex.ts";

// Settings › Storage, for admins: what the organization stores, counted by
// core (`orgSettings.storage()`), as one card. At its head the total
// stored, with one line under it that says what is going on: the file
// count, a scan or clear under way, what a clear freed, or the part
// pointed at; Rescan counts again. Then the Bayer halftone bar
// (storage-matrix.tsx), the nine parts as a legend whose rows point at
// theirs on the bar and keep it pointed at when pressed, and at the card's
// foot what clearing the caches would free, with Clear caches
// (`orgSettings.clearCaches()`). Below the card, a short note names what
// is counted and what is not.

/** How long a count or a clear may take: a scan reads every file's listing. */
const storageCallMs = 30_000;

const styles = stylex.create({
  stack: { display: "grid", gap: space["4"], minWidth: 0 },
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
    fontFamily: font.sans,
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
 * `bytes`, counted up (or down) from what it showed before over Damsko's
 * `open` duration (300 ms); shown immediately with no animation frames
 * under reduced motion. A screen reader reads the total alone, never the
 * count on its way.
 */
const CountingBytes = ({ bytes }: { bytes: number }) => {
  const [counted, setCounted] = useState(bytes);
  const shownRef = useRef(bytes);
  useEffect(() => {
    let frame: number | undefined;
    if (reducedMotion() || shownRef.current === bytes) {
      shownRef.current = bytes;
    } else {
      const from = shownRef.current;
      const span = durationTokenMs(
        document.documentElement,
        "--damsko-duration-open",
        300
      );
      const startedAt = performance.now();
      frame = requestAnimationFrame(function step(now) {
        const progress = span <= 0 ? 1 : Math.min(1, (now - startedAt) / span);
        const value = from + (bytes - from) * easeOut(progress);
        shownRef.current = value;
        setCounted(value);
        if (progress < 1) {
          frame = requestAnimationFrame(step);
        }
      });
    }
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [bytes]);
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
    const files = part.count;
    let detail: string;
    if (summary.truncated) {
      detail =
        part.bytes === 0 || focus === "workspace_db"
          ? t`${name} · At least ${size}`
          : t`${plural(files, {
              one: `${name} · At least ${size} · at least # file`,
              other: `${name} · At least ${size} · at least # files`,
            })}`;
    } else if (part.bytes === 0) {
      detail = t`${name} · Nothing stored yet`;
    } else if (focus === "workspace_db") {
      detail = t`${name} · ${size}`;
    } else {
      detail = t`${plural(files, {
        one: `${name} · ${size} · # file`,
        other: `${name} · ${size} · # files`,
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
          ? t`Freed ${cleared}`
          : t`Nothing needed clearing`}
      </p>
    );
  }
  const totalFiles = summary.categories
    .filter(({ id }) => id !== "workspace_db")
    .reduce((sum, { count }) => sum + count, 0);
  if (summary.truncated) {
    return (
      <p {...stylex.props(styles.status)}>
        {t`${plural(totalFiles, {
          one: "At least # file counted across your deployment",
          other: "At least # files counted across your deployment",
        })}`}
      </p>
    );
  }
  if (totalFiles === 0) {
    return (
      <p {...stylex.props(styles.status)}>
        {summary.totalBytes === 0 ? t`Nothing stored yet` : t`Database only`}
      </p>
    );
  }
  return (
    <p {...stylex.props(styles.status)}>
      {t`${plural(totalFiles, {
        one: "# file stored across your deployment",
        other: "# files stored across your deployment",
      })}`}
    </p>
  );
};

/** The nine parts, each a row that points at its part on the bar, and keeps it pointed at when pressed. */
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
  const { t, i18n } = useLingui();
  return (
    <ul {...stylex.props(styles.legend)}>
      {summary.categories.map(({ id, bytes }) => {
        const size = storageBytes(bytes);
        return (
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
              <span {...stylex.props(styles.size)}>
                {summary.truncated ? t`At least ${size}` : size}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
};

/** Settings › Storage: the storage card and its scope note, from what core counted (`initial`). */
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

  const caching = storageBytes(reclaimable);
  return (
    <div {...stylex.props(styles.stack)}>
      <Card aria-label={t`Company storage`} asChild>
        <section>
          <CardContent>
            <div {...stylex.props(styles.body)}>
              <div {...stylex.props(styles.head)}>
                <div {...stylex.props(styles.readout)}>
                  <p {...stylex.props(styles.total)}>
                    {summary.truncated ? (
                      <Trans>
                        At least{" "}
                        <span {...stylex.props(styles.used)}>
                          <CountingBytes bytes={summary.totalBytes} />
                        </span>{" "}
                        stored
                      </Trans>
                    ) : (
                      <Trans>
                        <span {...stylex.props(styles.used)}>
                          <CountingBytes bytes={summary.totalBytes} />
                        </span>{" "}
                        stored
                      </Trans>
                    )}
                  </p>
                  <StatusLine
                    focus={pointed ?? pinned}
                    freed={freed}
                    phase={phase}
                    summary={summary}
                  />
                  {summary.truncated ? (
                    <p {...stylex.props(styles.note)}>
                      {t`Only the first 50,000 files per storage area were counted, so every figure here is a minimum. Clear caches or remove unused files and rescan, or contact Grasp for a full count.`}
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
                  {summary.truncated
                    ? t`Caches are using at least ${caching}. Apps and voice rebuild them automatically when needed.`
                    : t`Caches are using ${caching}. Apps and voice rebuild them automatically when needed.`}
                </p>
              ) : (
                <p {...stylex.props(styles.reclaim, styles.success)}>
                  <Icon icon={CircleCheckIcon} />
                  {summary.truncated
                    ? t`No clearable caches found in the files counted so far.`
                    : t`Nothing else needs clearing right now.`}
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
      <p {...stylex.props(styles.note)}>
        {t`Counts stored files, Brain files and index, the audit archive, and the main database. Chat conversations and the Brain's own database aren't counted.`}
      </p>
    </div>
  );
};
