// Survives component remount/navigation so a later candidate cannot race the
// first cookie response. Web Locks also serialize tabs on supported browsers.
let pending = Promise.resolve();

export function enqueueCampaign(task: () => Promise<void>): Promise<void> {
  const next = pending.then(async () => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      await navigator.locks.request("vicino-campaign-pending", async () => { await task(); });
    } else await task();
  });
  pending = next.catch(() => {});
  return next;
}
