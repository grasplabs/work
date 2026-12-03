import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { useLingui } from "@lingui/react/macro";

// What a search of the person's chats doesn't find while what was said as
// their storage held its most waits to be indexed
// (`ChatListUpdate.searchComplete`): the chats window's search, and the
// picker that adds a chat to a project, which search the same index.

/**
 * What search doesn't find while the person's storage holds its most:
 * Damsko's quiet Alert, said once as it appears.
 */
export const SearchShortLine = () => {
  const { t } = useLingui();
  return (
    <Alert appearance="subtle">
      <AlertDescription>
        {t`Search doesn't cover your most recent messages. Delete chats you no longer need to make room.`}
      </AlertDescription>
    </Alert>
  );
};
