import type { LabRow } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";

const states = {
  invited: ["Invited", "default"],
  opened: ["Opened", "info"],
  started: ["In progress", "info"],
  completed: ["Completed", "success"],
  revoked: ["Revoked", "warning"],
} as const;

export const Status = ({ status }: { status: LabRow["status"] }) => {
  const [label, variant] = states[status];
  return (
    <Badge dot variant={variant}>
      {label}
    </Badge>
  );
};
