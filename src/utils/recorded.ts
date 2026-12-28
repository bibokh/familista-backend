// Figures over the players who have one. What nobody recorded is left out, never counted as a value.

/** The lowest of the figures that are recorded, or null when there is none. */
export function lowestRecorded(values: ReadonlyArray<number | null | undefined>): number | null {
  const known = values.filter((v): v is number => typeof v === 'number');
  return known.length ? Math.min(...known) : null;
}

/** The mean of the figures that are recorded, or null when there is none. */
export function meanRecorded(values: ReadonlyArray<number | null | undefined>): number | null {
  const known = values.filter((v): v is number => typeof v === 'number');
  return known.length ? known.reduce((s, v) => s + v, 0) / known.length : null;
}
