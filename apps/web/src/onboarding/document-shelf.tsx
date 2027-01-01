import { keptUploadName } from "@grasp-os/shared/uploads";
import { Button } from "@grasp-os/ui/components/button";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { FileIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { TopError } from "../frame/top-error.tsx";
import { pane } from "./pane.ts";

// What was shared on the documents step, over its drop zone: a row each,
// its name and Remove. A file on its way turns where its page stands until
// it is sent and read; one that could not be read stays, with Try again.

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
});

const styles = stylex.create({
  // A document already in comes without a step: only a file arriving makes one.
  arrives: {
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "250ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
});

/** A file on its way: being sent and read, or refused with why. */
export interface Sending {
  file: File;
  problem: string | null;
}

const Remove = ({
  name,
  disabled = false,
  onClick,
}: {
  name: string;
  disabled?: boolean;
  onClick: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-label={t`Remove ${name}`}
      disabled={disabled}
      onClick={onClick}
      size="icon-lg"
      variant="ghost"
    >
      <Icon icon={XIcon} />
    </Button>
  );
};

const Coming = ({
  sending: { file, problem },
  onRetry,
  onDismiss,
}: {
  sending: Sending;
  onRetry: () => void;
  onDismiss: () => void;
}) => {
  const { t } = useLingui();
  const { name } = file;
  return (
    <li {...stylex.props(pane.row, styles.arrives)}>
      {problem === null ? (
        <Spinner aria-label={t`Uploading…`} />
      ) : (
        <Icon icon={FileIcon} />
      )}
      <span {...stylex.props(pane.grow, pane.cut)}>{name}</span>
      {problem === null ? null : (
        <>
          {/* What went wrong is said in the bar at the top, as every error in the setup is. */}
          <TopError action={{ label: t`Try again`, run: onRetry }} title={name}>
            {problem}
          </TopError>
          <Button onClick={onRetry} size="sm" variant="ghost">
            {t`Try again`}
          </Button>
          <Remove name={name} onClick={onDismiss} />
        </>
      )}
    </li>
  );
};

/**
 * The documents shared (`kept`, newest first, as core lists them) and the
 * files on their way (`coming`), a row each, in the order they came.
 */
export const DocumentShelf = ({
  kept,
  coming,
  busy,
  onRemove,
  onRetry,
  onDismiss,
}: {
  kept: readonly { id: string; name: string }[];
  coming: readonly Sending[];
  busy: boolean;
  onRemove: (id: string) => void;
  onRetry: (file: File) => void;
  onDismiss: (file: File) => void;
}) => {
  const { t } = useLingui();
  // A file just in is still its own row for a moment: not twice. One that failed is no copy of
  // the document by its name already in, which stays on the list.
  const arriving = new Set(
    coming.flatMap(({ file, problem }) =>
      problem === null ? [keptUploadName(file.name)] : []
    )
  );
  const shared = kept.filter(({ name }) => !arriving.has(name)).toReversed();
  if (shared.length === 0 && coming.length === 0) {
    return null;
  }
  return (
    <ul aria-label={t`Documents you shared`} {...stylex.props(pane.list)}>
      {shared.map(({ id, name }) => (
        <li key={id} {...stylex.props(pane.row)}>
          <Icon icon={FileIcon} />
          <span {...stylex.props(pane.grow, pane.cut)}>{name}</span>
          <Remove
            disabled={busy}
            name={name}
            onClick={() => {
              onRemove(id);
            }}
          />
        </li>
      ))}
      {coming.map((sending) => (
        <Coming
          key={`${sending.file.name}-${String(sending.file.lastModified)}-${String(sending.file.size)}`}
          onDismiss={() => {
            onDismiss(sending.file);
          }}
          onRetry={() => {
            onRetry(sending.file);
          }}
          sending={sending}
        />
      ))}
    </ul>
  );
};
