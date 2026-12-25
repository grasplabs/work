/** The engine knows one by its name for as long as somebody holds on to that. */
export function hold(name: string): void;
export function release(name: string): void;
