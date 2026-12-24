/** The day of a moment on this device's own clock, as an ISO day. */
export const dayOnClock = (moment: string): string => {
  const at = new Date(moment);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
};
