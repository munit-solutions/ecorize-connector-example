// Dice that roll the same every time: numbers that look random, but only depend on a seed and a number, like the
// number of a quarter hour. The simulator uses them instead of Math.random(), so the same time always gets the same
// value, however often the database is created again.

/** A seed for dice, from a name like `hall-1`. */
export function seed(name: string) {
  // FNV-1a
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index += 1) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash;
}

/** A number from 0 to 1 for the seed and an integer. */
export function dice(seed: number, n: number) {
  // The finalizer of MurmurHash3, which mixes every bit of the input into every bit of the output.
  let hash = seed ^ Math.imul(n | 0, 0x9e3779b1);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x1_0000_0000;
}

/** A number from -1 to 1 for the seed and an integer. */
export const wobble = (seed: number, n: number) => dice(seed, n) * 2 - 1;

/**
 * A number from -1 to 1 that changes smoothly with `x`, from one wobble at each integer to the next: for weather or
 * orders, which change over days rather than every quarter hour.
 */
export function drift(seed: number, x: number) {
  const n = Math.floor(x);
  const from = wobble(seed, n);
  const to = wobble(seed, n + 1);
  return from + ((to - from) * (1 - Math.cos(Math.PI * (x - n)))) / 2;
}
