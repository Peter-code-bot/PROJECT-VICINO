"use client";

import { useRef, useState } from "react";
import { toggleFavorite } from "@/app/(marketplace)/favoritos/actions";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { useFavorites } from "@/components/layout/favorites-provider";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { avisarError } from "@/lib/avisar-error";
import { sinLanzar } from "@/lib/sin-lanzar";

/** Sin respuesta no se sabe si se guardó. Repetir no lo deshace: se manda cómo tiene que quedar. */
const SIN_CONFIRMAR = "No pudimos confirmar tu favorito. Toca el corazón otra vez.";

/** All controls for a product share both optimistic state and an in-flight lock. */
export function useFavorite(productId: string, initialFavorite: boolean, destino?: string) {
  const favorites = useFavorites();
  const localLock = useRef(false);
  const [local, setLocal] = useState(initialFavorite);
  const isFavorite = favorites.ready ? favorites.has(productId) : local;
  const setFavorite = (value: boolean) => favorites.ready
    ? favorites.setFavorite(productId, value) : setLocal(value);
  const { pedirSesion } = useMuroSesion();
  const guardar = (deseado: boolean) => sinLanzar(toggleFavorite(productId, deseado), SIN_CONFIRMAR);
  const { mutate, isPending } = useOptimisticMutation(guardar, {
    onMutate: deseado => {
      setFavorite(deseado);
      return () => setFavorite(!deseado);
    },
    onSuccess: result => {
      if ("isFavorite" in result && typeof result.isFavorite === "boolean") setFavorite(result.isFavorite);
    },
    onError: error => avisarError(error instanceof Error ? error.message : SIN_CONFIRMAR),
  });
  async function toggle() {
    if (localLock.current || favorites.pending(productId)) return;
    if (!pedirSesion("Inicia sesión para guardar tus favoritos", destino)) return;
    if (!favorites.acquire(productId)) return;
    localLock.current = true;
    try { await mutate(!isFavorite); }
    finally { localLock.current = false; favorites.release(productId); }
  }
  return { isFavorite, isPending: isPending || favorites.pending(productId), toggle };
}
