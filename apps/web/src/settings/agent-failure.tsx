import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";

/** Why a change to an agent failed, where it was asked; nothing when it didn't. */
export const AgentFailure = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : (
    <Alert variant="destructive">
      <AlertTitle>{children}</AlertTitle>
    </Alert>
  );
