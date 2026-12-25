/**
 * Una tienda que conecta su Messenger o su Instagram contra un Meta fingido (apps/web/lib/pruebas/meta-falso.ts), con todo
 * lo demas de verdad sobre la base de PGlite (viaje-de-redes.ts). Lo comparten las pruebas de conectar, soltar y revisar.
 */
import assert from "node:assert/strict";
import { mock } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { TAREAS, metaFalso, type InstagramFalso, type OpcionesDeMeta, type PaginaFalsa, type PeticionAMeta } from "../../apps/web/lib/pruebas/meta-falso";
import { aplicar } from "./pglite-moderacion";
import { AVISOS, BORRAR, MIGRACION, SOLTAR, cargarCofre, crearBaseDeRedes, entorno, idDeMeta, nuevaTienda, type Cofre, type Fila } from "./pglite-redes";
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
  for (const migracion of [MIGRACION, SOLTAR, AVISOS, BORRAR]) await aplicar(db, migracion);
  cofre = await cargarCofre();
}
export async function cerrarBase(): Promise<void> {
  mock.restoreAll();
  await db?.close();
}

export const filas = async <T = Fila>(sql: string, valores: unknown[] = []) => (await db.query<T>(sql, valores)).rows;
export const canalesDe = (tienda: string) => filas("select plataforma, cuenta_id, pagina_id, nombre_mostrado, estado, origen, conexion from public.canales_meta where negocio_id = $1", [tienda]);
export const llavesDe = (tienda: string) => filas<{ estado: string; retirada_por: string | null; llave_cifrada: string | null }>(
  "select estado, retirada_por, llave_cifrada from redes_privadas.llaves where negocio_id = $1 order by created_at", [tienda]);
export const finalDe = async (tienda: string) => (await filas("select paso, motivo from redes_privadas.intentos where negocio_id = $1 order by created_at desc limit 1", [tienda]))[0];

export const nuevaPagina = (name = "Panadería Ana"): PaginaFalsa => ({ id: idDeMeta(), name, tasks: TAREAS });
export const nuevoInstagram = (username = "panaderia.ana"): InstagramFalso => ({ id: idDeMeta(), username });

/** Las que ya se conectan con Meta. */
export const CON_META = ["messenger", "instagram"] as const;
export interface Escena { red?: (typeof CON_META)[number]; deMeta?: Partial<OpcionesDeMeta>; servidor?: OpcionesDelServidor }

/** Una tienda, su navegador, su Meta y VICINO encendido. `escena.enSuLugar` cambia lo que contesta Meta sobre la marcha. */
export async function preparar({ red = "messenger", deMeta = {}, servidor = {} }: Escena = {}) {
  const enVivo: { enSuLugar?: (peticion: PeticionAMeta) => Response | Error | undefined } = {};
  const suyas = red === "instagram" ? { instagram: deMeta.instagram ?? [nuevoInstagram()] } : { paginas: deMeta.paginas ?? [nuevaPagina()] };
  /** Las cuentas que compartio en Meta. */
  const cuentas: ReadonlyArray<{ id: string }> = suyas.instagram ?? suyas.paginas;
  const meta = metaFalso({
    app: CONFIGURADO.META_APP_ID, secreto: CONFIGURADO.META_APP_SECRET, regreso: `${CONECTAR}/api/redes/vuelta`,
    enSuLugar: (peticion) => enVivo.enSuLugar?.(peticion), ...deMeta, ...suyas,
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
    return { estado: cofre.huellaDePase(boleto), destino: ((await cambio.json()) as { destino: string | null }).destino };
  }
  /** La persona decide en esa ventana y Meta la regresa. */
  const volver = (estado: string, resultado = `code=${meta.nuevoCodigo()}`, quien = navegador) =>
    vicino.visitar(quien, `${CONECTAR}/api/redes/vuelta?state=${estado}&${resultado}`, { desde: "https://www.facebook.com/" });
  const hastaListo = async (quien = navegador) => comprobanteDe((await volver((await hastaMeta(quien)).estado, undefined, quien)).html);
  const confirmar = (comprobante: string, cuenta = cuentas[0]!.id, quien = navegador) => vicino.enMisRedes(quien, (a) => a.confirmarConexion(comprobante, cuenta));
  const comprobar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.comprobarConexion(cual));
  const desconectar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.desconectarConexion(cual));
  const quitar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.quitarConexion(cual));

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
