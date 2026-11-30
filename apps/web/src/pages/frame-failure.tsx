import { Button } from "@grasp-os/ui/components/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@grasp-os/ui/components/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Icon,
  LogOutIcon,
  SparklesIcon,
  UploadIcon,
} from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { reportError } from "../error-reports.ts";
import { PageFailed } from "../frame/page-states.tsx";
import type { FailureReason, PageState } from "./page-host.ts";

// What an App's frame shows in place of its page once the page failed
// or its person signed out (page-frame.tsx): the frame's failed page where
// the page would be (frame/page-states.tsx, as #2503's frame/page-failed.tsx),
// what happened as its heading, one plain sentence why, Try again, and for
// a preview its draft broke, Fix with Grasp, which asks the App's chat;
// for a version published before a Grasp update, shown to who builds the
// App, Publish again, which publishes its draft as it is.
// What core or the browser said is there too, folded away, for whoever
// wants it. No line on whether Grasp can be reached: a preview keeps a
// connection of its own, which the tab's does not speak for.

const styles = stylex.create({
  // The fold runs the width of the words above it.
  fold: { width: "100%" },
});

const titles: Readonly<Record<FailureReason, MessageDescriptor>> = {
  forbidden: msg`You can't open this App`,
  "not-found": msg`This page doesn't exist`,
  "not-running": msg`Nothing to run yet`,
  broken: msg`This page couldn't load`,
  "timed-out": msg`This page didn't start`,
  left: msg`This page was stopped`,
  disconnected: msg`This page lost its connection`,
  unreviewed: msg`This page couldn't be checked`,
  revoked: msg`This version was revoked`,
  "principal-changed": msg`Someone else signed in`,
  corrupt: msg`This page couldn't load`,
  "not-sealed": msg`This version can't open`,
  "version-revoked": msg`This version was revoked`,
  outdated: msg`This version can't open`,
  unsupported: msg`This browser is too old`,
  unknown: msg`This page couldn't load`,
};

const reasons: Readonly<Record<FailureReason, MessageDescriptor>> = {
  forbidden: msg`You can't open this App's pages: your role doesn't allow it, or the App has read data you can't read.`,
  "not-found": msg`This App has no such page.`,
  "not-running": msg`This App has no version to run yet.`,
  broken: msg`This page doesn't build. Ask a builder to fix it.`,
  "timed-out": msg`It took too long to start: the connection may be slow, or the page never finished drawing.`,
  left: msg`This page left its frame and was stopped.`,
  disconnected: msg`This page lost its connection to Grasp and was stopped.`,
  unreviewed: msg`Grasp couldn't confirm this page's code for you. Reload to try again.`,
  revoked: msg`This version of the App was revoked, and the page was stopped. A builder can publish another version from History.`,
  "principal-changed": msg`Someone else signed in on this browser, so this page was stopped. Try again to open it as the person signed in now.`,
  corrupt: msg`This page's stored code no longer matches the code that was published, so it wasn't opened. Tell an admin.`,
  "not-sealed": msg`This version of the App hasn't been sealed, so it can't be opened. A builder can publish it again.`,
  "version-revoked": msg`This version of the App was revoked and no longer runs. A builder can publish another version from History.`,
  outdated: msg`This version of the App was published before a Grasp update and no longer runs. A builder can publish the App again.`,
  unsupported: msg`This browser is too old for App pages. Update it, or open this page in a current Chrome, Edge, Firefox or Safari.`,
  unknown: msg`Something went wrong while it opened.`,
};

/** What a preview's draft broke, rather than the browser or someone's access. */
const draftFailures: ReadonlySet<FailureReason> = new Set([
  "broken",
  "timed-out",
  "not-found",
  "disconnected",
  "unknown",
]);

/** Whether the draft in a preview caused `reason`: Grasp can fix it. */
const fromTheDraft = (reason: FailureReason): boolean =>
  draftFailures.has(reason);

/** Failures of a preview said as the preview's rather than a page's. */
const previewStarts: ReadonlySet<FailureReason> = new Set([
  "broken",
  "timed-out",
  "unknown",
]);

/**
 * Whether `onPublish` published. What publishing refuses it says itself;
 * anything it throws is reported as any error the page didn't expect,
 * and Publish again may be pressed again.
 */
const publishedBy = async (
  onPublish: (() => Promise<boolean>) | undefined
): Promise<boolean> => {
  try {
    return (await onPublish?.()) === true;
  } catch (error) {
    void reportError("uncaught", error);
    return false;
  }
};

/**
 * The frame's failed or signed-out `state` (`preview` when it shows a
 * draft), with Try again (`onRetry`), Fix with Grasp (`onFix`) when given
 * and the draft caused it, and Publish again (`onPublish`, once at a
 * time) when given and the version is outdated, which tries again once it
 * published.
 */
export const FrameFailure = ({
  state,
  preview,
  onRetry,
  onFix,
  onPublish,
}: {
  state: Extract<PageState, { status: "failed" | "signed-out" }>;
  preview: boolean;
  onRetry: () => void;
  onFix?: (() => void) | undefined;
  onPublish?: (() => Promise<boolean>) | undefined;
}) => {
  const { i18n, t } = useLingui();
  const [publishing, setPublishing] = useState(false);
  const publish = async (): Promise<void> => {
    setPublishing(true);
    const published = await publishedBy(onPublish);
    setPublishing(false);
    if (published) {
      onRetry();
    }
  };
  if (state.status === "signed-out") {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia icon={LogOutIcon} />
          <EmptyTitle level={2}>
            <Trans>Your session has ended</Trans>
          </EmptyTitle>
          <EmptyDescription>
            <Trans>Sign in again to go on.</Trans>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const { reason, detail } = state;
  const fixes = onFix !== undefined && fromTheDraft(reason);
  const publishAgain =
    onPublish !== undefined && reason === "outdated" ? (
      <Button
        disabled={publishing}
        onClick={() => {
          void publish();
        }}
        variant="ghost"
      >
        <Icon icon={UploadIcon} />
        {t`Publish again`}
      </Button>
    ) : undefined;
  const details = detail === undefined ? reason : `${reason}\n${detail}`;
  return (
    <PageFailed
      heading="h2"
      onRetry={onRetry}
      reason={
        preview && reason === "broken"
          ? t`The draft's code doesn't build.`
          : i18n._(reasons[reason])
      }
      title={
        preview && previewStarts.has(reason)
          ? t`The preview didn't start`
          : i18n._(titles[reason])
      }
      wayOn={
        fixes ? (
          <Button onClick={onFix} variant="ghost">
            <Icon icon={SparklesIcon} />
            {t`Fix with Grasp`}
          </Button>
        ) : (
          publishAgain
        )
      }
    >
      <div {...stylex.props(styles.fold)}>
        <Collapsible fitContent>
          <CollapsibleTrigger>{t`Technical details`}</CollapsibleTrigger>
          <CollapsibleContent>
            <CodeBlock>
              <CodeBlockHeader>
                <CodeBlockTitle />
                <CodeBlockActions>
                  <CodeBlockCopyButton value={details} />
                </CodeBlockActions>
              </CodeBlockHeader>
              <CodeBlockContent wrap>{details}</CodeBlockContent>
            </CodeBlock>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </PageFailed>
  );
};
