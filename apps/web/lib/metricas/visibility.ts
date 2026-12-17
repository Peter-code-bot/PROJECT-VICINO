/** Continuous exposure, interrupted by a background tab or a partial card. */
export function createVisibleExposure(onEligible: () => void, clock = {
  set: (callback: () => void) => setTimeout(callback, 1000),
  clear: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let emitted = false;
  return {
    update(ratio: number, foreground: boolean) {
      if (emitted) return;
      if (!foreground || ratio < 0.5) {
        if (timer !== undefined) clock.clear(timer);
        timer = undefined;
      } else if (timer === undefined) {
        timer = clock.set(() => { timer = undefined; emitted = true; onEligible(); });
      }
    },
    stop() { if (timer !== undefined) clock.clear(timer); timer = undefined; },
  };
}
