/** Finds the places whose code does not fit any more, because of what the student wrote before them. */
import { looksSecret } from "./changes";
import type { PairEvent } from "./link";
import type { Place } from "./plan";
import { WORD } from "./tokens";

/** What the student did with the code of a place. */
export interface Written {
  written: "nothing" | "part" | "all" | "other";
  /** The code of the place as it is now, when it is not the suggested code. */
  code?: string;
  /** The part of the suggestion that is not there. */
  expected?: string;
  /** Names that the student changed, for example { "limiter": "gate" }. */
  names?: Record<string, string>;
}

/** What the agent gets. Code and names can hold a secret. */
export const forAgent = (written: Written, file: string): Written => (looksSecret(file) ? { written: written.written } : written);

/** The ids of the places that wait and that the code of the student can change. */
export function placesToAdapt(next: readonly Place[], { written, names = {} }: Written): string[] {
  const old = Object.keys(names);
  const usesOne = ({ code }: Place): boolean => (code.match(new RegExp(WORD.source, "gu")) ?? []).some((word) => old.includes(word));
  // A TODO comment alone is right in each version.
  return next.filter((place) => place.code.trim() && (written === "other" || usesOne(place))).map((p) => p.id);
}

/** The events that change the code of later places: the student wrote a place in another way, or changed a name. */
export function changesIn(events: readonly PairEvent[]): (Written & { place: string })[] {
  return events
    .filter((e) => e.type === "finished" && (e.written === "other" || e.names))
    .map((e) => ({ written: "all", ...(e as object) }) as Written & { place: string });
}
