// One counter per live store. Change it in the synchronous transaction
// that can invalidate a pin, including queue work and ledger replay. A
// rollback can cost a recheck, never leave an old allow in use. Scope it
// to the SQL handle so a restarted object cannot reuse an earlier token.
const epochs = new WeakMap<
  SqlStorage,
  { instance: string; revision: number }
>();

export const accessEpochOf = (sql: SqlStorage): string => {
  let epoch = epochs.get(sql);
  if (!epoch) {
    epoch = { instance: crypto.randomUUID(), revision: 0 };
    epochs.set(sql, epoch);
  }
  return `${epoch.instance}:${epoch.revision}`;
};

export const invalidateAccess = (sql: SqlStorage): void => {
  const epoch = epochs.get(sql);
  if (epoch) {
    epoch.revision += 1;
  }
};
