import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Link } from "@grasp-os/ui/components/link";
import {
  MarkdownCodeBlockProvider,
  MarkdownLinkProvider,
} from "@grasp-os/ui/components/markdown";
import type { MarkdownLink } from "@grasp-os/ui/components/markdown";
import { Text } from "@grasp-os/ui/components/text";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactNode } from "react";

import { linkAddress } from "../../link-address.ts";
import type { LinkAddress } from "../../link-address.ts";
import { answerChart } from "../charts/chart.tsx";
import { LinkMark } from "./link-mark.tsx";
import { CitedLink } from "./web-sources.tsx";

// The agent's words, as Damsko's Markdown draws them (the answer's
// MessageResponse, its thinking's ReasoningContent), with one rule of
// Grasp's for every link the model wrote: a page its own web search found
// is cited by its number (web-sources.tsx); any other link out of Grasp
// asks first, and carries no address a middle click or the browser's own
// "open link" could follow past the question; the rest (a scheme of its
// own, a picture) is its words alone, whatever the answer says. A `chart` code
// block is drawn as its chart (chat/charts/chart.tsx).

/** The links out of Grasp a click may open. */
const leavingSchemes: ReadonlySet<string> = new Set([
  "http",
  "https",
  "mailto",
]);

/** Where a link of a document leads, where it is one a press may open. */
export const leavingAddress = (href: string): LinkAddress | undefined => {
  const address = linkAddress(href);
  const scheme = address?.href.split(":", 1)[0] ?? "";
  return leavingSchemes.has(scheme) ? address : undefined;
};

/** Asks before `address`, a link out of Grasp, opens in a tab of its own without this page as its opener. */
export const LeavingQuestion = ({
  address,
  open,
  onOpenChange,
}: {
  address: LinkAddress;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const mail = address.href.startsWith("mailto:");
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {mail ? (
              <Trans>Write an email?</Trans>
            ) : (
              <Trans>Open external link?</Trans>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {mail ? (
              <Trans>This opens your mail app.</Trans>
            ) : (
              <Trans>You’re about to visit an external website.</Trans>
            )}
          </AlertDialogDescription>
          <Text size="sm" wrap="anywhere">
            {address.href}
          </Text>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onOpenChange(false);
              window.open(address.href, "_blank", "noopener,noreferrer");
            }}
          >
            {mail ? <Trans>Open mail app</Trans> : <Trans>Open link</Trans>}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * A link out of Grasp: a button until the person says yes. The question
 * names where it leads as the browser will go there, in ASCII
 * (link-address.ts), and that is what opens; what isn't a URL is its words
 * alone.
 */
export const LeavingLink = ({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) => {
  const [asking, setAsking] = useState(false);
  const address = linkAddress(href, window.location.href);
  if (address === undefined) {
    return <span>{children}</span>;
  }
  return (
    <>
      <Link asChild>
        <button
          onClick={() => {
            setAsking(true);
          }}
          type="button"
        >
          <LinkMark href={address.href} />
          {children}
        </button>
      </Link>
      <LeavingQuestion
        address={address}
        onOpenChange={setAsking}
        open={asking}
      />
    </>
  );
};

/**
 * One of the agent's links: to a page its answer's web search found, that
 * page's number; any other out of Grasp (`//host` too), asked first; else
 * its words alone.
 */
const answerLink = (link: MarkdownLink): ReactNode =>
  link.type !== "image" &&
  (leavingSchemes.has(link.scheme) || link.href.startsWith("//")) ? (
    <CitedLink href={link.href} words={link.children}>
      <LeavingLink href={link.href}>{link.children}</LeavingLink>
    </CitedLink>
  ) : (
    <span>{link.children}</span>
  );

/** Holds every link of the agent's words inside it to Grasp's rule, and draws their charts. */
export const AnswerLinks = ({ children }: { children: ReactNode }) => (
  <MarkdownLinkProvider renderLink={answerLink}>
    <MarkdownCodeBlockProvider renderCodeBlock={answerChart}>
      {children}
    </MarkdownCodeBlockProvider>
  </MarkdownLinkProvider>
);
