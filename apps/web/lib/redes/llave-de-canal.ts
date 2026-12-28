/**
 * Con que llave se contesta en una cuenta conectada: si la conecto el equipo, con el token
 * de VICINO; si la conecto el vendedor, con la suya, que se le pide a la base y se abre aqui.
 * Y las que toca revisar cada dia, de todas las tiendas (llavesPorRevisar).
 *
 * Es el unico sitio que lee esas llaves con la credencial de servicio, y de aqui solo salen
 * dentro del cliente que habla con Meta. Para contestar, la tienda es la de la sesion, nunca un
 * dato que mande la pantalla: si la cuenta no es suya, la base no da ninguna.
 */
import "server-only";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { createAdminClient } from "@/lib/supabase/admin";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import {
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
} from "@/lib/whatsapp/presentacion";
import {
  CofreSinConfigurar, REDES_CON_LLAVE, abrirLlave, pruebaDelAppSecret, recifrarLlave, usaLaClaveActiva,
  type LugarDeLlave, type RedConLlave,
} from "./cofre";
import { esDelEquipo } from "./conexiones";
import { appDeLaRed } from "./config";

interface CuentaConectada {
  id: string;
  /** Quien la conecto. No viene en la base de antes de 20261228000000: ahi todas eran del equipo. */
  origen?: string | null;
}

/** Lo que se anota de una cuenta al revisar su llave. `reconectar` la tira; si la rechaza Meta, se anota solo. */
export type Revisada = "bien" | "falta_permiso" | "mensajes_apagados" | "reconectar";

/** Una llave ya abierta: con que se habla con Meta, y donde se anota lo que conteste. */
export interface LlaveAbierta {
  cliente: ClienteDeTienda;
  /** Contesta si quedo: no, si esa llave ya no es la de la cuenta o si fallo la base. */
  anotar: (como: Revisada) => Promise<boolean>;
  /** Solo de un WhatsApp: si Meta todavia tiene su numero. La base guarda desde cuando no. Nunca lanza. */
  anotarEnLaNube: (sigue: boolean) => Promise<void>;
}

export type LlaveDeCanal =
  /** `cliente` null: es del equipo y se contesta con el token de VICINO. */
  | { ok: true; cliente: null }
  | ({ ok: true } & LlaveAbierta)
  /** Un codigo propio, o null si fallo la base y se puede intentar otra vez. */
  | { ok: false; codigo: number | null };

const guardadaSchema = z.looseObject({ llave_id: z.uuid(), llave_cifrada: z.string() });

type Admin = ReturnType<typeof createAdminClient>;

export async function llaveDeCanal({ id, origen }: CuentaConectada, red: RedConLlave, tienda: string): Promise<LlaveDeCanal> {
  if (esDelEquipo({ origen })) return { ok: true, cliente: null };
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("leer_llave_de_red", { p_red: red, p_canal_id: id, p_negocio_id: tienda });
    if (error) {
      avisar(error, "leer", red, id);
      return { ok: false, codigo: null };
    }
    if (data === null) return { ok: false, codigo: CODIGO_HAY_QUE_RECONECTAR };
    const guardada = guardadaSchema.safeParse(data);
    if (!guardada.success) throw new Error("leer_llave_de_red devolvio una forma inesperada");
    const { llave_id: fila, llave_cifrada: cifrada } = guardada.data;
    return { ok: true, ...abierta(admin, id, cifrada, { fila, tienda, red }) };
  } catch (error) {
    // Falta algo nuestro, o la llave no abre. No es motivo para tirarla ni para pedir que conecten otra vez.
    avisar(error, "abrir", red, id);
    return { ok: false, codigo: error instanceof CofreSinConfigurar ? CODIGO_SIN_CONFIGURAR : CODIGO_RESPUESTA_INESPERADA };
  }
}

/** Una llave que toca revisar. Su texto cifrado no sale de este archivo. */
export interface LlavePorRevisar {
  red: RedConLlave;
  cuenta: string;
  tienda: string;
  /** Si sigue cifrada con una clave maestra anterior. Lanza si no hay una vigente. */
  conLaAnterior: () => boolean;
  /** La cifra con la vigente. No: mientras tanto dejo de ser la de esa cuenta, y la nueva no se toca. Lanza si no se pudo. */
  recifrar: () => Promise<boolean>;
  /** Lanza si no abre o si falta algo nuestro. */
  abrir: () => LlaveAbierta;
}

const porRevisarSchema = z.array(
  z.looseObject({ llave_id: z.uuid(), red: z.enum(REDES_CON_LLAVE), canal_id: z.uuid(), negocio_id: z.uuid(), llave_cifrada: z.string() }),
);

/** Las que nadie ha comprobado en las ultimas veinte horas, primero las que llevan mas. */
export async function llavesPorRevisar(limite: number): Promise<LlavePorRevisar[]> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("llaves_de_red_por_revisar", { p_limite: limite });
  if (error) throw error;
  const guardadas = porRevisarSchema.safeParse(data);
  if (!guardadas.success) throw new Error("llaves_de_red_por_revisar devolvio una forma inesperada");
  return guardadas.data.map(({ llave_id: fila, red, canal_id: cuenta, negocio_id: tienda, llave_cifrada: cifrada }) => {
    const lugar = { fila, tienda, red };
    return {
      red, cuenta, tienda,
      conLaAnterior: () => !usaLaClaveActiva(cifrada),
      recifrar: () => recifrar(admin, cifrada, lugar),
      abrir: () => abierta(admin, cuenta, cifrada, lugar),
    };
  });
}

async function recifrar(admin: Admin, cifrada: string, lugar: LugarDeLlave): Promise<boolean> {
  const nueva = recifrarLlave(cifrada, lugar);
  const { data, error } = await admin.rpc("recifrar_llave_de_red", { p_llave_id: lugar.fila, p_anterior: cifrada, p_nueva: nueva });
  if (error) throw error;
  return data;
}

const abierta = (admin: Admin, cuenta: string, cifrada: string, lugar: LugarDeLlave): LlaveAbierta => ({
  cliente: armarCliente(admin, cuenta, cifrada, lugar),
  anotar: (como) => anotar(admin, cuenta, lugar, como),
  anotarEnLaNube: (sigue) => anotarEnLaNube(admin, cuenta, lugar, sigue),
});

/** Todo lo que puede faltar se mira aqui, antes de preparar ningun envio. */
function armarCliente(admin: Admin, cuenta: string, cifrada: string, lugar: LugarDeLlave): ClienteDeTienda {
  const llave = abrirLlave(cifrada, lugar);
  const { secreto, version, baseUrl } = appDeLaRed(lugar.red);
  if (!secreto) throw new CofreSinConfigurar("Falta el App Secret.");
  return {
    version,
    baseUrl,
    token: llave,
    tienda: {
      prueba: (de) => pruebaDelAppSecret(de, secreto),
      rechazada: () => darPorPerdida(admin, cuenta, lugar),
    },
  };
}

/**
 * Se anota en esa llave y no en la cuenta: si el vendedor acaba de conectar otra vez, la base
 * dice que no, y la nueva se queda como esta.
 */
async function anotar(admin: Admin, cuenta: string, { fila, red }: LugarDeLlave, como: Revisada): Promise<boolean> {
  const { data, error } = await admin.rpc("anotar_conexion_de_red", { p_llave_id: fila, p_conexion: como });
  if (error) avisar(error, "anotar", red, cuenta);
  return data === true;
}

async function anotarEnLaNube(admin: Admin, cuenta: string, { fila, red }: LugarDeLlave, sigue: boolean): Promise<void> {
  const { error } = await admin.rpc("anotar_numero_en_la_nube", { p_llave_id: fila, p_sigue: sigue });
  // PGRST202: la base todavia no tiene la funcion. Sin ella la fila se queda como antes, y no es un fallo.
  if (error && error.code !== "PGRST202") avisar(error, "nube", red, cuenta);
}

const darPorPerdida = async (admin: Admin, cuenta: string, lugar: LugarDeLlave): Promise<number> =>
  (await anotar(admin, cuenta, lugar, "reconectar")) ? CODIGO_HAY_QUE_RECONECTAR : CODIGO_LLAVE_EN_DUDA;

function avisar(error: unknown, paso: string, red: RedConLlave, cuenta: string): void {
  Sentry.captureException(error, { tags: { action: "llaveDeCanal", red, paso }, extra: { cuenta } });
}
