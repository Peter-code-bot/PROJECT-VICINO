"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { toggleFollowStore } from "@/app/actions";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { avisarError } from "@/lib/avisar-error";
import { useMuroSesion } from "@/components/auth/muro-sesion";

export interface FollowButtonProps {
  storeId: string;
  following: boolean;
  size?: "sm" | "lg";
  full?: boolean;
  className?: string;
  variant?: "default" | "profile";
}

export function FollowButton({
  storeId,
  following: initialFollowing,
  size = "lg",
  full = true,
  className,
  variant = "default",
}: FollowButtonProps) {
  const [following, setFollowing] = useState(initialFollowing);
  const { pedirSesion } = useMuroSesion();

  const { mutate, isPending } = useOptimisticMutation(
    async () => {
      return toggleFollowStore(storeId, following);
    },
    {
      onMutate: () => {
        setFollowing(!following);
        return () => setFollowing(following); // rollback
      },
      onError: (err) => {
        avisarError(err instanceof Error ? err.message : "No se pudo seguir a la tienda");
      }
    }
  );

  if (variant === "profile") {
    return (
      <button
        data-interaccion="tienda_seguir"
        data-interaccion-control="seguir"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (pedirSesion("Inicia sesión para seguir", `/vendedor/${storeId}`)) mutate(undefined);
        }}
        disabled={isPending}
        className={cn(
          "flex-1 h-[46px] inline-flex items-center justify-center rounded-full bg-[#FBFAF6] border border-[rgba(17,22,45,0.05)] text-[#11162D] font-semibold text-[15px] shadow-[0_4px_14px_rgba(23,25,34,0.09),0_1px_4px_rgba(23,25,34,0.04)] active:translate-y-[1px] active:shadow-[0_2px_6px_rgba(23,25,34,0.08)] transition-[transform,box-shadow] duration-120 px-4 text-center leading-none disabled:opacity-70 disabled:cursor-not-allowed",
          className
        )}
      >
        {following ? "Siguiendo" : "Seguir"}
      </button>
    );
  }

  return (
    <button
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (pedirSesion("Inicia sesión para seguir", `/vendedor/${storeId}`)) mutate(undefined);
      }}
      disabled={isPending}
      className={cn(
        "flex items-center justify-center font-medium transition-all duration-200 disabled:opacity-70 disabled:cursor-not-allowed",
        full ? "flex-1 w-full" : "w-auto px-4",
        size === "lg" ? "h-[44px] text-[13.5px] rounded-full" : "h-[32px] text-[12px] rounded-full",
        following
          ? "bg-[var(--card-2)] text-[var(--fg)]"
          : "bg-[var(--brand)] text-white shadow-[0_8px_18px_rgba(31,90,78,0.4)]",
        className
      )}
    >
      {following ? (
        "Siguiendo"
      ) : (
        <>
          <Plus className="w-4 h-4 mr-1.5" />
          Seguir
        </>
      )}
    </button>
  );
}
