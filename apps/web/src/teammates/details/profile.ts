import type { Input, Profile } from "@grasp-os/shared/teammates";

export const keyOf = ({ teammateId, generation }: Profile) => ({
  teammateId,
  generation,
});

/** Everything core keeps of its profile, as a change of one part of it is saved. */
export const profileOf = (
  { name, role, hue, shape, variant, management }: Profile,
  changed: Partial<Input<"create">>
) => ({
  name: changed.name ?? name,
  role: changed.role ?? role,
  hue: changed.hue ?? hue,
  shape: changed.shape ?? shape,
  // Another shape is chosen from those drawn by hand. Another name or colour
  // leaves a made one the figure it was.
  variant: (changed.shape ?? shape) === shape ? variant : null,
  outsideMail: changed.outsideMail ?? management?.outsideMail ?? "off",
});
