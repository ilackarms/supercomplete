/** Decides which events wake the agent. Each wake makes it read its whole context again, so most events wait for the next one. */
import type { PairEvent } from "./link";
import type { Place } from "./plan";

/** The parts of the state that say how much the agent has prepared. */
export interface Prepared {
  /** The places after the current one. */
  next: readonly Place[];
  /** The student wants to go on, and there is no next place yet. */
  wantsNext: boolean;
  /** The number of the first event after which one place or none waited, since the agent last sent places. 0 when there is none yet. */
  low: number;
}

/** The value of `low` after a new event. */
export function lowAfter(event: number, { next, low }: Prepared): number {
  return low || (next.length <= 1 ? event : 0);
}

/** True when a `pair wait` ends now. It then gets all events that wait. */
export function wakes(events: readonly PairEvent[], { next, wantsNext, low }: Prepared): boolean {
  const isStuck = wantsNext && next.length === 0;
  return events.some(({ type, number }) => type === "message" || type === "suggest" || number === low || (isStuck && (type === "next" || type === "started")));
}
