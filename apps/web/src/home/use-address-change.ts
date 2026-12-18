import { useState } from "react";

/**
 * Hears, as Home renders, that its address names another card than it did:
 * never of the card it opened with. `onChange` may only set the state of
 * the component it is called in.
 */
export const useAddressChange = (
  chosen: string | undefined,
  onChange: (id: string) => void
) => {
  const [was, setWas] = useState(chosen);
  if (was !== chosen) {
    setWas(chosen);
    if (chosen !== undefined) {
      onChange(chosen);
    }
  }
};
