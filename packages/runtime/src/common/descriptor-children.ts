import type { ValueDescriptor } from "./value-descriptor.ts";

/** The descriptors nested directly in `descriptor`. */
export const childrenOf = (
  descriptor: ValueDescriptor
): readonly ValueDescriptor[] => {
  if (descriptor.kind === "object") {
    return Object.values(descriptor.fields);
  }
  if (descriptor.kind === "array") {
    return [descriptor.item];
  }
  if (descriptor.kind === "record") {
    return [descriptor.value];
  }
  return descriptor.kind === "union" ? descriptor.members : [];
};

/** Whether `descriptor` holds a value of one of `kinds`, at any depth. */
export const holdsKind = (
  descriptor: ValueDescriptor,
  kinds: ReadonlySet<ValueDescriptor["kind"]>
): boolean =>
  kinds.has(descriptor.kind) ||
  childrenOf(descriptor).some((child) => holdsKind(child, kinds));
