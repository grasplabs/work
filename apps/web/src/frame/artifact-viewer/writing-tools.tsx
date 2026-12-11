import { Button } from "@grasp-os/ui/components/button";
import { Icon, SparklesIcon, TypeIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

// A document's writing tools in the Artifact workspace's bar, while it is
// written in place: `Aa`, the format bar over the page, off until asked
// for; and Check writing (⇧⌘K), where there is writing help.

export const WritingTools = ({
  toolbar,
  onToolbarChange,
  onCheck,
}: {
  /** Whether the format bar shows. */
  toolbar: boolean;
  onToolbarChange: (shown: boolean) => void;
  /** Checks the writing; none without writing help. */
  onCheck?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        aria-label={t`Formatting bar`}
        aria-pressed={toolbar}
        onClick={() => {
          onToolbarChange(!toolbar);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={TypeIcon} />
      </Button>
      {onCheck === undefined ? null : (
        <Button
          aria-keyshortcuts="Meta+Shift+K Control+Shift+K"
          onClick={onCheck}
          size="sm"
          variant="ghost"
        >
          <Icon icon={SparklesIcon} />
          {t`Check writing`}
        </Button>
      )}
    </>
  );
};
