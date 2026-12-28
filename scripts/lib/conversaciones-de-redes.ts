/**
 * Lo que pasa en una conversacion de WhatsApp, Instagram o Messenger, dicho igual en las tres: quien escribe, contesta desde
 * su telefono, edita, retira o lee. Cada cosa llega como la manda Meta, firmada, y se lee como quedo guardada. Y lo que se
 * le hace a una cuenta: soltarla, quitarla, o pedir en Meta que se borre.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  ADMIN, avisoDeMeta, avisoDeWhatsApp, llamar, nuevaTienda, pagina, pasosEn, telefono, type Base, type Cofre, type Cuenta, type Fila, type Red,
} from "./pglite-redes";

/** Una cuenta conectada a una tienda. */
export interface Suya { red: Red; tienda: string; cuenta: Cuenta; canal: string; llave: string }

export interface Suceso {
  que: "escribe" | "contesta" | "edita" | "retira" | "leyo" | "entregado";
  /** El mensaje del que se trata, como lo identifica Meta. */
  id?: string;
  dice?: string;
  /** La hora de Meta, en milisegundos. Repetido, trae la misma. */
  cuando?: number;
  /** La otra persona. En WhatsApp puede no ensenar su numero (null) y llegar con su identificador. */
  de?: string | null;
  bsuid?: string;
  nombre?: string;
  /** Lo hizo la tienda, desde su telefono. */
  laTienda?: boolean;
}

export const CLIENTA: Record<Red, string> = { whatsapp: "5212220000001", instagram: "900000000000001", messenger: "900000000000001" };

export const hace = (milisegundos: number) => Date.now() - milisegundos;

let folio = 0;
/** Sirve de wamid y de mid. */
export const nuevoId = () => `mid.prueba.${String(++folio).padStart(6, "0")}`;
/** Un texto que no esta en ningun otro lado, para poder buscarlo. */
export const unico = (texto: string) => `${texto} ${randomBytes(5).toString("hex")}`;

const deCual = (red: Red) => (red === "whatsapp" ? "whatsapp" : "meta");
export const tabla = (red: Red, que: "canales" | "conversaciones" | "mensajes") => `public.${que}_${deCual(red)}`;

/** El aviso de algo que paso en esa cuenta. */
export function avisoDe(secreto: string, red: Red, cuenta: string, suceso: Suceso) {
  const { que, id = nuevoId(), dice = "Hola", cuando = Date.now(), de = CLIENTA[red], bsuid, nombre, laTienda = que === "contesta" } = suceso;
  if (red !== "whatsapp") {
    const lados = laTienda ? [cuenta, de] : [de, cuenta];
    const cosa = {
      escribe: { message: { mid: id, text: dice } },
      contesta: { message: { mid: id, text: dice, is_echo: true } },
      edita: { message_edit: { mid: id, text: dice, num_edit: ++folio } },
      retira: { message: { mid: id, is_deleted: true } },
      // Instagram dice que mensaje; Messenger, hasta que hora.
      leyo: { read: red === "instagram" ? { mid: id } : { watermark: cuando } },
      entregado: { delivery: { watermark: cuando } },
    }[que];
    return avisoDeMeta(secreto, red, cuenta, [{ sender: { id: lados[0] }, recipient: { id: lados[1] }, timestamp: cuando, ...cosa }], Date.now() + ++folio);
  }

  const timestamp = String(Math.floor(cuando / 1000));
  if (que === "leyo" || que === "entregado") {
    const estado = { id, status: que === "leyo" ? "read" : "delivered", timestamp, recipient_id: de ?? undefined, recipient_user_id: bsuid };
    return avisoDeWhatsApp(secreto, [{ numero: cuenta, value: { statuses: [estado] } }]);
  }
  // Una edicion o un retiro traen su propio id, y dentro el del mensaje.
  const cosa = {
    escribe: { id, type: "text", text: { body: dice } },
    contesta: { id, type: "text", text: { body: dice } },
    edita: { id: nuevoId(), type: "edit", edit: { original_message_id: id, message: { type: "text", text: { body: dice } } } },
    retira: { id: nuevoId(), type: "revoke", revoke: { original_message_id: id } },
  }[que];
  const lados = laTienda ? { from: "5212229999999", to: de ?? undefined, to_user_id: bsuid } : { from: de ?? undefined, from_user_id: bsuid };
  const contacts = [{ wa_id: de ?? undefined, user_id: bsuid, profile: { name: nombre } }];
  return avisoDeWhatsApp(secreto, [laTienda
    ? { numero: cuenta, field: "smb_message_echoes", value: { message_echoes: [{ ...cosa, ...lados, timestamp }] } }
    : { numero: cuenta, value: { contacts, messages: [{ ...cosa, ...lados, timestamp }] } }]);
}

/** Lo mismo sobre una base: recibir, contestar desde VICINO, borrar y mirar como quedo. */
export function conversacionesEn(db: Base, cofre: Cofre, secreto: string) {
  const pasos = pasosEn(db, cofre);
  const filas = async <T = Fila>(sql: string, valores: unknown[] = []) => (await db.query<T>(sql, valores)).rows;
  const deLaTienda = <T>({ tienda }: Pick<Suya, "tienda">, funcion: string, argumentos: Fila) =>
    llamar<T>(db, "authenticated", tienda, funcion, argumentos);

  const otraCuenta = (red: Red): Cuenta => (red === "whatsapp" ? telefono() : pagina());
  /** Conectada desde hace meses: lo que llegue con fecha de estos dias es suyo. */
  async function conCuenta(red: Red, datos: { tienda?: string; cuenta?: Cuenta } = {}): Promise<Suya> {
    const tienda = datos.tienda ?? await nuevaTienda(db);
    const cuenta = datos.cuenta ?? otraCuenta(red);
    const { canal, llave } = await pasos.conectar(tienda, red, cuenta);
    await filas(`update ${tabla(red, "canales")} set conectada_at = now() - interval '90 days' where id = $1`, [canal]);
    await filas("update redes_privadas.llaves set created_at = now() - interval '90 days' where id = $1", [llave.id]);
    return { red, tienda, cuenta, canal, llave: llave.id };
  }

  /** Una cuenta conectada por el equipo desde el panel: contesta con la llave de VICINO. */
  async function delEquipo(red: Red, tienda?: string): Promise<Suya> {
    const [negocio, cuenta] = [tienda ?? await nuevaTienda(db), otraCuenta(red)];
    const canal = await llamar<string>(db, "authenticated", ADMIN, red === "whatsapp" ? "conectar_canal_whatsapp" : "conectar_canal_meta", red === "whatsapp"
      ? { p_negocio_id: negocio, p_phone_number_id: cuenta.cuenta_id, p_waba_id: cuenta.waba_id, p_numero_mostrado: "+52 222 000 0000" }
      : { p_negocio_id: negocio, p_plataforma: red, p_cuenta_id: cuenta.cuenta_id, p_pagina_id: cuenta.pagina_id, p_nombre_mostrado: "Fonda Lupe" });
    return { red, tienda: negocio, cuenta, canal, llave: "" };
  }

  /** Lo recibe el webhook. Contesta en que lo conto, o nada si ya lo sabia. */
  async function recibir(red: Red, { firma, cuerpo }: { firma: string; cuerpo: string }): Promise<string> {
    const resumen = await llamar<Fila>(db, "anon", null, `ingerir_webhook_${deCual(red)}`, { p_firma: firma, p_cuerpo: cuerpo });
    return Object.entries(resumen).filter(([, cuantos]) => cuantos).map(([que]) => que).join();
  }
  const pasa = ({ red, cuenta }: Pick<Suya, "red" | "cuenta">, suceso: Suceso) => recibir(red, avisoDe(secreto, red, cuenta.cuenta_id, suceso));

  const conversaciones = ({ red, canal }: Pick<Suya, "red" | "canal">) =>
    filas(`select * from ${tabla(red, "conversaciones")} where canal_id = $1 order by created_at, id`, [canal]);
  async function laConversacion(suya: Suya): Promise<Fila & { id: string }> {
    const todas = await conversaciones(suya);
    assert.equal(todas.length, 1, "una sola conversacion");
    return todas[0] as Fila & { id: string };
  }
  const mensajes = ({ red, tienda }: Pick<Suya, "red" | "tienda">) =>
    filas<Fila & { id: string }>(`select m.* from ${tabla(red, "mensajes")} m join ${tabla(red, "conversaciones")} c on c.id = m.conversacion_id
      join ${tabla(red, "canales")} k on k.id = c.canal_id
      where k.negocio_id = $1 ${red === "whatsapp" ? "" : `and k.plataforma = '${red}'`} order by m.marca_tiempo, m.created_at, m.id`, [tienda]);

  /** Como la ve su tienda: cada conversacion en la lista, y sus mensajes sin decir cuales son. */
  const comoSeVe = async (suya: Suya) => ({
    lista: (await conversaciones(suya)).map(({ ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos }) =>
      ({ ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos })),
    hilo: (await mensajes(suya)).map(({ direccion, tipo, texto, eliminado_at = null }) => ({ direccion, tipo, texto, eliminado: eliminado_at !== null })),
  });

  /** En que tablas esta escrito algo, sea cual sea la columna. */
  async function dondeDice(algo: string): Promise<string[]> {
    const tablas = await filas<{ una: string }>("select format('%I.%I', schemaname, tablename) as una from pg_tables where schemaname in ('public', 'redes_privadas')");
    const buscadas = tablas.map(({ una }) => `select '${una}' as una where exists (select 1 from ${una} t where strpos(t::text, $1) > 0)`);
    return (await filas<{ una: string }>(`${buscadas.join(" union all ")} order by 1`, [algo])).map(({ una }) => una);
  }

  const soltar = ({ tienda, red, canal }: Suya) => pasos.desconectar(tienda, red, canal);
  const sueltaDesde = ({ red, canal }: Suya, dias: number) =>
    filas(`update ${tabla(red, "canales")} set conexion_at = now() - make_interval(days => $2) where id = $1`, [canal, dias]);

  return {
    pasos, filas, deLaTienda, otraCuenta, conCuenta, delEquipo, recibir, pasa, conversaciones, laConversacion, mensajes, comoSeVe, dondeDice, soltar, sueltaDesde,
    /** La tienda contesta desde VICINO: queda pendiente hasta que se cierra con lo que diga Meta. */
    preparar: async (suya: Suya, conversacion: string, texto: string) =>
      (await deLaTienda<{ mensaje_id: string }>(suya, `preparar_envio_${deCual(suya.red)}`, { p_conversacion_id: conversacion, p_texto: texto })).mensaje_id,
    cerrar: (suya: Suya, mensaje: string, id: string) =>
      deLaTienda<boolean>(suya, `cerrar_envio_${deCual(suya.red)}`, { p_mensaje_id: mensaje, [suya.red === "whatsapp" ? "p_wamid" : "p_mid"]: id }),
    borrarMensaje: (suya: Suya, mensaje: string) => deLaTienda<boolean>(suya, "borrar_mensaje_de_red", { p_red: suya.red, p_mensaje_id: mensaje }),
    /** `hasta`: la hora de lo ultimo que la tienda tenia a la vista. Sin ella, ve todo. */
    borrarConversacion: (suya: Suya, conversacion: string, hasta: unknown = "infinity") =>
      deLaTienda<boolean>(suya, "borrar_conversacion_de_red", { p_red: suya.red, p_conversacion_id: conversacion, p_hasta: hasta }),
    quitar: (suya: Suya) => deLaTienda<boolean>(suya, "quitar_mi_red", { p_red: suya.red, p_canal_id: suya.canal }),
    async soltarHace(suya: Suya, dias: number): Promise<void> {
      assert.equal(await soltar(suya), true);
      await sueltaDesde(suya, dias);
    },
    /** El equipo, desde su panel. De WhatsApp contesta si habia uno; de las otras dos, de que pagina era. */
    quitaElEquipo: ({ red, canal }: Suya) =>
      llamar<boolean | Fila | null>(db, "authenticated", ADMIN, `eliminar_canal_${deCual(red)}`, { p_canal_id: canal }),
    /** Una tanda de la tarea de la madrugada. */
    limpiar: (tope?: number) =>
      tope === undefined ? filas("select redes_privadas.limpiar_mis_redes()") : filas("select redes_privadas.limpiar_mis_redes($1)", [tope]),
    /** Quien dio el permiso de esa cuenta en Meta. */
    deQuien: (suya: Suya, persona: string) => pasos.servidor("anotar_usuario_de_llave", { p_llave_id: suya.llave, p_usuario_meta_id: persona }),
    /** Pide en Meta que se borre lo suyo. `cuando`: la hora en que Meta lo firmo. Llega ahora. */
    pideElBorrado: async (persona: string, cuando = Date.now()) =>
      (await pasos.servidor<{ codigo: string }>("pedir_borrado_de_meta", { p_usuario_meta_id: persona, p_firmada_at: new Date(cuando).toISOString() })).codigo,
    terminada: async (codigo: string) => (await pasos.servidor<{ terminada: boolean }>("ver_solicitud_de_borrado", { p_codigo: codigo })).terminada,
  };
}
