"use client";

import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { behaviorCaptureEnabled } from "@/lib/metricas/flags";
import { recordListingOpen } from "@/lib/metricas/capture";

/** Count a visible mounted listing, independent of RSC prefetch and tab resume. */
export function ProductView({ productId }: { productId: string }) {
  const counted = useRef<string | null>(null);
  useEffect(() => {
    const record = () => {
      if (document.visibilityState !== "visible" || counted.current === productId) return;
      counted.current = productId;
      // Preserve the accumulated legacy counter; the new stream has its own
      // coverage and never supplies a historical replacement for that total.
      if (behaviorCaptureEnabled()) recordListingOpen(productId);
      void Promise.resolve(createClient().rpc("increment_product_view", { p_id: productId }))
        .then(({ error }) => {
          if (error) console.warn("[product-view] acknowledgement failed");
        }, () => { console.warn("[product-view] acknowledgement failed"); });
    };
    record();
    document.addEventListener("visibilitychange", record);
    return () => document.removeEventListener("visibilitychange", record);
  }, [productId]);
  return null;
}
