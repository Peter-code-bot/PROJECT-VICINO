/** Lo que hace AbortSignal.any, que no existe antes de iOS 17.4. */
export function juntarSenales(senales: readonly (AbortSignal | null | undefined)[]): AbortSignal {
  const control = new AbortController();
  const { signal } = control;
  for (const senal of senales) {
    if (senal?.aborted) control.abort(senal.reason);
    else senal?.addEventListener("abort", () => control.abort(senal.reason), { once: true, signal });
  }
  return signal;
}
