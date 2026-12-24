/**
 * Con que llave se contesta en una cuenta conectada: si la conecto el equipo, con el token
 * de VICINO; si la conecto el vendedor, con la suya, que se le pide a la base y se abre aqui.
 *
 * Es el unico sitio que lee esas llaves con la credencial de servicio, y de aqui solo salen
 * dentro del cliente que habla con Meta. La tienda es la de la sesion, nunca un dato que
 * mande la pantalla: si la cuenta no es suya, la base no da ninguna.
 */
import "server-only";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { createAdminClient } from "@/lib/supabase/admin";
import { direccionDeGraph, secretoAppWhatsApp } from "@/lib/whatsapp/config";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import {
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
} from "@/lib/whatsapp/presentacion";
import { CofreSinConfigurar, abrirLlave, pruebaDelAppSecret, type LugarDeLlave, type RedConLlave } from "./cofre";
import { direccionDeMeta, secretoAppMeta } from "./config";

interface CuentaConectada {
  id: string;
  /** Quien la conecto. No viene en la base de antes de 20261228000000: ahi todas eran del equipo. */
  origen?: string | null;
}

/** Lo que se anota de una cuenta al revisar su llave. `reconectar` la tira; si la rechaza Meta, se anota solo. */
type Revisada = "bien" | "falta_permiso" | "mensajes_apagados" | "reconectar";

export type LlaveDeCanal =
  /** `cliente` null: es del equipo y se contesta con el token de VICINO. */
  | { ok: true; cliente: null }
  /** `anotar` contesta si quedo: no, si esa llave ya no es la de la cuenta o si fallo la base. */
  | { ok: true; cliente: ClienteDeTienda; anotar: (como: Revisada) => Promise<boolean> }
  /** Un codigo propio, o null si fallo la base y se puede intentar otra vez. */
  | { ok: false; codigo: number | null };

const guardadaSchema = z.looseObject({ llave_id: z.uuid(), llave_cifrada: z.string() });

type Admin = ReturnType<typeof createAdminClient>;

export const esDelEquipo = ({ origen }: Pick<CuentaConectada, "origen">): boolean => (origen ?? "equipo") === "equipo";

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
    const lugar = { fila, tienda, red };
    return { ok: true, cliente: armarCliente(admin, id, cifrada, lugar), anotar: (como) => anotar(admin, id, lugar, como) };
  } catch (error) {
    // Falta algo nuestro, o la llave no abre. No es motivo para tirarla ni para pedir que conecten otra vez.
    avisar(error, "abrir", red, id);
    return { ok: false, codigo: error instanceof CofreSinConfigurar ? CODIGO_SIN_CONFIGURAR : CODIGO_RESPUESTA_INESPERADA };
  }
}

/** Todo lo que puede faltar se mira aqui, antes de preparar ningun envio. */
function armarCliente(admin: Admin, cuenta: string, cifrada: string, lugar: LugarDeLlave): ClienteDeTienda {
  const llave = abrirLlave(cifrada, lugar);
  const esWhatsApp = lugar.red === "whatsapp";
  const appSecret = esWhatsApp ? secretoAppWhatsApp() : secretoAppMeta();
  if (!appSecret) throw new CofreSinConfigurar("Falta el App Secret.");
  return {
    ...(esWhatsApp ? direccionDeGraph() : direccionDeMeta()),
    token: llave,
    tienda: {
      prueba: (de) => pruebaDelAppSecret(de, appSecret),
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

const darPorPerdida = async (admin: Admin, cuenta: string, lugar: LugarDeLlave): Promise<number> =>
  (await anotar(admin, cuenta, lugar, "reconectar")) ? CODIGO_HAY_QUE_RECONECTAR : CODIGO_LLAVE_EN_DUDA;

function avisar(error: unknown, paso: string, red: RedConLlave, cuenta: string): void {
  Sentry.captureException(error, { tags: { action: "llaveDeCanal", red, paso }, extra: { cuenta } });
}
