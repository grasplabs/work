import { clientIdPattern } from "@grasp-os/shared/client-secrets";

/** The organization a binding's props name, or undefined for none. */
export const organizationOf = (props: unknown): string | undefined => {
  const organization: unknown =
    typeof props === "object" && props !== null
      ? Reflect.get(props, "organization")
      : undefined;
  return typeof organization === "string" && clientIdPattern.test(organization)
    ? organization
    : undefined;
};
