"use client";

import { useRef, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { pideActualizar } from "@/lib/avisar-error";
import { MAX_LETRAS_BUSCAR, MIN_LETRAS_BUSCAR, TOPE_BUSCAR, textoABuscar } from "@/lib/comunidades/buscar";
import type { ComunidadCercana } from "@/lib/comunidades/tipos";
import { ComunidadCard } from "./comunidad-card";
import type { EstadoRelacion } from "./join-button";
import { useBuscarComunidades } from "./use-buscar-comunidades";

const ETIQUETA = "Busca una comunidad por su nombre";
/** Dos por renglón, con las tarjetas de siempre. */
const REJILLA = "grid grid-cols-2 gap-3";

interface BuscarComunidadesProps {
  /** null = no hay ubicación: se busca igual, sin distancias. */
  lat: number | null;
  lng: number | null;
  /** Lo que cambió en un resultado, para que la lista de cerca también lo sepa. */
  onEstado: (id: string, estado: EstadoRelacion) => void;
  /** Lo de siempre en Descubrir: se ve mientras no se busca nada. */
  children: ReactNode;
}

/**
 * La caja de arriba de Descubrir. Busca entre todas las comunidades, no solo entre las de cerca, y no tiene que ver con
 * el buscador de publicaciones. Al borrar lo escrito vuelve lo que había.
 */
export function BuscarComunidades({ lat, lng, onEstado, children }: BuscarComunidadesProps) {
  const campo = useRef<HTMLInputElement>(null);
  const [texto, setTexto] = useState("");
  const buscado = textoABuscar(texto);
  const { respuesta, sinBuscador, reintentar, cambiarRelacion } = useBuscarComunidades(buscado, lat, lng);
  const items = respuesta && "items" in respuesta ? respuesta.items : null;
  const error = respuesta && "error" in respuesta ? respuesta.error : null;

  function limpiar() {
    setTexto("");
    campo.current?.focus();
  }

  return (
    <div className="space-y-3">
      {!sinBuscador && (
        <div>
          <form
            role="search"
            aria-label="Comunidades"
            // Los resultados salen solos: enviar solo esconde el teclado, que los tapa.
            onSubmit={(e) => {
              e.preventDefault();
              campo.current?.blur();
            }}
          >
            <label className="flex min-h-12 items-center gap-3 rounded-2xl bg-[color:var(--sidebar-bg)] pl-4 pr-1 text-[color:var(--fg)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[color:var(--fg)]">
              <Search className="h-5 w-5 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
              <input
                ref={campo}
                type="search"
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                maxLength={MAX_LETRAS_BUSCAR}
                aria-label={ETIQUETA}
                placeholder={ETIQUETA}
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                // El foco ya lo marca la caja entera: sin el «!», la regla general pone otro anillo adentro.
                // Lo escrito va a 16 px, o el iPhone acerca la pantalla; el ejemplo, a 15 para caber entero a 360.
                className="min-w-0 flex-1 text-ellipsis bg-transparent py-3 text-base outline-none! placeholder:text-[15px] placeholder:text-[color:var(--fg-muted)] [&::-webkit-search-cancel-button]:hidden"
              />
              {texto && (
                <button
                  type="button"
                  onClick={limpiar}
                  aria-label="Borrar lo escrito"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[color:var(--fg-muted)] hover:text-[color:var(--fg)] focus-visible:outline-2 focus-visible:outline-[color:var(--fg)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </label>
          </form>
          <div role="status">{error === null && <Estado texto={texto} buscado={buscado} items={items} conUbicacion={lat !== null && lng !== null} />}</div>
        </div>
      )}

      {buscado === null || sinBuscador ? (
        children
      ) : error !== null ? (
        <Fallo error={error} onReintentar={reintentar} />
      ) : items === null ? (
        <Esqueletos />
      ) : (
        <ul className={REJILLA}>
          {items.map((c) => (
            <li key={c.id} className="min-w-0">
              <ComunidadCard
                comunidad={c}
                vertical
                conBoton
                sinSalir
                onEstado={(id, estado) => {
                  cambiarRelacion(id, estado);
                  onEstado(id, estado);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface EstadoProps {
  texto: string;
  /** null = todavía faltan letras. */
  buscado: string | null;
  /** null = todavía no contesta. */
  items: ComunidadCercana[] | null;
  /** Sin ella, de las privadas la base solo enseña las mías y las que pedí. */
  conUbicacion: boolean;
}

/** Lo que pasa con la búsqueda, escrito para que también lo diga el lector de pantalla. */
function Estado({ texto, buscado, items, conUbicacion }: EstadoProps) {
  if (items !== null && items.length === 0) {
    return (
      <div className="px-4 pt-10 pb-4 text-center">
        <p className="break-words text-sm font-medium text-[color:var(--fg)]">
          No encontramos ninguna comunidad con «{buscado}».
        </p>
        <p className="mt-1 text-xs text-[color:var(--fg-muted)]">
          Revisa cómo está escrito.{" "}
          {conUbicacion
            ? "Las privadas solo salen si están cerca de ti."
            : "Para que salgan las privadas de tu zona, borra lo escrito y dinos dónde estás."}
        </p>
      </div>
    );
  }
  const mensaje = lineaDeEstado(texto, buscado, items);
  return mensaje ? <p className="mt-2 px-1 text-xs text-[color:var(--fg-muted)]">{mensaje}</p> : null;
}

function lineaDeEstado(texto: string, buscado: string | null, items: ComunidadCercana[] | null): string {
  if (buscado === null) return texto.trim() ? `Escribe al menos ${MIN_LETRAS_BUSCAR} letras.` : "";
  if (items === null) return "Buscando…";
  if (items.length >= TOPE_BUSCAR) return `Salen las primeras ${TOPE_BUSCAR}. Escribe más letras para encontrar la tuya.`;
  return items.length === 1 ? "1 comunidad" : `${items.length} comunidades`;
}

/** Una lista de Descubrir que no se pudo leer: por qué, y cómo pedirla otra vez. */
export function Fallo({ error, reintentando = false, onReintentar }: { error: string; reintentando?: boolean; onReintentar: () => void }) {
  return (
    <div className="space-y-3 py-10 text-center">
      <p role="alert" className="text-sm text-[color:var(--fg-muted)]">{error}</p>
      <BotonActualizar mensaje={error} />
      {!pideActualizar(error) && (
        // Sin `disabled`: le quitaria el foco a quien usa teclado o lector de pantalla.
        <button
          type="button"
          aria-disabled={reintentando}
          onClick={() => { if (!reintentando) onReintentar(); }}
          className="min-h-12 px-4 text-sm font-semibold text-[color:var(--fg)] underline"
        >
          {reintentando ? "Reintentando…" : "Reintentar"}
        </button>
      )}
    </div>
  );
}

/** Miden lo que las tarjetas que vienen: la foto cuadrada y los 133 px de abajo. */
function Esqueletos() {
  return (
    <div className={REJILLA} aria-hidden="true">
      {[1, 2].map((i) => (
        <div key={i} className="animate-pulse rounded-2xl bg-[color:var(--sidebar-bg)] pb-[133px]">
          <div className="aspect-square" />
        </div>
      ))}
    </div>
  );
}
