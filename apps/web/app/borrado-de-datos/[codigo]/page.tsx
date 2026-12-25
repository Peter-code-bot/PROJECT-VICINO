import type { Metadata } from "next";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { CORREO_DE_SOPORTE } from "@/lib/ayuda/preguntas";
import { fechaLarga } from "@/lib/redes/paginas-del-viaje";
import { verSolicitudDeBorrado, type SolicitudDeBorrado } from "@/lib/redes/solicitud-de-borrado";

/**
 * /borrado-de-datos/[codigo]: cómo va lo que alguien pidió que se borre desde Facebook o Instagram.
 * Meta le da esta dirección a quien lo pidió, que puede no tener cuenta en VICINO: se abre sin
 * sesión (lib/navigation/rutas-legales.ts) y no dice de quién es ni qué cuentas eran.
 */
export const dynamic = "force-dynamic";

/** La dirección lleva el código: ni buscadores, ni canónica, ni decírsela a otro sitio. */
export const metadata: Metadata = {
  title: "Solicitud de borrado",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  alternates: { canonical: null },
};

const TARJETA = "rounded-2xl bg-[color:var(--sidebar-bg)] p-4";
const ENLACE = "font-semibold text-brand-texto underline underline-offset-4";
const ENLACE_SOLO = `inline-flex min-h-11 items-center ${ENLACE}`;

const SIN_SOLICITUD = {
  no_existe: {
    titulo: "No encontramos esta solicitud",
    texto: "Revisa que la dirección esté completa, tal como te la dieron en Facebook o Instagram.",
  },
  sin_base: {
    titulo: "No pudimos consultar tu solicitud",
    texto: "El problema está de nuestro lado, no en tu conexión. Esto no cambia tu solicitud: vuelve a intentarlo en unos minutos.",
  },
};

interface MarcoProps {
  titulo: string;
  texto: string;
  children: ReactNode;
}

function Marco({ titulo, texto, children }: MarcoProps): ReactElement {
  return (
    <main className="min-h-dvh bg-background px-5 pb-10 pt-[calc(env(safe-area-inset-top)+2rem)] text-foreground">
      <div className="mx-auto w-full max-w-md space-y-6">
        <p className="font-heading text-xl font-bold tracking-tight">VICINO</p>
        <header className="space-y-2">
          <h1 className="font-heading text-3xl font-bold">{titulo}</h1>
          <p className="text-fg-muted">{texto}</p>
        </header>
        {children}
        {/* La app abre esta dirección dentro de sí, y ahí no hay menú ni barra para salir. */}
        <Link href="/" prefetch={false} className={ENLACE_SOLO}>Volver a VICINO</Link>
      </div>
    </main>
  );
}

/** No promete un plazo: los que VICINO publica son de otras solicitudes, y una muy grande tarda más de una noche. */
function QueSeHizo({ encontrada, terminada }: SolicitudDeBorrado): ReactElement {
  if (!encontrada) {
    return <p className={TARJETA}>No encontramos ninguna cuenta que hayas conectado a VICINO, así que no quitamos ni borramos nada.</p>;
  }
  if (terminada) {
    return <p className={TARJETA}>Borramos lo que VICINO guardó de las cuentas que tenías conectadas: sus conversaciones y sus nombres.</p>;
  }
  return (
    <dl className={TARJETA}>
      <dt className="font-semibold">Ya está hecho</dt>
      <dd>Quitamos el acceso que le diste a VICINO, desconectamos las cuentas que tenías conectadas y dejamos de guardar sus mensajes.</dd>
      <dt className="mt-3 font-semibold">Falta</dt>
      <dd>Borrar lo que VICINO guardó de esas cuentas: sus conversaciones y sus nombres. Cuando terminemos, lo verás en esta página.</dd>
    </dl>
  );
}

/** `codigo`: solo el de una solicitud que existe. Lo que venga en la dirección lo pudo escribir cualquiera. */
function Contacto({ codigo }: { codigo?: string }): ReactElement {
  const asunto = codigo ? `?subject=${encodeURIComponent(`Solicitud de borrado ${codigo}`)}` : "";
  return (
    <section aria-labelledby="contacto" className="space-y-1">
      <h2 id="contacto" className="font-semibold">¿Tienes una duda?</h2>
      {codigo ? (
        <>
          <p>Escríbenos, también si en VICINO sigue conectada alguna de tus cuentas de Instagram o Messenger. Danos este código:</p>
          <p className="break-all font-mono text-sm">{codigo}</p>
        </>
      ) : (
        <p>Escríbenos y cuéntanos qué pasó.</p>
      )}
      <a href={`mailto:${CORREO_DE_SOPORTE}${asunto}`} className={ENLACE_SOLO}>{CORREO_DE_SOPORTE}</a>
    </section>
  );
}

interface SolicitudDeBorradoPageProps {
  params: Promise<{ codigo: string }>;
}

export default async function SolicitudDeBorradoPage({ params }: SolicitudDeBorradoPageProps): Promise<ReactElement> {
  const { codigo } = await params;
  const solicitud = await verSolicitudDeBorrado(codigo);
  if (typeof solicitud === "string") return <Marco {...SIN_SOLICITUD[solicitud]}><Contacto /></Marco>;

  return (
    <Marco
      titulo={solicitud.terminada ? "Tu solicitud está terminada" : "Recibimos tu solicitud"}
      texto={`Llegó el ${fechaLarga(solicitud.recibidaAt)}, desde Facebook o Instagram.`}
    >
      <QueSeHizo {...solicitud} />
      <p>
        Esto no borra tu cuenta de VICINO. Si también quieres borrarla, entra a{" "}
        <Link href="/eliminar-cuenta" prefetch={false} className={ENLACE}>Eliminar tu cuenta</Link>.
      </p>
      <Contacto codigo={codigo} />
    </Marco>
  );
}
