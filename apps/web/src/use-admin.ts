import { isAdmin } from "@grasp-os/shared/roles";
import { useMatch } from "@tanstack/react-router";

/**
 * Whether the signed-in person is an admin, Grasp staff among them; nobody
 * is outside the signed-in pages.
 */
export const useAdmin = (): boolean => {
  const shell = useMatch({ from: "/_shell", shouldThrow: false });
  const identity = shell?.context.identity;
  return identity !== undefined && isAdmin(identity.role);
};
