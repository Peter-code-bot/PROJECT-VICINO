"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { hapticMedium } from "@/lib/haptics";
import { esNavegacionDeNext } from "@/lib/next-navigation-error";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { canjearInvitacion } from "@/app/(marketplace)/comunidades/acciones-invitaciones";
import { copyDeResultado } from "@/lib/comunidades/copy-invitacion";

interface BotonUnirmeProps {
  /** El token ya normalizado. De la invitacion solo cruzan al cliente el y `pideAprobacion`. */
  token: string;
  /** El enlace manda una solicitud en vez de dar la entrada. Solo cambia lo que dice el boton: decide la base. */
  pideAprobacion: boolean;
}

interface EnEspera {
  aviso: string;
  communityId: string;
}

const SIN_RESPUESTA = "No se pudo completar. Revisa tu conexión e intenta de nuevo.";

/**
 * Una accion que LANZA (red caida, excepcion del servidor) llega con el texto
 * en ingles de Next o del navegador; useOptimisticMutation lo pintaria tal
 * cual. Aqui se vuelve un aviso en espanol. Las navegaciones de Next siguen
 * su camino.
 */
async function canjear(token: string): ReturnType<typeof canjearInvitacion> {
  try {
    return await canjearInvitacion(token);
  } catch (error) {
    if (esNavegacionDeNext(error)) throw error;
    return { error: SIN_RESPUESTA };
  }
}

/**
 * "Unirme" o "Pedir entrar" de la pagina de una invitacion. Canjea SOLO con el
 * toque: canjear es una escritura y nunca corre al abrir la pagina.
 *
 * La base decide, aunque el enlace se vea caducado, revocado o agotado: quien
 * ya es miembro entra (ya_eras_miembro) y quien ya lo canjeo vuelve a pasar.
 * A cualquier otra persona la RPC le responde con el aviso del estado, ya
 * traducido por la accion, y se pinta aqui debajo.
 *
 *   miembro / ya_eras_miembro          -> a la comunidad
 *   solicitud / ya_habias_solicitado   -> el aviso, y el boton se va
 *
 * Un onClick y no un <form action>: con Referrer-Policy no-referrer un envio
 * nativo de formulario sale con `Origin: null` y Next rechaza la accion; el
 * fetch del router conserva el Origin real.
 */
export function BotonUnirme({ token, pideAprobacion }: BotonUnirmeProps) {
  const router = useRouter();
  const [navegando, setNavegando] = useState(false);
  const [enEspera, setEnEspera] = useState<EnEspera | null>(null);

  const canje = useOptimisticMutation(() => canjear(token), {
    onSuccess: (r) => {
      if (!("data" in r)) return;
      const { communityId, resultado } = r.data;
      if (resultado === "miembro" || resultado === "ya_eras_miembro") {
        setNavegando(true);
        router.push(`/comunidades/${communityId}`);
        return;
      }
      setEnEspera({ aviso: copyDeResultado(resultado), communityId });
    },
  });

  if (enEspera) {
    return (
      <div role="status" className="rounded-2xl bg-brand-tint p-4 text-brand-texto">
        <p className="flex items-start gap-2 text-[14.5px] font-semibold leading-snug">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {enEspera.aviso}
        </p>
        <Link
          href={`/comunidades/${enEspera.communityId}`}
          className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
        >
          Ver la comunidad
        </Link>
      </div>
    );
  }

  const ocupado = canje.isPending || navegando;
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        size="lg"
        className="w-full"
        loading={ocupado}
        aria-busy={ocupado}
        onClick={() => {
          void hapticMedium();
          void canje.mutate(undefined);
        }}
      >
        {ocupado ? null : <UserPlus className="h-5 w-5" aria-hidden="true" />}
        {pideAprobacion ? "Pedir entrar" : "Unirme"}
      </Button>
      {canje.error && !ocupado ? (
        <p role="alert" className="text-center text-sm font-medium text-[color:var(--danger)]">
          {canje.error}
        </p>
      ) : null}
    </div>
  );
}
