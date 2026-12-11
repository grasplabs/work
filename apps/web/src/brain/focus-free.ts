// Where the Brain page may move focus by itself: when the person moved
// between the whole brain and a region, and only while focus rests on
// nothing or in the page. Never away from a dialog, a menu, the chat, a
// search or anything else the person is in, and never when the address
// names a place of its own (`#…`).

/** Whether the page (`page`, the Brain's own root) may move focus now. */
export const focusIsFree = (page: Element | null | undefined): boolean => {
  if (window.location.hash !== "") {
    return false;
  }
  const at = document.activeElement;
  return (
    at === null ||
    at === document.body ||
    (page !== null && page !== undefined && page.contains(at))
  );
};
