import "server-only";

/**
 * Los pasos de una conexión de «Mis redes» en la base (la migración
 * 20261228000000_redes_del_vendedor). Es el único módulo de la web que usa la llave
 * de servicio para esto. La tienda se recibe como el User de auth.getUser(), no como
 * un id suelto: así no puede venir del navegador.
 *
 * De 20261229000300_avisos_de_meta aquí solo se anota de quién es cada llave: los avisos
 * los atienden sus rutas (app/api/redes/meta).
 *
 * De un pase, a la base solo le llega la huella. Un paso que la base no acepta
 * contesta "no_vale", sin decir por qué; uno que no se pudo dar, "sin_base".
 */
import * as Sentry from "@sentry/nextjs";
import type { PostgrestSingleResponse, SupabaseClient, User } from "@supabase/supabase-js";
import { z } from "zod";
import { diaEnCdmx } from "@/lib/actividad/marcar-visto";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database.types";
import { generarPase, huellaDePase } from "./cofre";
import { REDES_CONECTABLES, type FormaDeSoltar, type RedConectable } from "./estados-de-conexion";
import type { MotivoDelViaje } from "./finales-del-viaje";

/** Dónde se tocó «Conectar»: ahí se regresa. */
export type Superficie = "web" | "app";

/** Lo que lee quien quiso conectar una cuenta que ya tiene otra tienda. */
export const DE_OTRA_TIENDA = "Esa cuenta ya está conectada a otra tienda de VICINO. Si es tuya, escríbenos.";
const YA_TIENE_OTRO_NUMERO = "Tu tienda ya tiene otro número en VICINO. Para cambiarlo, escríbenos a admin@vicinomarket.com.";
const YA_TIENE_OTRA_CUENTA = "Tu tienda ya tiene otra cuenta de esa red en VICINO. Para cambiarla, escríbenos a admin@vicinomarket.com.";

/**
 * Lo que la base le dice a una persona, y cómo lo lee ella. Cualquier otro error no
 * se le enseña.
 */
const PARA_LA_PERSONA: ReadonlyMap<string, string> = new Map([
  ...[
    "Conectar redes todavía no está disponible en tu cuenta.",
    "Tu cuenta está suspendida.",
    "Llevas muchos intentos. Espera una hora.",
    "No encontramos esta conexión. Empieza de nuevo.",
    "Esta conexión ya se usó o se venció. Empieza de nuevo.",
    "Esta conexión se venció. Empieza de nuevo.",
    "Esa cuenta no es de las que compartiste.",
  ].map((texto) => [texto, texto] as const),
  // La que ya desconectó sigue ocupando su lugar. Esto vale siempre; si ella la puede quitar, se le dice cómo (SI_LA_PUEDE_QUITAR).
  ["Ya tienes otro número conectado. Quita ese primero.", YA_TIENE_OTRO_NUMERO],
  ["Ya tienes otra cuenta conectada. Quita esa primero.", YA_TIENE_OTRA_CUENTA],
  ["Esa cuenta ya está conectada a otra tienda de VICINO.", DE_OTRA_TIENDA],
]);
export const NO_LA_ENCONTRAMOS = "No encontramos esta conexión. Empieza de nuevo.";
/** Los mismos dos, cuando la que ocupa su lugar la puede quitar ella: sin el nombre del botón, parece que con desconectarla basta. */
export const SI_LA_PUEDE_QUITAR: ReadonlyMap<string, string> = new Map([
  [YA_TIENE_OTRO_NUMERO, "Ya tienes otro número. Primero quítalo abajo con «Quitar y borrar»: con «Desconectar» no basta."],
  [YA_TIENE_OTRA_CUENTA, "Ya tienes otra cuenta de esa red. Primero quítala abajo con «Quitar y borrar»: con «Desconectar» no basta."],
]);

export type Paso =
  | "empezar" | "abrir" | "volver" | "canjear" | "permisos" | "cuentas" | "portafolio" | "fallar" | "cancelar" | "ver" | "terminar"
  | "comprobar" | FormaDeSoltar | "de_quien";

/**
 * A Sentry va qué paso falló y un código, en un error hecho aquí. El de Postgres no:
 * su detalle copia la fila. El de Meta tampoco: puede traer la dirección con la llave.
 */
export function reportarPaso(paso: Paso, codigo: string): void {
  Sentry.captureException(new Error("Falló un paso para conectar una red"), { tags: { action: "viaje-de-redes", paso, codigo } });
}

/**
 * Dos tiendas quieren la misma cuenta: puede ser alguien con dos perfiles en VICINO, o una cuenta que conectó quien no
 * debía. No es un fallo, y solo el equipo lo puede resolver. Va en qué red fue, sin la cuenta ni las tiendas: quien la
 * quería escribe. Uno al día por red, para que uno sin cerrar no esconda los siguientes.
 */
export function avisarQueLaTieneOtraTienda(red: RedConectable): void {
  Sentry.captureMessage("Quisieron conectar una red que ya tiene otra tienda", {
    level: "warning",
    fingerprint: ["viaje-de-redes", "de_otra_tienda", red, diaEnCdmx(new Date())],
    tags: { action: "viaje-de-redes", paso: "terminar", red, motivo: "de_otra_tienda" },
  });
}

/** `rechazo`: la base dijo que no, con algo que la persona puede leer. */
type Respuesta<T> = { dijo: T } | { rechazo: string } | "sin_base";

async function dar<T>(paso: Paso, llamar: () => PromiseLike<PostgrestSingleResponse<T>>): Promise<Respuesta<T>> {
  try {
    const { data, error } = await llamar();
    if (!error) return { dijo: data };
    const rechazo = PARA_LA_PERSONA.get(error.message);
    if (rechazo) return { rechazo };
    reportarPaso(paso, error.code || "sin_respuesta");
  } catch (error) {
    reportarPaso(paso, error instanceof Error ? error.name : "desconocido");
  }
  return "sin_base";
}

const INTENTALO = "Inténtalo de nuevo en un momento.";

/**
 * Abre un intento y da su boleto. En la web, además, el pase de inicio que se queda
 * en este navegador; en la app no hay, porque el viaje sigue en el del teléfono.
 */
export async function empezarViaje(
  quien: User,
  { red, superficie }: { red: RedConectable; superficie: Superficie },
): Promise<{ boleto: string; inicio: string | null } | { error: string }> {
  const boleto = generarPase();
  const inicio = superficie === "web" ? generarPase() : null;
  const respuesta = await dar("empezar", () =>
    createAdminClient().rpc("empezar_conexion_de_red", {
      p_negocio_id: quien.id,
      p_red: red,
      p_superficie: superficie,
      p_estado_hash: huellaDePase(boleto),
      p_inicio_hash: inicio === null ? undefined : huellaDePase(inicio),
    }));
  if (respuesta === "sin_base") return { error: `No pudimos abrir la conexión. ${INTENTALO}` };
  return "rechazo" in respuesta ? { error: respuesta.rechazo } : { boleto, inicio };
}

/** La tienda de un intento: la base dice cuál es, no la dirección. */
const tiendaSchema = z.object({ red: z.enum(REDES_CONECTABLES), tienda: z.string(), usuario: z.string(), desde: z.string() });
/** `segundos`: lo que le queda al viaje. La base de antes de 20261231000600 no lo dice. */
const abiertoSchema = tiendaSchema.extend({ segundos: z.number().optional() });
const vueltaSchema = tiendaSchema.extend({ intento_id: z.string(), negocio_id: z.string(), superficie: z.enum(["web", "app"]) });

/** Lo que contesta la base, comprobado. Null y un rechazo son lo mismo para quien no tiene sesión: no vale. */
function leer<T>(paso: Paso, schema: z.ZodType<T>, respuesta: Respuesta<unknown>): T | "no_vale" | "sin_base" {
  if (respuesta === "sin_base") return "sin_base";
  if ("rechazo" in respuesta || respuesta.dijo === null) return "no_vale";
  const { success, data } = schema.safeParse(respuesta.dijo);
  if (success) return data;
  reportarPaso(paso, "forma_inesperada");
  return "sin_base";
}

/** Cambia el boleto, una sola vez, por un pase que se queda en este navegador. */
export async function abrirViaje(
  { boleto, inicio }: { boleto: string; inicio: string | null },
): Promise<(z.infer<typeof abiertoSchema> & { navegador: string }) | "no_vale" | "sin_base"> {
  const navegador = generarPase();
  const respuesta = await dar("abrir", () =>
    createAdminClient().rpc("abrir_conexion_de_red", {
      p_estado_hash: huellaDePase(boleto),
      p_navegador_hash: huellaDePase(navegador),
      p_inicio_hash: inicio === null ? undefined : huellaDePase(inicio),
    }));
  const abierto = leer("abrir", abiertoSchema, respuesta);
  return typeof abierto === "string" ? abierto : { ...abierto, navegador };
}

/** Meta regresó: el estado y el navegador, juntos y una sola vez. `estado` ya es una huella. */
export async function recibirVuelta(
  { estado, navegador }: { estado: string; navegador: string },
): Promise<z.infer<typeof vueltaSchema> | "no_vale" | "sin_base"> {
  const respuesta = await dar("volver", () =>
    createAdminClient().rpc("recibir_vuelta_de_red", { p_estado_hash: estado, p_navegador_hash: huellaDePase(navegador) }));
  return leer("volver", vueltaSchema, respuesta);
}

/**
 * Deja la llave, ya cifrada, esperando a que la tienda confirme. Lanza si no se guardó o
 * no se sabe: quien la atrapa cierra el viaje y con eso se tira. El nombre del error es
 * el código, que es lo único que se cuenta: el texto de la base puede copiar la fila.
 */
export async function guardarLlaveDelViaje(
  intento: string,
  llave: {
    fila: string; cifrada: string; permisos: string[]; opciones: Json; comprobante: string;
    portafolio: string | undefined; configuracion: string; vence: Date | null;
  },
): Promise<void> {
  const { error } = await createAdminClient().rpc("guardar_llave_de_red", {
    p_intento_id: intento,
    p_llave_id: llave.fila,
    p_llave_cifrada: llave.cifrada,
    p_permisos: llave.permisos,
    p_opciones: llave.opciones,
    p_comprobante_hash: llave.comprobante,
    p_negocio_meta_id: llave.portafolio,
    p_configuracion_id: llave.configuracion,
    p_vence_at: llave.vence?.toISOString(),
  });
  if (error) throw Object.assign(new Error("No se sabe si la llave se guardó"), { name: `guardar_${error.code || "sin_respuesta"}` });
}

/**
 * Anota de quién es, según Meta, una llave ya guardada: con ese número avisa si la persona quita
 * el permiso o pide que se borre lo suyo. Sin él se conecta igual, y el equipo se entera.
 */
export async function anotarDeQuienEs(fila: string, usuario: string | undefined): Promise<void> {
  if (usuario === undefined) return reportarPaso("de_quien", "sin_usuario");
  await dar("de_quien", () => createAdminClient().rpc("anotar_usuario_de_llave", { p_llave_id: fila, p_usuario_meta_id: usuario }));
}

/** Cierra un intento que no conectó nada. Si no se puede, se vence solo. */
export async function cerrarSinConectar(intento: string, motivo: MotivoDelViaje): Promise<void> {
  await dar("fallar", () => createAdminClient().rpc("fallar_conexion_de_red", { p_intento_id: intento, p_motivo: motivo }));
}

/** Tira la llave de ese intento. `ya_confirmada`: la tienda ya la tiene, y desde aquí no se quita. */
export async function cancelarViaje(navegador: string): Promise<"cancelada" | "ya_confirmada" | "sin_base"> {
  const respuesta = await dar("cancelar", () =>
    createAdminClient().rpc("cancelar_conexion_de_red", { p_navegador_hash: huellaDePase(navegador) }));
  if (respuesta === "sin_base" || "rechazo" in respuesta) return "sin_base";
  return respuesta.dijo ? "cancelada" : "ya_confirmada";
}

export interface ConexionPorConfirmar {
  red: RedConectable;
  cuentas: Array<{ id: string; nombre: string | null }>;
}
const porConfirmarSchema = z.object({
  red: z.enum(REDES_CONECTABLES),
  opciones: z.array(z.object({ cuenta_id: z.string(), nombre: z.string().nullable() })),
});

/** Lo que espera confirmación, con la sesión de la tienda: la base solo se lo enseña a quien empezó. */
export async function verConexionPorConfirmar(
  conSuSesion: SupabaseClient<Database>,
  comprobante: string,
): Promise<ConexionPorConfirmar | "no_vale" | "sin_base"> {
  const respuesta = await dar("ver", () => conSuSesion.rpc("ver_conexion_de_red", { p_comprobante_hash: huellaDePase(comprobante) }));
  const vista = leer("ver", porConfirmarSchema, respuesta);
  if (typeof vista === "string") return vista;
  return { red: vista.red, cuentas: vista.opciones.map(({ cuenta_id: id, nombre }) => ({ id, nombre: nombre?.trim() || null })) };
}

/**
 * La tienda confirma con su sesión y el comprobante. Null: quedó conectada. Con
 * "sin_base" no se sabe: pudo quedar conectada y perderse la respuesta.
 */
export async function terminarViaje(
  quien: User,
  { comprobante, cuenta }: { comprobante: string; cuenta: string },
): Promise<{ rechazo: string } | "sin_base" | null> {
  const respuesta = await dar("terminar", () =>
    createAdminClient().rpc("terminar_conexion_de_red", {
      p_negocio_id: quien.id,
      p_comprobante_hash: huellaDePase(comprobante),
      p_cuenta_id: cuenta,
    }));
  return respuesta === "sin_base" || "rechazo" in respuesta ? respuesta : null;
}

/**
 * La tienda suelta, con su sesión, una cuenta que ella conectó, o la quita con sus conversaciones.
 * False: ya no la tiene. Con "sin_base" no se sabe: pudo hacerse y perderse la respuesta.
 */
export async function soltarCuenta(
  conSuSesion: SupabaseClient<Database>,
  { red, canal, como }: { red: RedConectable; canal: string; como: FormaDeSoltar },
): Promise<boolean | "sin_base"> {
  const suya = { p_red: red, p_canal_id: canal };
  const respuesta = await dar(como, () =>
    como === "quitar" ? conSuSesion.rpc("quitar_mi_red", suya) : conSuSesion.rpc("desconectar_mi_red", suya));
  return respuesta === "sin_base" || "rechazo" in respuesta ? "sin_base" : respuesta.dijo;
}
