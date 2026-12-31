import type { ReactElement } from "react";
import { CORREO_DE_SOPORTE } from "@/lib/ayuda/preguntas";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

interface CorreoProps {
  asunto: string;
}

/** Va dentro de una frase: lo que se toca es más alto que su renglón, sin separarlo de los demás. */
function Correo({ asunto }: CorreoProps): ReactElement {
  return (
    <a
      href={`mailto:${CORREO_DE_SOPORTE}?subject=${encodeURIComponent(asunto)}`}
      className="relative font-medium wrap-anywhere text-blue-600 underline after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-['']"
    >
      {CORREO_DE_SOPORTE}
    </a>
  );
}

const TITULO = "mt-6 scroll-mt-24 text-lg font-semibold";
const LISTA = "mt-2 list-disc space-y-1 pl-6 text-gray-700";
const PARRAFO = "mt-2 text-gray-700";

/**
 * Lo que las tiendas reciben aqui desde otras redes: como se borra, tambien si quien pregunta solo
 * le escribio a una y nunca tuvo cuenta. Meta pide que se explique donde se dice como borrar los
 * datos. No promete un plazo: la conversacion la borra la tienda, o una persona del equipo si nos escriben.
 */
export function MensajesDeOtrasRedes({ idioma }: { idioma: "es" | "en" }): ReactElement | null {
  // Con todo apagado ninguna tienda recibe aqui esos mensajes.
  if (!CONECTAR_REDES_ACTIVO && !BANDEJA_META_ACTIVA && !BANDEJA_WHATSAPP_ACTIVA) return null;
  if (idioma === "en") {
    return (
      <>
        <h3 className={TITULO}>Instagram, Messenger and WhatsApp messages</h3>
        <p className={PARRAFO}>Some stores receive and answer in VICINO the messages people send them on those networks.</p>
        <ul className={LISTA}>
          <li>
            <strong>If you have a store:</strong> deleting your VICINO account also deletes those conversations. To delete just
            one, open it in Mensajes (Messages), tap the three dots and choose &quot;Borrar conversación&quot; (Delete
            conversation). To delete all the conversations from one network, go to Configuración (Settings), then to Mis redes (My
            networks), and tap &quot;Quitar y borrar&quot; (Remove and delete): with &quot;Desconectar&quot; (Disconnect) they
            stay for a while. If you don&apos;t see that button, email us at <Correo asunto="Delete my store's conversations" />.
          </li>
          <li>
            <strong>If you messaged a store,</strong> even without a VICINO account: ask it to delete your conversation from
            VICINO, or email us at <Correo asunto="Delete my conversation" /> and tell us which store, on which network, and your
            username or phone number. We may ask you to confirm that the account is yours. Then our team will delete it.
          </li>
        </ul>
        <p className={PARRAFO}>What is in Instagram, Messenger or WhatsApp stays there: delete it in each app.</p>
      </>
    );
  }
  return (
    <>
      <h3 className={TITULO}>Mensajes de Instagram, Messenger y WhatsApp</h3>
      <p className={PARRAFO}>Algunas tiendas reciben y contestan en VICINO los mensajes que les mandan por esas redes.</p>
      <ul className={LISTA}>
        <li>
          <strong>Si tienes una tienda:</strong> al eliminar tu cuenta de VICINO se borran también esas conversaciones. Para
          borrar una sola, ábrela en Mensajes, toca los tres puntos y elige «Borrar conversación». Para borrar todas las de una
          red, entra a Configuración, luego a Mis redes, y toca «Quitar y borrar»: con «Desconectar» se quedan un tiempo. Si no
          te sale ese botón, escríbenos a <Correo asunto="Borrar las conversaciones de mi tienda" />.
        </li>
        <li>
          <strong>Si le escribiste a una tienda,</strong> aunque no tengas cuenta en VICINO: pídele que borre tu conversación
          de VICINO, o escríbenos a <Correo asunto="Borrar mi conversación" /> y dinos a qué tienda, por cuál red y con qué
          usuario o número. Quizá te pidamos confirmar que esa cuenta es tuya. Después la borra nuestro equipo.
        </li>
      </ul>
      <p className={PARRAFO}>Lo que está en Instagram, Messenger o WhatsApp sigue ahí: se borra en cada app.</p>
    </>
  );
}
