import { Toaster } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { noChatWork, useDraft } from "../drafts/use-draft.ts";
import { useAppAddress } from "../pages/app-address.ts";
import { PreviewFrame } from "../pages/page-frame.tsx";

// The preview of an App's draft, full page, outside the shell: Open in a
// new tab over the workspace's preview links here, at the route it had
// open. As the App full page (apps.$app.full.tsx): its routes sit in the
// address, all under this one (apps.$app.draft.$.tsx draws nothing of
// its own, so moving between them keeps the frame), keyed by App, with a
// Toaster of its own for what the page says of a save, taking
// each write of the draft as the workspace's does. Core opens a preview
// to the App's builders alone, and anyone may type this address: only once
// core gave the person the draft does the page speak to them as its
// builder.

const page = stylex.create({
  // The frame fills the window: the App's page scrolls inside it.
  main: { display: "flex", flexDirection: "column", height: "100svh" },
});

const DraftPage = () => {
  const { app } = Route.useParams();
  const { t } = useLingui();
  const root = `/apps/${app}/draft`;
  const address = useAppAddress({ root, sub: root });
  // Each write of the draft comes into the frame, as in the workspace.
  const { draft, told } = useDraft({ kind: "app", id: app }, noChatWork, {
    builds: true,
  });
  return (
    <main aria-label={t`Your version of the App`} {...stylex.props(page.main)}>
      <PreviewFrame
        bare={false}
        app={app}
        at={address.at}
        builds={draft !== undefined}
        key={app}
        onMoved={address.handleMoved}
        ownPath={address.own}
        told={told}
      />
      <Toaster />
    </main>
  );
};

export const Route = createFileRoute("/apps/$app/draft")({
  component: DraftPage,
});
