import { useLingui } from "@lingui/react/macro";

import { takeCardPicture } from "../pages/card-picture.ts";
import { FrameLoading } from "../pages/frame-cover.tsx";
import { PreviewFrame } from "../pages/page-frame.tsx";
import type { FrameFix, FrameStatus, PageEnded } from "../pages/page-frame.tsx";
import { useCore } from "../use-core.ts";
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
  revision,
  name,
  shown,
  onEnded,
  onRunning,
  onReload,
  onFix,
  onStatus,
}: {
  app: string;
  /** The page it shows; its first while none was picked. */
  at?: string | undefined;
  /** How wide it is drawn. */
  width?: PreviewWidth;
  /** The draft's newest revision. */
  revision: number;
  name: string;
  shown: ReadOnlyShown | undefined;
  /** Told once the frame failed (`PreviewFrame`). */
  onEnded?: PageEnded;
  /** Told each time its pages started and run (`PreviewFrame`). */
  onRunning?: () => void;
  /** Told each time its frame starts again (`PreviewFrame`). */
  onReload?: () => void;
  /** Fix with Grasp, where the draft broke the preview (`PreviewFrame`). */
  onFix?: FrameFix;
  /** Told what the frame is doing besides showing the App (`PreviewFrame`). */
  onStatus?: (status?: FrameStatus) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const point =
    shown !== undefined && "point" in shown ? shown.point : undefined;
  const version =
    shown !== undefined && "version" in shown ? shown.version : undefined;
  // The draft as it is now runs, or took a change: its card's picture is
  // taken in the background (card-picture.ts), never of a checkpoint or
  // version opened read-only.
  const pictured = (): void => {
    if (shown === undefined) {
      takeCardPicture(core, app, revision);
    }
  };
  return (
    <PreviewCanvas label={t`${name}, your version`} width={width ?? "desktop"}>
      <PreviewFrame
        app={app}
        at={at}
        key={`${app}:${point ?? ""}:${version ?? ""}`}
        point={point}
        version={version}
        revision={revision}
        {...(onEnded === undefined ? {} : { onEnded })}
        onRunning={() => {
          pictured();
          onRunning?.();
        }}
        {...(onReload === undefined ? {} : { onReload })}
        {...(onFix === undefined ? {} : { onFix })}
        onStatus={(status) => {
          if (status === "updated") {
            pictured();
          }
          onStatus?.(status);
        }}
      />
    </PreviewCanvas>
  );
};
