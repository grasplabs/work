import { Button } from "@grasp-os/ui/components/button";
import { Icon, SparklesIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

/** Fix with Grasp as a broken App's card and strip offer it. */
export interface OfferedFix {
  onFix: () => void;
  /** Why the App's chat can't be asked now (no AI provider), if so. */
  unavailable: string | undefined;
}

/**
 * Fix with Grasp: asks the App's chat. While it can't be asked it stays in
 * its place, saying why in its tooltip.
 */
export const FixButton = ({
  fix: { onFix, unavailable },
  size = "default",
  variant = "default",
}: {
  fix: OfferedFix;
  size?: "default" | "xs";
  variant?: "default" | "outline" | "ghost";
}) => {
  const { t } = useLingui();
  return (
    <Button
      disabled={unavailable !== undefined}
      focusableWhenDisabled={unavailable !== undefined}
      onClick={onFix}
      size={size}
      tooltip={unavailable}
      variant={variant}
    >
      <Icon icon={SparklesIcon} />
      {t`Fix with Grasp`}
    </Button>
  );
};
