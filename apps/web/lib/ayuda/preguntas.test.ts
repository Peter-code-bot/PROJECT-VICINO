/** La ayuda nombra botones y pantallas: si la app cambia y la ayuda no, manda a la gente a un sitio que ya no existe. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COMMUNITY_POST_MAX, LIMITES_LEALTAD, TRUST_LEVELS } from "@vicino/shared";
import { MAX_IMAGENES_POR_PUBLICACION } from "../comunidades/media";
import { MAX_CUENTAS } from "../cuentas/boveda";
import { MAX_PRODUCT_MEDIA, VIDEO_MAX_SECONDS } from "../media/product-media-policy";
import { PANEL_DE_STRIPE } from "../pagos/acciones";
import { PERECEDEROS, PLAZOS_DE_PAGO as PLAZOS, TOPES_DE_PAGO as TOPES } from "../pagos/plazos";
import { CONSEJOS_DE_SEGURIDAD, TEMAS_DE_AYUDA, temasDeAyuda, type Pregunta, type TemaDeAyuda } from "./preguntas";

const WEB = path.resolve(__dirname, "..", "..");
/** Con el pago con tarjeta apagado, que es lo que se lee hoy, y encendido. */
const APAGADA = temasDeAyuda(false);
const ENCENDIDA = temasDeAyuda(true);
const preguntasDe = (temas: readonly TemaDeAyuda[]): readonly Pregunta[] => temas.flatMap((tema) => tema.preguntas);
const textoDe = (p: Pregunta): string => [p.pregunta, ...(p.pasos ?? []), p.texto ?? "", p.enlace?.texto ?? ""].join("\n");
const todoDe = (temas: readonly TemaDeAyuda[]): string => [...CONSEJOS_DE_SEGURIDAD, ...preguntasDe(temas).map(textoDe)].join("\n");
const TODO = [todoDe(APAGADA), todoDe(ENCENDIDA)].join("\n");
const buscar = (id: string, temas = APAGADA): Pregunta => {
  const pregunta = preguntasDe(temas).find((p) => p.id === id);
  assert.ok(pregunta, `falta la pregunta «${id}»`);
  return pregunta;
};
const respuesta = (id: string, temas = APAGADA): string => textoDe(buscar(id, temas));

function archivos(carpeta: string): string[] {
  return readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(carpeta, e.name);
    if (e.isDirectory()) return ["node_modules", "ayuda", "centro-de-ayuda", "pruebas"].includes(e.name) ? [] : archivos(ruta);
    return /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [ruta] : [];
  });
}

test("cada pregunta tiene su propio enlace, se lee como pregunta y trae respuesta", () => {
  for (const temas of [APAGADA, ENCENDIDA]) {
    const preguntas = preguntasDe(temas);
    const ids = [...temas.map((t) => t.id), ...preguntas.map((p) => p.id)];
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
    for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)*$/);
    for (const p of preguntas) {
      assert.match(p.pregunta, /^(¿|No ).+\?$/, p.id);
      assert.ok((p.pasos?.length ?? 0) > 1 || p.texto, `${p.id} no contesta nada`);
    }
    for (const tema of temas) assert.ok(tema.preguntas.length > 0, tema.id);
  }
});

test("los botones y las pantallas que nombra existen con ese nombre", () => {
  const codigo = [path.join(WEB, "app"), path.join(WEB, "components"), path.join(WEB, "lib"), path.resolve(WEB, "../../packages/shared/src")]
    .flatMap(archivos).map((ruta) => readFileSync(ruta, "utf8")).join("\n").replace(/\s+/g, " ");
  const nombrados = [...new Set([...TODO.matchAll(/«([^»]+)»/g)].map(([, nombre = ""]) => nombre.replace(/…$/, "")))];
  assert.ok(nombrados.length > 40, `solo encontró ${nombrados.length} nombres`);
  assert.deepEqual(nombrados.filter((nombre) => !codigo.includes(nombre)), []);
});

test("dice cómo quitar la ubicación guardada, no solo cómo ponerla", () => {
  assert.match(respuesta("elegir-mi-zona"), /Para quitar la que guardaste, toca «Quitar mi ubicación» ahí mismo\./);
});

test("cada enlace lleva a una pantalla que existe", () => {
  const paginas = new Set(archivos(path.join(WEB, "app")).filter((r) => r.endsWith(`${path.sep}page.tsx`)).map((ruta) => {
    const partes = path.relative(path.join(WEB, "app"), path.dirname(ruta)).split(path.sep).filter((p) => p && !p.startsWith("("));
    return `/${partes.join("/")}`;
  }));
  for (const temas of [APAGADA, ENCENDIDA]) {
    // A otra parte de la misma ayuda, y al panel donde quien vende ve sus depósitos.
    const tambien = [PANEL_DE_STRIPE, ...temas.map((t) => `#${t.id}`)];
    const rotos = preguntasDe(temas).flatMap((p) => (p.enlace ? [p.enlace.href] : [])).filter((href) => !tambien.includes(href) && !paginas.has(href.split(/[?#]/)[0]!));
    assert.deepEqual(rotos, []);
  }
});

test("los topes salen de donde la app los aplica", () => {
  assert.ok(respuesta("fotos-y-videos").includes(`hasta ${MAX_PRODUCT_MEDIA} archivos`));
  assert.ok(respuesta("fotos-y-videos").includes(`${VIDEO_MAX_SECONDS} segundos`));
  assert.ok(respuesta("tarjeta-de-lealtad").includes(`de ${LIMITES_LEALTAD.metaMin} a ${LIMITES_LEALTAD.metaMax} sellos`));
  assert.ok(respuesta("publicar-en-el-muro").includes(`hasta ${COMMUNITY_POST_MAX} letras y ${MAX_IMAGENES_POR_PUBLICACION} fotos`));
  assert.ok(respuesta("varias-cuentas").includes(`hasta ${MAX_CUENTAS}`));
  for (const { label, minPoints } of Object.values(TRUST_LEVELS)) {
    assert.ok(respuesta("niveles-de-confianza").includes(minPoints === 0 ? label : `${label} (${minPoints})`), label);
  }
});

test("de editar el perfil dice con qué botón se guarda cada cosa", () => {
  const texto = respuesta("editar-mi-perfil");
  assert.match(texto, /«Listo»/);
  assert.match(texto, /La foto[^.]*«Guardar cambios»/);
  assert.match(texto, /El correo de la cuenta no se puede cambiar\./);
});

test("con el pago con tarjeta apagado se lee lo de hoy: nadie manda a un botón que no sale", () => {
  assert.deepEqual(TEMAS_DE_AYUDA, APAGADA);
  assert.doesNotMatch(todoDe(APAGADA), /stripe|con tarjeta|tu banco|«(Pagar al recibir|Cancelar pago|Reportar un problema|Cobros con tarjeta)»/i);
  assert.equal(buscar("como-se-paga").texto, "Directo a la otra persona, como lo acuerden en el chat. VICINO no procesa pagos ni cobra comisión por las ventas. Las formas de pago que ves en un perfil son solo información.");
  assert.equal(buscar("como-comprar").pasos?.[2], "Revisa que todo esté bien y paga directo a la otra persona.");
  assert.match(respuesta("problema-con-una-compra"), /VICINO no participa en el pago ni garantiza la compra\./);
});

test("encendido, el pago con tarjeta tiene su tema y dice que solo lo aceptan algunos; lo demás no cambia", () => {
  assert.deepEqual(ENCENDIDA.map((t) => t.id), APAGADA.flatMap((t) => (t.id === "vender" ? [t.id, "pago-con-tarjeta"] : [t.id])));
  for (const id of ["como-comprar", "como-se-paga", "pagar-con-tarjeta"]) assert.match(respuesta(id, ENCENDIDA), /[Aa]lgunos vendedores/, id);
  assert.deepEqual(
    preguntasDe(APAGADA).filter((p) => respuesta(p.id, ENCENDIDA) !== textoDe(p)).map((p) => p.id),
    ["como-comprar", "como-se-paga", "cancelar-una-venta", "eliminar-mi-cuenta", "problema-con-una-compra"],
  );
  // Estas dos solo añaden algo al final: quien corrija la de hoy corrige también la otra.
  for (const id of ["cancelar-una-venta", "eliminar-mi-cuenta"]) assert.ok(buscar(id, ENCENDIDA).texto?.startsWith(buscar(id).texto ?? "?"), id);
  assert.deepEqual(buscar("como-comprar", ENCENDIDA).pasos?.slice(0, 2), buscar("como-comprar").pasos?.slice(0, 2));
});

test("del dinero dice lo que pasa: lo aparta el banco, se cobra con el código y VICINO no lo toca", () => {
  const texto = todoDe(ENCENDIDA);
  assert.doesNotMatch(texto, /VICINO (guarda|retiene|aparta|cobra|te devuelve|no procesa pagos)|garant[ií]a\b|escrow|gratis|pago protegido/i);
  assert.match(respuesta("que-es-el-apartado", ENCENDIDA), /Tu banco reserva .* todavía no se cobra\. Se cobra cuando das tu código\..*débito.*VICINO nunca recibe ni guarda tu dinero/);
  assert.match(respuesta("codigo-de-entrega", ENCENDIDA), /solo en persona, cuando ya revisaste el producto, y nunca por mensaje/);
  assert.match(respuesta("nombre-en-mi-estado-de-cuenta", ENCENDIDA), /El que registró quien te vendió, no VICINO\. Puede ser su nombre, el de su negocio o la dirección de su página web/);
  assert.match(respuesta("cuando-llega-mi-dinero", ENCENDIDA), /Stripe lo deposita .*Ese dinero nunca pasa por VICINO/);
  assert.match(respuesta("devolver-un-pago", ENCENDIDA), /sale de tu saldo de Stripe\. Stripe no regresa la tarifa que ya cobró\./);
});

test("quien activa sus cobros sabe qué tener a la mano, qué página poner y con qué nombre saldrá su cargo", () => {
  const cobrar = respuesta("cobrar-con-tarjeta", ENCENDIDA);
  for (const dato of [/tu RFC/, /tu CLABE/, /tu INE/, /un teléfono que puedan ver tus clientes/]) assert.match(cobrar, dato);
  const pagina = respuesta("pagina-web-para-stripe", ENCENDIDA);
  assert.match(pagina, /tu página pública de VICINO/);
  assert.match(pagina, /«Compartir perfil»/);
  assert.match(pagina, /al menos una publicación activa/);
  // El cargo es de su cuenta de Stripe: VICINO no le pone nombre, y sin uno Stripe toma la dirección de la página.
  const nombre = respuesta("nombre-que-ve-quien-me-compra", ENCENDIDA);
  assert.match(nombre, /El que tú registres en Stripe, no el de VICINO/);
  assert.match(nombre, /Si no pones ninguno, puede salir la dirección de la página web que diste/);
});

test("para pagar con tarjeta confirma primero quien vende: si lo hace quien compra, la venta se cierra sin ella", () => {
  assert.match(buscar("pagar-con-tarjeta", ENCENDIDA).pasos?.[0] ?? "", /deja que quien vende confirme primero la venta/);
  assert.match(buscar("como-comprar", ENCENDIDA).pasos?.[2] ?? "", /si confirman ellos primero la venta, te sale «Pagar al recibir»/);
  const cobrar = respuesta("cobrar-con-tarjeta", ENCENDIDA);
  assert.match(cobrar, /confirma tú primero la venta en el chat, antes de entregar/);
  assert.match(cobrar, /Si esa persona la confirmó antes que tú, ya no se puede pagar con tarjeta: al confirmarla tú, la venta queda completa\./);
  assert.match(cobrar, /Solo vale para productos que se entregan en persona, no para servicios, rentas ni inmuebles\./);
});

test("los plazos y los montos del pago con tarjeta son los que aplica la base", () => {
  for (const id of ["reclamar-un-pago", "problema-con-una-compra"]) {
    assert.ok(respuesta(id, ENCENDIDA).includes(`hasta ${PLAZOS.reclamar} después de que se cobra, o ${PLAZOS.reclamarPerecedero} si es ${PERECEDEROS}`), id);
  }
  assert.ok(respuesta("reclamar-un-pago", ENCENDIDA).includes(`hasta ${TOPES.fotosDelReclamo} fotos`));
  assert.ok(respuesta("pagar-con-tarjeta", ENCENDIDA).includes(`${PLAZOS.apartar} para apartar el pago, o ${PLAZOS.apartarPerecedero} si es ${PERECEDEROS}`));
  assert.ok(respuesta("codigo-de-entrega", ENCENDIDA).includes(`Son ${TOPES.digitosDelCodigo} números`));
  assert.ok(respuesta("codigo-de-entrega", ENCENDIDA).includes(`Duran ${PLAZOS.codigo}`));
  assert.ok(respuesta("pago-sin-entrega", ENCENDIDA).includes(`Si pasan ${PLAZOS.entrega} sin entrega`));
  assert.ok(respuesta("eliminar-mi-cuenta", ENCENDIDA).includes(`${PLAZOS.borrarMiCuenta} después del último pago`));
  for (const id of ["pagar-con-tarjeta", "cobrar-con-tarjeta"]) {
    assert.ok(respuesta(id, ENCENDIDA).includes(`de ${TOPES.minimo} a ${TOPES.maximo}`), id);
    assert.match(respuesta(id, ENCENDIDA), new RegExp(`primeras ${TOPES.primerasVentas} ventas con tarjeta.* hasta \\${TOPES.maximoPrimerasVentas}`), id);
  }
  assert.ok(respuesta("cobrar-con-tarjeta", ENCENDIDA).includes(`hasta ${TOPES.semanaDelVendedor} en 7 días`));
});

test("no promete lo que todavía no está abierto ni da por revisada a una persona por su nivel", () => {
  assert.doesNotMatch(TODO, /pag\w+ (dentro de|en) la app|pago protegido|conectar? (mis|tus) redes/i);
  assert.match(respuesta("niveles-de-confianza"), /Un nivel habla de actividad, no de identidad/);
  assert.match(respuesta("niveles-de-confianza"), /mostró su identificación y el equipo de VICINO la aprobó lleva .*«Verificado»/);
  assert.match(respuesta("verificar-mi-identidad"), /«Verificado»/);
});

test("los recordatorios de un evento también suenan, y se encienden en «Comunidades»", () => {
  assert.match(respuesta("ir-a-un-evento"), /«Asistiré».*un día antes y dos horas antes/);
  assert.match(respuesta("no-suenan-los-avisos"), /enciende .*«Comunidades»/);
  assert.match(respuesta("no-suenan-los-avisos"), /recordatorios de los eventos a los que vas/);
  assert.doesNotMatch(respuesta("no-suenan-los-avisos"), /todavía no suenan/);
});

test("de lo que se cancela o se vuelve a pedir dice lo que de verdad pasa", () => {
  // Con un bloqueo, o con la otra cuenta suspendida, la venta se cancela sin avisarle a nadie.
  assert.match(respuesta("cancelar-una-venta"), /Se le avisa a la otra persona, salvo que haya un bloqueo entre ustedes o su conversación ya no esté disponible\./);
  assert.match(respuesta("bloquear-y-desbloquear"), /una venta por confirmar, la puedes cancelar en el chat que tenían\./);
  // El botón ya viene en la lista: no hace falta abrirla, y así no se lee junto a «ya no se puede volver a abrir».
  assert.match(respuesta("cerrar-una-solicitud"), /toca «Volver a pedir» en «Mis solicitudes»\./);
});

test("los textos se leen también dentro de la app de iPhone: no nombran otra plataforma", () => {
  assert.doesNotMatch(TODO, /Android|Google Play|App Store/);
});

test("quien compra o vende lee cómo cuidarse", () => {
  const consejos = CONSEJOS_DE_SEGURIDAD.join("\n");
  for (const consejo of [/lugar público/, /[Rr]evisa .* antes de pagar/, /adelantado/, /código|contraseña/]) assert.match(consejos, consejo);
});
