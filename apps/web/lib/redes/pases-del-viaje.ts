import "server-only";

/**
 * Las cookies del viaje a Meta («Mis redes»). Cada intento lleva las suyas, con su
 * clave en el nombre, para que dos pestañas no se pisen:
 *
 *   - la de inicio la pone VICINO al tocar «Conectar» y la reciben los dos dominios:
 *     demuestra que quien abre el boleto es el navegador donde se pidió;
 *   - la del navegador la pone conectar. al abrir el boleto: sin ella no cuenta el
 *     regreso de Meta ni se puede cancelar;
 *   - la del final guarda lo que enseña «Listo». Va en una cookie y no en la
 *     dirección porque lleva el comprobante.
 *
 * A la base solo llega la huella de cada pase.
 */
import { z } from "zod";
import { dominioDeLosDos } from "./dominio-del-viaje";
import { REDES_CONECTABLES } from "./estados-de-conexion";
import { MOTIVOS_DEL_VIAJE } from "./finales-del-viaje";

/** Lo que dura cada paso, igual que en la base. */
const DURA_S = 15 * 60;

/** Un boleto o un comprobante, como los hace generarPase(). */
export const RE_PASE = /^[A-Za-z0-9_-]{43}$/;
/** El `state` que va a Meta y vuelve: la huella del boleto, nunca el boleto. */
export const RE_ESTADO = /^[0-9a-f]{64}$/;
export const RE_CLAVE = /^[0-9a-f]{8}$/;

/** Con qué se distingue un intento de otro en el nombre de sus cookies. No abre nada. */
export const claveDe = (estado: string): string => estado.slice(0, 8);

export const nombreDeInicio = (clave: string): string => `vicino-red-inicio-${clave}`;
export const nombreDeNavegador = (clave: string): string => `__Host-vicino-red-${clave}`;
export const nombreDeFinal = (clave: string): string => `__Host-vicino-listo-${clave}`;

export interface CookieDelViaje {
  name: string;
  value: string;
  domain?: string;
  path: string;
  httpOnly: true;
  secure: true;
  /** «lax» y no «strict»: la vuelta de Meta llega desde otro sitio. */
  sameSite: "lax";
  maxAge: number;
}

const CERRADA = { httpOnly: true, secure: true, sameSite: "lax", maxAge: DURA_S } as const;

export function cookieDeInicio(estado: string, inicio: string, host: string | null): CookieDelViaje {
  const domain = dominioDeLosDos(host);
  return { name: nombreDeInicio(claveDe(estado)), value: inicio, ...(domain ? { domain } : {}), path: "/api/redes", ...CERRADA };
}

export function cookieDeNavegador(clave: string, navegador: string): CookieDelViaje {
  return { name: nombreDeNavegador(clave), value: navegador, path: "/", ...CERRADA };
}

export const sinCookie = (cookie: CookieDelViaje): CookieDelViaje => ({ ...cookie, value: "", maxAge: 0 });

const finalSchema = z.object({
  red: z.enum(REDES_CONECTABLES),
  /** Dónde empezó, según la base: a dónde regresa. */
  superficie: z.enum(["web", "app"]),
  tienda: z.string(),
  usuario: z.string(),
  desde: z.string(),
  como: z.discriminatedUnion("que", [
    z.object({
      que: z.literal("por_confirmar"),
      comprobante: z.string().regex(RE_PASE),
      cuentas: z.array(z.string()),
      cuantas: z.number(),
      /** Tocó «Cancelar» y la base no contestó. */
      noSeCancelo: z.literal(true).optional(),
    }),
    z.object({ que: z.literal("sin_conectar"), motivo: z.enum(MOTIVOS_DEL_VIAJE) }),
    /** Tocó «Cancelar» y la tienda ya la había confirmado. */
    z.object({ que: z.literal("ya_confirmada") }),
  ]),
});
/** Cómo terminó un intento, para la página «Listo». */
export type FinalDelViaje = z.infer<typeof finalSchema>;

export function cookieDeFinal(clave: string, final: FinalDelViaje): CookieDelViaje {
  return { name: nombreDeFinal(clave), value: Buffer.from(JSON.stringify(final), "utf8").toString("base64url"), path: "/", ...CERRADA };
}

export function leerFinal(valor: string | undefined): FinalDelViaje | null {
  try {
    const { success, data } = finalSchema.safeParse(JSON.parse(Buffer.from(valor ?? "", "base64url").toString("utf8")));
    return success ? data : null;
  } catch {
    return null;
  }
}

const CUENTAS_CON_NOMBRE = 3;
const LARGO_DE_CUENTA = 60;

/** Una cookie no pasa de 4 KB, y Meta puede dar cien cuentas con el nombre que sea. */
export function resumenDeCuentas(nombres: readonly string[]): { cuentas: string[]; cuantas: number } {
  const cortar = (nombre: string) => {
    const letras = Array.from(nombre);
    return letras.length > LARGO_DE_CUENTA ? `${letras.slice(0, LARGO_DE_CUENTA - 1).join("")}…` : nombre;
  };
  const conNombre = nombres.map((nombre) => nombre.trim()).filter(Boolean);
  return { cuentas: conNombre.slice(0, CUENTAS_CON_NOMBRE).map(cortar), cuantas: nombres.length };
}
