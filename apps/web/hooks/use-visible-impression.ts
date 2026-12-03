"use client";

import { useEffect, type RefObject } from "react";
import type { BehaviorSurface } from "@vicino/shared";
import { behaviorCaptureEnabled } from "@/lib/metricas/flags";
import { observeBehaviorAccount, recordExploreImpression } from "@/lib/metricas/capture";
import { createVisibleExposure } from "@/lib/metricas/visibility";

export function useVisibleImpression(ref: RefObject<HTMLElement | null>, publication: string, surface?: BehaviorSurface) {
  useEffect(() => {
    if (!surface || !behaviorCaptureEnabled() || typeof IntersectionObserver === "undefined") return;
    const element = ref.current?.closest("a") ?? ref.current;
    if (!element) return;
    let ratio = 0;
    const newExposure = () => createVisibleExposure(() => {
      recordExploreImpression(publication, surface, crypto.randomUUID());
    });
    let exposure = newExposure();
    const update = () => exposure.update(ratio, document.visibilityState === "visible");
    const unsubscribe = observeBehaviorAccount(() => {
      exposure.stop();
      exposure = newExposure();
      update();
    });
    const observer = new IntersectionObserver(entries => {
      ratio = entries[0]?.isIntersecting ? entries[0].intersectionRatio : 0;
      update();
    }, { threshold: [0, 0.5, 1] });
    observer.observe(element);
    document.addEventListener("visibilitychange", update);
    return () => {
      unsubscribe();
      observer.disconnect();
      exposure.stop();
      document.removeEventListener("visibilitychange", update);
    };
  }, [ref, publication, surface]);
}
