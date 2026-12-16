import type { LabRow } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";

const states = {
  invited: ["Unopened", "default"],
  opened: ["Opened", "info"],
  started: ["In progress", "info"],
  completed: ["Completed", "success"],
  revoked: ["Revoked", "warning"],
} as const;

export const statusWords = (status: LabRow["status"]) => states[status][0];

export const Status = ({ status }: { status: LabRow["status"] }) => {
  const [label, variant] = states[status];
  return (
    <Badge dot variant={variant}>
      {label}
    </Badge>
  );
};

export const failedEmail = (row: LabRow) =>
  row.delivery === "failed" && row.status === "invited";

export const unconfirmedEmail = (row: LabRow) =>
  row.delivery === "unconfirmed" && row.status === "invited";

const deliveries = {
  pending: ["Email pending", "default"],
  sent: ["Email sent", "secondary"],
  unconfirmed: ["Email unconfirmed", "warning"],
  failed: ["Email failed", "destructive"],
} as const;

/** How an email invitation went; nothing for a personal link. */
export const Delivery = ({ row }: { row: Pick<LabRow, "delivery"> }) => {
  if (row.delivery === undefined) {
    return null;
  }
  const [label, variant] = deliveries[row.delivery];
  return <Badge variant={variant}>{label}</Badge>;
};
