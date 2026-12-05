/* Human pacing. Every DOM action and every step is separated by a randomized delay. */

export const PACE_MIN_MS = 400;
export const PACE_MAX_MS = 1200;

/** Uniform random delay in [min, max] ms. `rng` is injectable for determinism. */
export function randomDelayMs(
  min: number = PACE_MIN_MS,
  max: number = PACE_MAX_MS,
  rng: () => number = Math.random,
): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.round(lo + rng() * (hi - lo));
}

/** Sleep `ms`, returning early (false) if `isAborted` turns true. Resolves true if it slept fully. */
export function sleep(ms: number, isAborted: () => boolean = () => false): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (isAborted()) {
        resolve(false);
        return;
      }
      const left = ms - (Date.now() - started);
      if (left <= 0) {
        resolve(true);
        return;
      }
      setTimeout(tick, Math.min(50, left));
    };
    tick();
  });
}

/** One paced pause: a random 400–1200 ms sleep that stops early on abort. */
export function pace(isAborted: () => boolean = () => false): Promise<boolean> {
  return sleep(randomDelayMs(), isAborted);
}
