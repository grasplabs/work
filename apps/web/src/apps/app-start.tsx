import { useLingui } from "@lingui/react/macro";

import { slotOf } from "../chat/chat-subject.ts";
import { Composer } from "../chat/composer/composer.tsx";
import { useAsk, useBoxDraft } from "../chat/composer/use-ask.ts";
import { useFindingChat, useGlobalChat } from "../chat/global-chat.tsx";
import { ItemStart } from "../frame/item-shell.tsx";

// An App with no page yet, in its own shell (frame/item-shell.tsx): "What
// should this App do?", and the box to say it in, asked in the App's own
// chat, whichever one stands beside it: one sent while that chat is still
// being found is held, and goes there. A new App starts on /apps/new.

/** An App with no page yet: what it should do, asked in the App's chat beside it. */
export const AppStart = ({ app }: { app: string }) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const { home } = chat;
  const slot = slotOf({ kind: "app", id: app });
  // Not before Grasp's chat was told of this page.
  const ours = home.slot === slot;
  const found = useFindingChat(home.finding);
  const finding = ours ? found : { failure: undefined };
  const { composer, box } = useAsk(
    ours ? home.chatId : undefined,
    chat.offered?.models,
    chat.offered?.efforts,
    slot,
    {
      subject: { kind: "app", id: app },
      ...(chat.offered?.personalModels === undefined
        ? {}
        : { personalModels: chat.offered.personalModels }),
      ...(chat.offered?.organizationModels === undefined
        ? {}
        : { organizationModels: chat.offered.organizationModels }),
      ...(chat.offered?.endpointLabels === undefined
        ? {}
        : { endpointLabels: chat.offered.endpointLabels }),
    }
  );
  const draft = useBoxDraft(composer);
  return (
    <ItemStart
      composer={
        <Composer
          {...draft}
          {...(finding?.failure === undefined
            ? {}
            : { unavailable: finding.failure, onRetry: home.finding.retry })}
          finding={finding}
          key={box}
          label={t`Describe the App`}
          placeholder={t`An App that… (what it shows, and for whom)`}
        />
      }
      question={t`What should this App do?`}
    />
  );
};
