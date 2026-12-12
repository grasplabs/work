import type { PreviewStartReason } from "@grasp-os/shared/pages";
import { useLingui } from "@lingui/react/macro";

import type { DraftHeard } from "../drafts/use-draft.ts";
import { FrameLoading } from "../pages/frame-cover.tsx";
import { PreviewFrame } from "../pages/page-frame.tsx";
import type { FrameFix, FrameStatus, PageEnded } from "../pages/page-frame.tsx";
import type { ReadOnlyShown } from "./app-workspace.tsx";
import { PreviewCanvas } from "./preview-canvas.tsx";
import type { PreviewWidth } from "./preview-controls.tsx";

// The App being built, in its workspace (app-workspace.tsx): the compiled
// pages of the App's draft, as a preview, on the test data its builders
// share.

/**
 * The preview's place while its draft is read, before its frame starts:
 * the frame's own cover, where the frame will be, so nothing moves as it
 * starts under it.
 */
export const DraftPreviewLoading = ({
  width,
}: {
  width?: PreviewWidth | undefined;
}) => {
  const { t } = useLingui();
  return (
    <PreviewCanvas busy width={width ?? "desktop"}>
      <FrameLoading label={t`Preparing the preview`} />
    </PreviewCanvas>
  );
};

/**
 * The preview of App `app` as its `draft` has it: its pages, as one single
 * page app the person moves through as they would the App; of the draft's
 * checkpoint or the App's version `shown` when History opened one,
 * read-only. With no draft, or one that changes nothing, core previews
 * the App's latest version, so the App always shows. Each of the draft's
 * writes comes into the frame it has open, keeping what the pages hold
 * and the route they show, and starts afresh one that failed to start
 * (page-frame.tsx); another point or version starts it afresh, as its
 * key says.
 */
export const DraftPreview = ({
  app,
  at,
  width,
  told,
  name,
  shown,
  onEnded,
  onMoved,
  onRunning,
  onReload,
  onFix,
  onStatus,
  focused = false,
  onFocused,
  onCalled,
  onPages,
  startWhy = "opened",
}: {
  app: string;
  /** Where in the App it is; its first page until it went anywhere. */
  at?: string | undefined;
  /** How wide it is drawn. */
  width?: PreviewWidth;
  /** What the page heard of the draft: its newest revision and build (`useDraft`). */
  told: DraftHeard | undefined;
  name: string;
  shown: ReadOnlyShown | undefined;
  /** Told once the frame failed (`PreviewFrame`). */
  onEnded?: PageEnded;
  /** Told where the App's router went (`PreviewFrame`). */
  onMoved?: (href: string) => void;
  /** Told each time its pages started and run (`PreviewFrame`). */
  onRunning?: () => void;
  /** Told each time its frame starts again (`PreviewFrame`). */
  onReload?: () => void;
  /** Fix with Grasp, where the draft broke the preview (`PreviewFrame`). */
  onFix?: FrameFix;
  /** Told what the frame is doing besides showing the App (`PreviewFrame`). */
  onStatus?: (status?: FrameStatus) => void;
  /** Whether keyboard focus comes to it as it shows (`PreviewCanvas`). */
  focused?: boolean;
  /** Told once keyboard focus came to it (`PreviewCanvas`). */
  onFocused?: () => void;
  /** Told of each call of its page answered (`PreviewFrame`). */
  onCalled?: () => void;
  /** Told the pages of the build it shows (`PreviewFrame`). */
  onPages?: (pages: readonly string[]) => void;
  /** Why its frame starts (`PreviewStartReason`): what its start logs. */
  startWhy?: PreviewStartReason;
}) => {
  const { t } = useLingui();
  const point =
    shown !== undefined && "point" in shown ? shown.point : undefined;
  const version =
    shown !== undefined && "version" in shown ? shown.version : undefined;
  return (
    <PreviewCanvas
      focused={focused}
      {...(onFocused === undefined ? {} : { onFocused })}
      label={t`${name}, your version`}
      width={width ?? "desktop"}
    >
      <PreviewFrame
        app={app}
        at={at}
        startWhy={startWhy}
        {...(onCalled === undefined ? {} : { onCalled })}
        {...(onPages === undefined ? {} : { onPages })}
        key={`${app}:${point ?? ""}:${version ?? ""}`}
        point={point}
        version={version}
        told={told}
        {...(onEnded === undefined ? {} : { onEnded })}
        {...(onMoved === undefined ? {} : { onMoved })}
        {...(onRunning === undefined ? {} : { onRunning })}
        {...(onReload === undefined ? {} : { onReload })}
        {...(onFix === undefined ? {} : { onFix })}
        {...(onStatus === undefined ? {} : { onStatus })}
      />
    </PreviewCanvas>
  );
};
