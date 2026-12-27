/** Ends what the supervisor runs with this process, however it ends. */

/** What this process ends as it ends. */
export interface Killable {
  killAll: () => void;
}

/**
 * What runs in this process's pools and its package builder, which dies
 * with it: each pool's workerd, and the builder's build under way.
 */
const runningPools = new Set<Killable>();
const fatalSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const killRunning = (): void => {
  for (const pool of runningPools) {
    pool.killAll();
  }
};

/**
 * On a signal that would end this process: kill every pool's workerd (they
 * are detached, so nothing else would). Handlers this process set itself
 * still run, ours beside them, and decide what follows; with none, the
 * signal is raised again to end the process as it would have.
 */
const onFatalSignal = (signal: NodeJS.Signals): void => {
  killRunning();
  const others = process
    .listeners(signal)
    .filter((listener) => listener !== onFatalSignal);
  if (others.length === 0) {
    for (const fatal of fatalSignals) {
      process.off(fatal, onFatalSignal);
    }
    process.off("exit", killRunning);
    process.kill(process.pid, signal);
  }
};

/** Kills what `pool` runs when this process exits or is signalled to end. */
export const watchProcess = (pool: Killable): void => {
  if (runningPools.size === 0) {
    process.on("exit", killRunning);
    for (const signal of fatalSignals) {
      process.on(signal, onFatalSignal);
    }
  }
  runningPools.add(pool);
};

export const unwatchProcess = (pool: Killable): void => {
  runningPools.delete(pool);
  if (runningPools.size === 0) {
    process.off("exit", killRunning);
    for (const signal of fatalSignals) {
      process.off(signal, onFatalSignal);
    }
  }
};
