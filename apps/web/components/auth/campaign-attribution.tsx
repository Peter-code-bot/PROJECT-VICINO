"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { CAMPAIGN_PARAM, campaignCode } from "@/lib/atribucion/contrato";
import { attributionCaptureEnabled } from "@/lib/atribucion/flags";
import { enqueueCampaign } from "@/lib/atribucion/cola";

const rememberCampaign = enSegundoPlano("rememberCampaign");
const claimCampaign = enSegundoPlano("claimCampaign");

/** Mounted, visible navigation only: RSC renders and prefetch have no effects.
 * Only the opaque campaign code crosses the action boundary, never the URL.
 * Native deep links retain their query in CapacitorInit; OAuth uses this same
 * origin's HttpOnly cookie, without modifying OAuth state or callback tokens. */
export function CampaignAttribution() {
  const pathname = usePathname();
  const search = useSearchParams();
  const code = campaignCode(search.get(CAMPAIGN_PARAM));
  useEffect(() => {
    if (!attributionCaptureEnabled()) return;
    let cancelled = false;
    let captures = 0;
    function capture() {
      if (cancelled || document.visibilityState !== "visible" || captures >= 2) return;
      captures += 1;
      void enqueueCampaign(async () => {
        if (cancelled) return;
        if (code) await rememberCampaign(code);
        await claimCampaign();
      }).catch(() => {});
    }
    capture();
    document.addEventListener("visibilitychange", capture);
    const { data: { subscription } } = createClient().auth.onAuthStateChange((event) => {
      // Do not await Supabase operations inside the auth lock callback.
      if (event === "SIGNED_IN") {
        setTimeout(() => {
          if (!cancelled) void enqueueCampaign(() => claimCampaign()).catch(() => {});
        }, 0);
      }
    });
    return () => { cancelled = true; subscription.unsubscribe(); document.removeEventListener("visibilitychange", capture); };
  }, [pathname, code]);
  return null;
}
