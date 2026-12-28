/**
 * Una tienda que conecta su Messenger, su Instagram o su WhatsApp contra un Meta fingido (apps/web/lib/pruebas/meta-falso.ts),
 * con todo lo demas de verdad sobre la base de PGlite (viaje-de-redes.ts). Lo comparten las pruebas de conectar, soltar y revisar.
 */
import assert from "node:assert/strict";
import { mock } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  TAREAS, metaFalso, type InstagramFalso, type NumeroFalso, type OpcionesDeMeta, type PaginaFalsa, type PeticionAMeta, type WhatsAppFalso,
} from "../../apps/web/lib/pruebas/meta-falso";
import { aplicar } from "./pglite-moderacion";
import { ADMIN, cargarCofre, crearBaseDeRedes, entorno, idDeMeta, lasQueSiguen, llamar, nuevaTienda, type Cofre, type Fila } from "./pglite-redes";
import {
  CONECTAR, CONFIGURADO, Navegador, boletoDe, comprobanteDe, encender, type OpcionesDelServidor, type Servidor,
} from "./viaje-de-redes";

/** La base y el cofre de la corrida: los pone abrirBase(). */
export let db: PGlite;
export let cofre: Cofre;
const consola: unknown[] = [];
/** Todo lo que lleva algo, tambien lo que JSON se calla: el texto, la pila y la causa de un error. */
const escribir = (algo: unknown): string => JSON.stringify(algo, (_clave, valor: unknown) =>
  valor instanceof Error ? { ...valor, texto: String(valor), pila: valor.stack, causa: valor.cause } : valor instanceof Map ? [...valor] : valor) ?? "";

export async function abrirBase(): Promise<void> {
  for (const nivel of ["log", "info", "warn", "error", "debug"] as const) mock.method(console, nivel, (...que: unknown[]) => { consola.push(que); });
  db = await crearBaseDeRedes();
  for (const migracion of lasQueSiguen()) await aplicar(db, migracion);
  cofre = await cargarCofre();
}
export async function cerrarBase(): Promise<void> {
  mock.restoreAll();
  await db?.close();
}

export const filas = async <T = Fila>(sql: string, valores: unknown[] = []) => (await db.query<T>(sql, valores)).rows;
/** Donde guarda la base las de cada red. */
export const TABLA = { messenger: "canales_meta", instagram: "canales_meta", whatsapp: "canales_whatsapp" } as const;
/** Las de las dos tablas, con los mismos nombres que usa la app. De un numero, `pagina_id` es su cuenta de WhatsApp. */
export const CANALES = `(
  select id, negocio_id, plataforma, cuenta_id, pagina_id, nombre_mostrado, estado, origen, conexion, conexion_at from public.canales_meta
  union all
  select id, negocio_id, 'whatsapp', phone_number_id, waba_id, numero_mostrado, estado, origen, conexion, conexion_at from public.canales_whatsapp) canales`;
export const canalesDe = (tienda: string) => filas(`select plataforma, cuenta_id, pagina_id, nombre_mostrado, estado, origen, conexion from ${CANALES} where negocio_id = $1`, [tienda]);
export const canalDe = async (tienda: string) =>
  (await filas<{ id: string; estado: string; origen: string; conexion: string }>(`select id, estado, origen, conexion from ${CANALES} where negocio_id = $1`, [tienda]))[0]!;
/** Lo que ademas lleva la conexion que su tienda puede quitar: cual es. */
export const seQuita = async (tienda: string) => ({ seBorra: true, paraQuitar: (await canalDe(tienda)).id });
export const llavesDe = (tienda: string) => filas<{ estado: string; retirada_por: string | null; llave_cifrada: string | null }>(
  "select estado, retirada_por, llave_cifrada from redes_privadas.llaves where negocio_id = $1 order by created_at", [tienda]);
export const finalDe = async (tienda: string) => (await filas("select paso, motivo from redes_privadas.intentos where negocio_id = $1 order by created_at desc limit 1", [tienda]))[0];

export const nuevaPagina = (name = "Panadería Ana"): PaginaFalsa => ({ id: idDeMeta(), name, tasks: TAREAS });
export const nuevoInstagram = (username = "panaderia.ana"): InstagramFalso => ({ id: idDeMeta(), username });
/** Un numero que se sigue usando en el telefono y ya funciona con Meta. */
export const nuevoNumero = (display_phone_number = "+52 222 555 0101"): NumeroFalso => ({ id: idDeMeta(), display_phone_number, is_on_biz_app: true, platform_type: "CLOUD_API" });
export const nuevoWhatsApp = (...numeros: NumeroFalso[]): WhatsAppFalso => ({ id: idDeMeta(), numeros: numeros.length > 0 ? numeros : [nuevoNumero()] });

export const CON_META = ["messenger", "instagram", "whatsapp"] as const;
export type RedConMeta = (typeof CON_META)[number];
export interface Escena { red?: RedConMeta; deMeta?: Partial<OpcionesDeMeta>; servidor?: OpcionesDelServidor }
/** Una de las que compartio. `avisosEn`: donde se prenden sus avisos; los de un numero, en su cuenta de WhatsApp. */
export interface Compartida { id: string; avisosEn: string }

/** Lo que hace el equipo desde su panel, que tiene uno para WhatsApp y otro para las demas. */
export const conectaElEquipo = (red: RedConMeta, tienda: string, { id, avisosEn }: Compartida, nombre: string | null = null) => {
  const [funcion, suyos]: [string, Fila] = red === "whatsapp"
    ? ["conectar_canal_whatsapp", { p_phone_number_id: id, p_waba_id: avisosEn, p_numero_mostrado: nombre }]
    : ["conectar_canal_meta", { p_plataforma: red, p_cuenta_id: id, p_pagina_id: avisosEn, p_nombre_mostrado: nombre }];
  return llamar<string>(db, "authenticated", ADMIN, funcion, { p_negocio_id: tienda, ...suyos });
};
export const pausaElEquipo = (red: RedConMeta, canal: string) =>
  llamar(db, "authenticated", ADMIN, `cambiar_estado_canal_${red === "whatsapp" ? "whatsapp" : "meta"}`, { p_canal_id: canal, p_activo: false });

function queComparte(red: RedConMeta, { paginas, instagram, whatsapp }: Partial<OpcionesDeMeta>): { cuentas: Compartida[]; enMeta: Partial<OpcionesDeMeta> } {
  if (red === "whatsapp") {
    const suyas = whatsapp ?? [nuevoWhatsApp()];
    // Su ventana la abre un guion: el canje no lleva direccion de regreso.
    return { cuentas: suyas.flatMap(({ id: avisosEn, numeros = [] }) => numeros.map(({ id }) => ({ id, avisosEn }))), enMeta: { whatsapp: suyas, regreso: null } };
  }
  const suyas = red === "instagram" ? { instagram: instagram ?? [nuevoInstagram()] } : { paginas: paginas ?? [nuevaPagina()] };
  return { cuentas: (suyas.instagram ?? suyas.paginas).map(({ id }) => ({ id, avisosEn: id })), enMeta: suyas };
}

/** Una tienda, su navegador, su Meta y VICINO encendido. `escena.enSuLugar` cambia lo que contesta Meta sobre la marcha. */
export async function preparar({ red = "messenger", deMeta = {}, servidor = {} }: Escena = {}) {
  const enVivo: { enSuLugar?: (peticion: PeticionAMeta) => Response | Error | undefined } = {};
  const { cuentas, enMeta } = queComparte(red, deMeta);
  const meta = metaFalso({
    app: CONFIGURADO.META_APP_ID, secreto: CONFIGURADO.META_APP_SECRET, regreso: `${CONECTAR}/api/redes/vuelta`,
    enSuLugar: (peticion) => enVivo.enSuLugar?.(peticion), ...deMeta, ...enMeta,
  });
  const vicino = await encender(db, cofre, { ...servidor, meta });
  const tienda = await nuevaTienda(db, { nombre: "Ana", negocio: "Panadería Ana" });
  const navegador = new Navegador("web");
  navegador.entrar(tienda);

  /** «Conectar» hasta la ventana de Meta. */
  async function hastaMeta(quien = navegador) {
    const respuesta = await vicino.enMisRedes(quien, (a) => a.empezarConexion(red));
    assert.ok("irA" in respuesta, JSON.stringify(respuesta));
    const boleto = boletoDe(respuesta.irA);
    const cambio = await vicino.pedir(quien, `${CONECTAR}/api/redes/boleto`, { metodo: "POST", cuerpo: JSON.stringify({ boleto }), desde: `${CONECTAR}/conectar/${red}` });
    assert.equal(cambio.status, 200);
    const { destino = null, ventana = null } = (await cambio.json()) as { destino?: string | null; ventana?: Fila | null };
    return { estado: cofre.huellaDePase(boleto), destino, ventana };
  }
  /** La persona decide en esa ventana y Meta la regresa. En WhatsApp no: el codigo lo manda la pagina, y de ahi va a «Listo». */
  async function volver(estado: string, resultado = `code=${meta.nuevoCodigo()}`, quien = navegador) {
    if (red !== "whatsapp") return vicino.visitar(quien, `${CONECTAR}/api/redes/vuelta?state=${estado}&${resultado}`, { desde: "https://www.facebook.com/" });
    const desde = `${CONECTAR}/conectar/whatsapp`;
    const cuerpo = JSON.stringify({ estado, codigo: resultado.replace("code=", "") });
    const mandado = await vicino.pedir(quien, `${CONECTAR}/api/redes/whatsapp/codigo`, { metodo: "POST", cuerpo, desde });
    assert.equal(mandado.status, 200);
    return vicino.visitar(quien, `${CONECTAR}/conectar/listo?v=${((await mandado.json()) as { clave: string }).clave}`, { desde });
  }
  const hastaListo = async (quien = navegador) => comprobanteDe((await volver((await hastaMeta(quien)).estado, undefined, quien)).html);
  const confirmar = (comprobante: string, cuenta = cuentas[0]!.id, quien = navegador) => vicino.enMisRedes(quien, (a) => a.confirmarConexion(comprobante, cuenta));
  const comprobar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.comprobarConexion(cual));
  const desconectar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.desconectarConexion(cual));
  /** `canal`: la que se ve en su pantalla. Si no se dice, la que tiene ahora. */
  async function quitar(quien = navegador, cual: unknown = red, canal?: unknown) {
    const [deAhora] = await filas<{ id: string }>(`select id from ${CANALES} where negocio_id = $1`, [tienda]);
    return vicino.enMisRedes(quien, (a) => a.quitarConexion(cual, canal ?? deAhora?.id));
  }

  return {
    meta, vicino, tienda, navegador, cuentas, enVivo, hastaMeta, volver, hastaListo, confirmar, comprobar, desconectar, quitar,
    /** Con su cuenta ya conectada. */
    async conectada() {
      const terminada = await confirmar(await hastaListo());
      assert.ok("conexion" in terminada, JSON.stringify(terminada));
      return terminada.conexion;
    },
    enPantalla: async (quien = navegador) => (await vicino.verMisRedes(quien)).find((una) => una.red === red)!,
    avisosDeSentry: () => vicino.sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: Fila }).tags),
    /** Ninguna llave, ni el App Secret, sale de donde tiene que estar. `otros`: lo que ademas se pidio por otros servidores. */
    sinRastro(...otros: Servidor[]) {
      const secretos = [...meta.secretas, CONFIGURADO.META_APP_SECRET, entorno(1).REDES_LLAVE_MAESTRA_1];
      const lugares = {
        "lo que recibió el navegador": [navegador.recibidas, navegador.pedidas, navegador.cookies],
        Sentry: [vicino, ...otros].map(({ sentry }) => [sentry.captureException.llamadas, sentry.captureMessage.llamadas]),
        consola,
        // El canje si lleva el App Secret: es como lo pide Meta, y lo que ve Sentry de esa direccion va en saneo-graph.test.ts.
        "una dirección de Meta": meta.peticiones.filter(({ url }) => !url.pathname.endsWith("/oauth/access_token")).map(({ url }) => decodeURIComponent(url.href)),
        "la base": [vicino, ...otros].map(({ argumentos }) => argumentos),
      };
      for (const [lugar, contenido] of Object.entries(lugares)) {
        const escrito = escribir(contenido);
        for (const secreto of secretos) assert.ok(!escrito.includes(secreto) && !escrito.includes(secreto.slice(8, 24)), `${lugar} lleva una llave`);
      }
    },
  };
}
export type Preparada = Awaited<ReturnType<typeof preparar>>;

/** Las de prender, apagar o ver sus avisos. */
export const DE_LOS_AVISOS = ({ url }: PeticionAMeta) => url.pathname.endsWith("/subscribed_apps");
/** Los dos permisos, que es lo que da una cuenta bien conectada. */
export const LOS_DOS = ["ver_cuenta", "mensajes"];
