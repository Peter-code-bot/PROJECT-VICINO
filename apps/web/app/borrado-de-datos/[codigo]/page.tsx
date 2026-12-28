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
const ENLACE = "font-semibold wrap-anywhere text-brand-texto underline underline-offset-4";
const ENLACE_SOLO = `inline-flex min-h-11 items-center ${ENLACE}`;
/** Dentro de una frase: lo que se toca es más alto que su renglón, sin separarlo de los demás. */
const ENLACE_EN_TEXTO = `relative after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-[''] ${ENLACE}`;
/** Entero en un renglón: partido en dos no habría de dónde agrandarlo. */
const A_ELIMINAR_CUENTA = `whitespace-nowrap ${ENLACE_EN_TEXTO}`;

const SIN_SOLICITUD = {
  no_existe: {
    titulo: "No encontramos esta solicitud",
    texto: "Revisa que la dirección esté completa, tal como te la dieron en Facebook o Instagram.",
    enIngles: "We couldn't find this request. Check that the address is complete, just as Facebook or Instagram gave it to you.",
  },
  sin_base: {
    titulo: "No pudimos consultar tu solicitud",
    texto: "El problema está de nuestro lado, no en tu conexión. Esto no cambia tu solicitud: vuelve a intentarlo en unos minutos.",
    enIngles: "We couldn't look up your request. The problem is on our side, and it doesn't change your request: try again in a few minutes.",
  },
};

/** Lo mismo que se lee arriba, en corto: esta dirección le llega a gente de cualquier país. */
function comoVaEnIngles({ encontrada, terminada }: SolicitudDeBorrado): string {
  const recibida = terminada ? "Your request is complete." : "We received your request.";
  if (!encontrada) {
    return `${recibida} We found no account of yours connected to VICINO. If you removed one before, what we had saved from it was already deleted.`;
  }
  return terminada
    ? `${recibida} We deleted what VICINO had saved from the accounts you had connected: their conversations and their names.`
    : `${recibida} We removed the access you gave VICINO, disconnected your accounts and stopped saving their messages. ` +
        "We still have to delete what VICINO saved from them. When we finish, you will see it on this page.";
}

/** Solo con el código de una solicitud que existe. */
const correo = (codigo?: string): string =>
  `mailto:${CORREO_DE_SOPORTE}${codigo ? `?subject=${encodeURIComponent(`Solicitud de borrado ${codigo}`)}` : ""}`;

function EnIngles({ comoVa, codigo }: { comoVa: string; codigo?: string }): ReactElement {
  return (
    <section id="english" lang="en" aria-labelledby="in-english" className="space-y-2 border-t border-[color:var(--border)] pt-6">
      <h2 id="in-english" className="font-semibold">In English</h2>
      <p>{comoVa}</p>
      {codigo && <p>If one of your accounts is still connected to VICINO, email us and include your request code.</p>}
      <p>
        This doesn&apos;t delete your VICINO account. To delete it too, go to{" "}
        <Link href="/eliminar-cuenta" prefetch={false} className={A_ELIMINAR_CUENTA}>Delete your account</Link>.
      </p>
      <p>
        If you only messaged a store on Instagram, Messenger or WhatsApp, ask it to delete your conversation from VICINO, or ask us
        at <a href={correo(codigo)} className={ENLACE_EN_TEXTO}>{CORREO_DE_SOPORTE}</a>. Tell us which store, which network, and
        your username or phone number. We may ask you to confirm that the account is yours. Then our team will delete it.
      </p>
    </section>
  );
}

interface MarcoProps {
  titulo: string;
  texto: string;
  enIngles: string;
  codigo?: string;
  children: ReactNode;
}

function Marco({ titulo, texto, enIngles, codigo, children }: MarcoProps): ReactElement {
  return (
    <main className="min-h-dvh bg-background px-5 pb-10 pt-[calc(env(safe-area-inset-top)+2rem)] text-foreground">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="flex items-center justify-between">
          <p className="font-heading text-xl font-bold tracking-tight">VICINO</p>
          <a href="#english" lang="en" className={ENLACE_SOLO}>English</a>
        </div>
        <header className="space-y-2">
          <h1 className="font-heading text-3xl font-bold">{titulo}</h1>
          <p className="text-fg-muted">{texto}</p>
        </header>
        {children}
        {/* La app abre esta dirección dentro de sí, y ahí no hay menú ni barra para salir. */}
        <Link href="/" prefetch={false} className={ENLACE_SOLO}>Volver a VICINO</Link>
        <EnIngles comoVa={enIngles} codigo={codigo} />
      </div>
    </main>
  );
}

/** No promete un plazo: los que VICINO publica son de otras solicitudes, y una muy grande tarda más de una noche. */
function QueSeHizo({ encontrada, terminada }: SolicitudDeBorrado): ReactElement {
  // De la que ya quitó no queda ni su llave: aquí se ve igual que si nunca hubiera conectado ninguna.
  if (!encontrada) {
    return <p className={TARJETA}>No encontramos ninguna cuenta tuya conectada a VICINO. Si antes quitaste alguna, lo que guardamos de ella ya se borró.</p>;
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

/**
 * Quien nunca conectó nada: lo suyo lo guardó la tienda a la que le escribió, y esta solicitud no lo busca. La borra
 * ella desde la app, o el equipo si nos escriben. Lo mismo dice /eliminar-cuenta (mensajes-de-otras-redes.tsx).
 */
function SiSoloEscribiste(): ReactElement {
  return (
    <section aria-labelledby="solo-escribiste" className="space-y-1">
      <h2 id="solo-escribiste" className="font-semibold">¿Solo le escribiste a una tienda?</h2>
      <p>
        Lo que le mandaste por Instagram, Messenger o WhatsApp no se borra con esta solicitud. Pídele que borre tu
        conversación de VICINO, o escríbenos y dinos a qué tienda, por cuál red y con qué usuario o número. Quizá te pidamos
        confirmar que esa cuenta es tuya. Después la borra nuestro equipo.
      </p>
    </section>
  );
}

/** `codigo`: solo el de una solicitud que existe. Lo que venga en la dirección lo pudo escribir cualquiera. */
function Contacto({ codigo }: { codigo?: string }): ReactElement {
  return (
    <section aria-labelledby="contacto" className="space-y-1">
      <h2 id="contacto" className="font-semibold">¿Tienes una duda?</h2>
      {codigo ? (
        <>
          <p>Escríbenos, también si en VICINO sigue conectada alguna de tus cuentas de Instagram, Messenger o WhatsApp. Danos este código:</p>
          <p className="break-all font-mono text-sm">{codigo}</p>
        </>
      ) : (
        <p>Escríbenos y cuéntanos qué pasó.</p>
      )}
      <a href={correo(codigo)} className={ENLACE_SOLO}>{CORREO_DE_SOPORTE}</a>
    </section>
  );
}

interface SolicitudDeBorradoPageProps {
  params: Promise<{ codigo: string }>;
}

export default async function SolicitudDeBorradoPage({ params }: SolicitudDeBorradoPageProps): Promise<ReactElement> {
  const { codigo } = await params;
  const solicitud = await verSolicitudDeBorrado(codigo);
  if (typeof solicitud === "string") return <Marco {...SIN_SOLICITUD[solicitud]}><SiSoloEscribiste /><Contacto /></Marco>;

  return (
    <Marco
      titulo={solicitud.terminada ? "Tu solicitud está terminada" : "Recibimos tu solicitud"}
      texto={`Llegó el ${fechaLarga(solicitud.recibidaAt)}, desde Facebook o Instagram.`}
      enIngles={comoVaEnIngles(solicitud)}
      codigo={codigo}
    >
      <QueSeHizo {...solicitud} />
      <p>
        Esto no borra tu cuenta de VICINO. Si también quieres borrarla, entra a{" "}
        <Link href="/eliminar-cuenta" prefetch={false} className={A_ELIMINAR_CUENTA}>Eliminar tu cuenta</Link>.
      </p>
      <SiSoloEscribiste />
      <Contacto codigo={codigo} />
    </Marco>
  );
}
