import type {
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardContent } from "@grasp-os/ui/components/card";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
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
import { deadline } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { StorageMatrix } from "./storage-matrix.tsx";
import {
  durationTokenMs,
  storageBytes,
  storageCallMs,
  storageParts,
} from "./storage-parts.ts";
import { storageInks } from "./storage.stylex.ts";

// Settings › Storage, for admins: read-only view of what the organization
// stores, counted by core (`orgSettings.storage()`), as one card. At its
// head the total stored, with one line under it for the stored-item count,
// a scan under way, or the part pointed at; Rescan counts again. Then the
// Bayer halftone bar (storage-matrix.tsx) and the nine parts as a legend
// whose rows point at theirs on the bar and keep it pointed at when
// pressed. Below the card, a short note names what is counted and what is
// not.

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
 * under reduced motion, and stops immediately if the preference turns on
 * mid-count. A screen reader reads the final total alone.
 */
const CountingBytes = ({
  bytes,
  floor = false,
}: {
  bytes: number;
  floor?: boolean;
}) => {
  const [counted, setCounted] = useState(bytes);
  const shownRef = useRef(bytes);
  useEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame: number | undefined;
    const stopAndSnap = (): void => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
      shownRef.current = bytes;
      setCounted(bytes);
    };
    const onMotion = (): void => {
      if (motion.matches) {
        stopAndSnap();
      }
    };
    motion.addEventListener("change", onMotion);
    if (motion.matches || shownRef.current === bytes) {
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
        if (motion.matches) {
          stopAndSnap();
          return;
        }
        const progress = span <= 0 ? 1 : Math.min(1, (now - startedAt) / span);
        const value = from + (bytes - from) * easeOut(progress);
        shownRef.current = value;
        setCounted(value);
        frame = progress < 1 ? requestAnimationFrame(step) : undefined;
      });
    }
    return () => {
      motion.removeEventListener("change", onMotion);
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [bytes]);
  const options = { floor };
  return (
    <>
      <span aria-hidden="true">
        {storageBytes(reducedMotion() ? bytes : counted, options)}
      </span>
      <span {...stylex.props(visuallyHidden)}>
        {storageBytes(bytes, options)}
      </span>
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
  };

/** The line under the total: a scan under way, what the part pointed at holds, or the item count. */
const StatusLine = ({
  summary,
  scanning,
  focus,
}: {
  summary: OrgStorageSummary;
  scanning: boolean;
  focus: StorageCategoryId | undefined;
}) => {
  const { t, i18n } = useLingui();
  if (scanning) {
    return (
      <p {...stylex.props(styles.status)}>{t`Scanning company storage…`}</p>
    );
  }
  if (focus !== undefined) {
    const part = partOf(summary, focus);
    const name = i18n._(storageParts[focus].label);
    // D1's `size_after` is exact even when an R2 bucket scan hit its budget.
    const truncated = summary.truncated && focus !== "workspace_db";
    const size = storageBytes(part.bytes, { floor: truncated });
    const items = part.count;
    let detail: string;
    if (truncated) {
      detail =
        part.count === 0
          ? t`${name} · At least ${size}`
          : t`${plural(items, {
              one: `${name} · At least ${size} · at least # stored item`,
              other: `${name} · At least ${size} · at least # stored items`,
            })}`;
    } else if (part.count === 0) {
      detail = t`${name} · Nothing stored yet`;
    } else if (focus === "workspace_db") {
      detail = t`${name} · ${size}`;
    } else {
      detail = t`${plural(items, {
        one: `${name} · ${size} · # stored item`,
        other: `${name} · ${size} · # stored items`,
      })}`;
    }
    return (
      <p {...stylex.props(styles.status)}>
        <span {...stylex.props(styles.dot, inkStyles[focus])} />
        {detail}
      </p>
    );
  }
  const totalItems = summary.categories.reduce(
    (sum, { count }) => sum + count,
    0
  );
  if (summary.truncated) {
    return (
      <p {...stylex.props(styles.status)}>
        {t`${plural(totalItems, {
          one: "At least # stored item counted across your deployment",
          other: "At least # stored items counted across your deployment",
        })}`}
      </p>
    );
  }
  if (totalItems === 0) {
    return <p {...stylex.props(styles.status)}>{t`Nothing stored yet`}</p>;
  }
  return (
    <p {...stylex.props(styles.status)}>
      {t`${plural(totalItems, {
        one: "# stored item across your deployment",
        other: "# stored items across your deployment",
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
        const truncated = summary.truncated && id !== "workspace_db";
        const size = storageBytes(bytes, { floor: truncated });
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
                {truncated ? t`At least ${size}` : size}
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
  const [rescanned, setRescanned] = useState<OrgStorageSummary>();
  const [scanning, setScanning] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [pointed, setPointed] = useState<StorageCategoryId>();
  const [pinned, setPinned] = useState<StorageCategoryId>();
  const unmountRef = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    unmountRef.current = controller;
    return () => {
      controller.abort();
    };
  }, []);

  // Prefer the latest loader result whenever it is at least as fresh as a manual rescan.
  const summary =
    rescanned !== undefined && rescanned.scannedAt > initial.scannedAt
      ? rescanned
      : initial;

  const rescan = async (): Promise<void> => {
    setScanning(true);
    setFailure(undefined);
    const unmount = unmountRef.current?.signal;
    const limit = deadline(storageCallMs);
    const signal =
      unmount === undefined ? limit : AbortSignal.any([limit, unmount]);
    let counted: OrgStorageSummary;
    try {
      counted = await readWithin(
        core,
        async (session) => await session.orgSettings.storage(),
        signal
      );
    } catch (error) {
      if (unmount?.aborted === true) {
        return;
      }
      setScanning(false);
      setFailure(failureText(error));
      // The Button says it failed; the reason stays under the card's head.
      throw error;
    }
    if (unmount?.aborted === true) {
      return;
    }
    setScanning(false);
    setRescanned(counted);
  };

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
                          <CountingBytes bytes={summary.totalBytes} floor />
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
                    scanning={scanning}
                    summary={summary}
                  />
                  {summary.truncated ? (
                    <p {...stylex.props(styles.note)}>
                      {t`Some stored items couldn't be counted, so every figure here is a minimum. Rescan later, or contact Grasp for a full count.`}
                    </p>
                  ) : null}
                  <ErrorText>{failure}</ErrorText>
                </div>
                <Button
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
                focus={pointed ?? pinned}
                onPoint={setPointed}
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
        </section>
      </Card>
      <p {...stylex.props(styles.note)}>
        {t`Counts stored items across files, Brain sources and index, the audit archive, and the main database. Chat conversations and the Brain's own database aren't counted.`}
      </p>
    </div>
  );
};
