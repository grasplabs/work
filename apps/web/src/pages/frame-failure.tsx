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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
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
  // The fold runs the width of the words above it, its trigger in their
  // middle, as they are.
  fold: { width: "100%" },
  foldTrigger: { justifySelf: "center" },
  // Signed out: the message in the canvas's middle.
  place: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
  },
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
  revoked: msg`This version was turned off`,
  "principal-changed": msg`Someone else signed in`,
  corrupt: msg`This page couldn't load`,
  "not-sealed": msg`This version can't open`,
  "version-revoked": msg`This version was turned off`,
  outdated: msg`This version can't open`,
  unsupported: msg`This browser is too old`,
  unknown: msg`This page couldn't load`,
};

const reasons: Readonly<Record<FailureReason, MessageDescriptor>> = {
  forbidden: msg`You can't open this App: your role doesn't allow it, or it uses data you aren't allowed to see.`,
  "not-found": msg`This page doesn't exist in the App.`,
  "not-running": msg`This App hasn't been published yet.`,
  broken: msg`This page has errors. Ask someone who builds the App to fix them.`,
  "timed-out": msg`It took too long to open, maybe because your connection is slow. Try again.`,
  left: msg`This page tried to do something it isn't allowed to, so it was stopped. Try again to open it.`,
  disconnected: msg`This page lost its connection to Grasp and was stopped.`,
  unreviewed: msg`Grasp couldn't check this page. Try again.`,
  revoked: msg`An admin turned off this version of the App, so the page was stopped. Someone who builds it can publish another version from History.`,
  "principal-changed": msg`Someone else signed in on this browser, so this page was stopped. Try again to open it as the person signed in now.`,
  corrupt: msg`This version of the App is damaged and can't be opened. Contact Grasp support.`,
  "not-sealed": msg`This version of the App can't be opened. Someone who builds the App can publish it again.`,
  "version-revoked": msg`An admin turned off this version of the App. Someone who builds it can publish another version from History.`,
  outdated: msg`This App has to be published again after a Grasp update. Someone who builds it can do that.`,
  unsupported: msg`This browser is too old for App pages. Update it, or open this page in a current Chrome, Edge, Firefox or Safari.`,
  unknown: msg`This page couldn't open. Try again.`,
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
      <div {...stylex.props(styles.place)}>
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
      </div>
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
          ? t`The draft has errors. Ask Grasp in the chat to fix them.`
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
          <CollapsibleTrigger style={styles.foldTrigger}>
            {t`Technical details`}
          </CollapsibleTrigger>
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
