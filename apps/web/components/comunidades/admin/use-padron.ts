"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import { leerPaginaPadron } from "@/lib/comunidades/leer-padron";
import {
  cambiarRolEnPadron,
  quitarDelPadron,
  unirPadron,
  type CursorPadron,
} from "@/lib/comunidades/miembros";
import type { MiembroComunidad } from "@/lib/comunidades/tipos";

export interface PadronCompartido {
  miembros: MiembroComunidad[];
  /** null cuando no hay mas paginas. */
  hayMas: boolean;
  cargandoMas: boolean;
  error: string | undefined;
  /** Los que salieron de la lista siendo moderadores: el conteo del servidor, de antes, todavia los trae. */
  moderadoresFuera: number;
  cargarMas: () => Promise<void>;
  quitar: (userId: string) => void;
  cambiarRol: (userId: string, role: string) => void;
}

interface Iniciales {
  items: MiembroComunidad[];
  cursor: CursorPadron | null;
  error?: string;
}

/**
 * El padron que comparten Miembros y Moderadores: una sola lista de 50 en 50
 * por (joined_at, user_id), un solo "Cargar mas" y los cambios (sacar, rol)
 * se ven en las dos secciones sin recargar.
 */
export function usePadron(communityId: string, iniciales: Iniciales): PadronCompartido {
  const [miembros, setMiembros] = useState<MiembroComunidad[]>(iniciales.items);
  const [cursor, setCursor] = useState<CursorPadron | null>(iniciales.cursor);
  const [error, setError] = useState<string | undefined>(iniciales.error);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [moderadoresFuera, setModeradoresFuera] = useState(0);

  const cargarMas = useCallback(async () => {
    if (cargandoMas || !cursor) return;
    setCargandoMas(true);
    try {
      const r = await leerPaginaPadron(createClient(), communityId, cursor);
      if ("error" in r) {
        toast.error(traducirErrorComunidad(r.error));
        return;
      }
      setMiembros((actual) => unirPadron(actual, r.data.items));
      setCursor(r.data.cursor);
      setError(undefined);
    } catch {
      toast.error("No se pudo cargar la lista. Revisa tu conexión.");
    } finally {
      setCargandoMas(false);
    }
  }, [cargandoMas, cursor, communityId]);

  const quitar = useCallback(
    (userId: string) => {
      if (miembros.some((m) => m.user_id === userId && m.role === "moderator")) setModeradoresFuera((n) => n + 1);
      setMiembros((l) => quitarDelPadron(l, userId));
    },
    [miembros],
  );
  const cambiarRol = useCallback(
    (userId: string, role: string) => setMiembros((l) => cambiarRolEnPadron(l, userId, role)),
    [],
  );

  return { miembros, hayMas: cursor !== null, cargandoMas, error, moderadoresFuera, cargarMas, quitar, cambiarRol };
}
