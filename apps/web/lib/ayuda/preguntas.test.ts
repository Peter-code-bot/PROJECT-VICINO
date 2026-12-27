/** La ayuda nombra botones y pantallas: si la app cambia y la ayuda no, manda a la gente a un sitio que ya no existe. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COMMUNITY_POST_MAX, LIMITES_LEALTAD, TRUST_LEVELS } from "@vicino/shared";
import { MAX_IMAGENES_POR_PUBLICACION } from "../comunidades/media";
import { MAX_CUENTAS } from "../cuentas/boveda";
import { MAX_PRODUCT_MEDIA, VIDEO_MAX_SECONDS } from "../media/product-media-policy";
import { CONSEJOS_DE_SEGURIDAD, TEMAS_DE_AYUDA, type Pregunta } from "./preguntas";

const WEB = path.resolve(__dirname, "..", "..");
const PREGUNTAS: readonly Pregunta[] = TEMAS_DE_AYUDA.flatMap((tema) => tema.preguntas);
const textoDe = (p: Pregunta): string => [p.pregunta, ...(p.pasos ?? []), p.texto ?? "", p.enlace?.texto ?? ""].join("\n");
const TODO = [...CONSEJOS_DE_SEGURIDAD, ...PREGUNTAS.map(textoDe)].join("\n");
const respuesta = (id: string): string => {
  const pregunta = PREGUNTAS.find((p) => p.id === id);
  assert.ok(pregunta, `falta la pregunta «${id}»`);
  return textoDe(pregunta);
};

function archivos(carpeta: string): string[] {
  return readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(carpeta, e.name);
    if (e.isDirectory()) return ["node_modules", "ayuda", "centro-de-ayuda", "pruebas"].includes(e.name) ? [] : archivos(ruta);
    return /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [ruta] : [];
  });
}

test("cada pregunta tiene su propio enlace, se lee como pregunta y trae respuesta", () => {
  const ids = [...TEMAS_DE_AYUDA.map((t) => t.id), ...PREGUNTAS.map((p) => p.id)];
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)*$/);
  for (const p of PREGUNTAS) {
    assert.match(p.pregunta, /^(¿|No ).+\?$/, p.id);
    assert.ok((p.pasos?.length ?? 0) > 1 || p.texto, `${p.id} no contesta nada`);
  }
  for (const tema of TEMAS_DE_AYUDA) assert.ok(tema.preguntas.length > 0, tema.id);
});

test("los botones y las pantallas que nombra existen con ese nombre", () => {
  const codigo = [path.join(WEB, "app"), path.join(WEB, "components"), path.join(WEB, "lib"), path.resolve(WEB, "../../packages/shared/src")]
    .flatMap(archivos).map((ruta) => readFileSync(ruta, "utf8")).join("\n").replace(/\s+/g, " ");
  const nombrados = [...new Set([...TODO.matchAll(/«([^»]+)»/g)].map(([, nombre = ""]) => nombre.replace(/…$/, "")))];
  assert.ok(nombrados.length > 40, `solo encontró ${nombrados.length} nombres`);
  assert.deepEqual(nombrados.filter((nombre) => !codigo.includes(nombre)), []);
});

test("cada enlace lleva a una pantalla que existe", () => {
  const paginas = new Set(archivos(path.join(WEB, "app")).filter((r) => r.endsWith(`${path.sep}page.tsx`)).map((ruta) => {
    const partes = path.relative(path.join(WEB, "app"), path.dirname(ruta)).split(path.sep).filter((p) => p && !p.startsWith("("));
    return `/${partes.join("/")}`;
  }));
  const rotos = PREGUNTAS.flatMap((p) => (p.enlace ? [p.enlace.href] : [])).filter((href) => !paginas.has(href.split(/[?#]/)[0]!));
  assert.deepEqual(rotos, []);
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

test("no promete lo que todavía no está abierto ni da por revisada a una persona por su nivel", () => {
  assert.doesNotMatch(TODO, /stripe|pag\w+ (dentro de|en) la app|pago protegido|conectar? (mis|tus) redes/i);
  assert.match(respuesta("niveles-de-confianza"), /Un nivel habla de actividad, no de identidad/);
  assert.match(respuesta("niveles-de-confianza"), /mostró su identificación y el equipo de VICINO la aprobó lleva .*«Verificado»/);
  assert.match(respuesta("verificar-mi-identidad"), /«Verificado»/);
  assert.match(respuesta("como-se-paga"), /VICINO no procesa pagos ni cobra comisión/);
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
