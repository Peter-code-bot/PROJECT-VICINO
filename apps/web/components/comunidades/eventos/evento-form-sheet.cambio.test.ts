/**
 * Dos personas editan el mismo evento: a quien guarda despues se le dice, no se
 * guarda nada y elige entre ver los cambios o guardar lo suyo. Lo escrito y la
 * foto elegida no se pierden mientras no elija.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { EditarEventoInput } from "@vicino/shared";
import { abrir, EVENTO, type Evento, type Opciones } from "../../../lib/pruebas/hoja-de-evento";
import { COMUNIDAD, cortada, pestana } from "../../../lib/pruebas/pantalla-de-comunidad";

type Hoja = Awaited<ReturnType<typeof abrir>>;

const RECUPERADO = /Recuperamos lo que estabas escribiendo\./;
const FOTO_PERDIDA = /La foto no se recupera: elígela de nuevo\./;
const EVENTO_CAMBIO = /Este evento cambió después de que empezaste a editarlo\./;
const USAR = "Usar lo que yo escribí";
const ALGUIEN_MAS = "Alguien más cambió este evento mientras lo editabas.";
const VER = "Ver los cambios";
const LO_MIO = "Guardar lo mío de todos modos";
const FOTO_MIA = `${COMUNIDAD}/yo/antes.jpg`;
const FOTO_DE_OTRA = `${COMUNIDAD}/ella/suya.jpg`;

const DEL_FORMULARIO = [
  "titulo", "descripcion", "inicia_at", "termina_at", "lugar_nombre", "lugar_direccion", "lugar_lat", "lugar_lng",
  "foto_path", "cupo",
] as const;
/** El almacen de una pestaña que no deja leer ni escribir. */
const noDeja = () => {
  throw new Error("SecurityError");
};
const BLOQUEADO = { getItem: noDeja, setItem: noDeja, removeItem: noDeja };

const delFormulario = (fila: object) =>
  Object.fromEntries(DEL_FORMULARIO.map((campo) => [campo, (fila as Evento)[campo]]));
const huella = (fila: object) => JSON.stringify(delFormulario(fila));

/** La base, en lo que le toca al formulario: si el evento ya no esta como se abrio, no guarda y dice como quedo. */
function baseCon(inicial: Evento = EVENTO) {
  let actual = inicial;
  const enviados: EditarEventoInput[] = [];
  return {
    enviados,
    evento: () => actual,
    /** Lo que guarda alguien mas. */
    cambiar: (cambios: Partial<Evento>) => {
      actual = { ...actual, ...cambios };
    },
    guardar: async (datos: unknown) => {
      const d = datos as EditarEventoInput;
      enviados.push(d);
      const nuevo = {
        ...actual, titulo: d.titulo, descripcion: d.descripcion, inicia_at: d.inicio, termina_at: d.fin,
        lugar_nombre: d.lugarNombre, lugar_direccion: d.lugarDireccion, lugar_lat: d.lat, lugar_lng: d.lng,
        foto_path: d.fotoPath, cupo: d.cupo,
      } as Evento;
      if (d.abierto && ![huella(d.abierto), huella(nuevo)].includes(huella(actual))) {
        return { error: ALGUIEN_MAS, comoQuedo: actual };
      }
      actual = nuevo;
      return { data: { avisoCambio: false } };
    },
  };
}

/** Se cambio el titulo, alguien mas cambio el lugar, y se intento guardar. */
async function conCambioAjeno(opciones: Opciones = {}, base = baseCon(opciones.evento ?? EVENTO)) {
  const hoja = await abrir({ evento: base.evento(), guardar: base.guardar, ...opciones });
  hoja.escribir("Título", "Bazar de enero");
  base.cambiar({ lugar_nombre: "Mercado", lugar_lat: 19.06, lugar_lng: -98.22 });
  await hoja.tocar("Guardar cambios");
  return { hoja, base };
}

test("evento: al guardar dice como estaba al abrirlo; al crear no hay con que comparar", async () => {
  const base = baseCon({ ...EVENTO, foto_url: null });
  const hoja = await abrir({ evento: base.evento(), guardar: base.guardar });
  hoja.escribir("Título", "Bazar de enero");
  await hoja.tocar("Guardar cambios");
  assert.deepEqual(base.enviados.map((d) => d.abierto), [delFormulario(EVENTO)]);

  const creados: object[] = [];
  const nuevo = await abrir({ guardar: async (datos) => (creados.push(datos as object), { data: {} }) });
  nuevo.llenar();
  await nuevo.tocar("Crear evento");
  assert.deepEqual(creados.map((d) => "abierto" in d), [false]);
});

test("evento: si alguien mas lo cambio no se guarda nada: se dice, y lo escrito sigue ahi con dos salidas", async () => {
  const sessionStorage = pestana();
  const { hoja, base } = await conCambioAjeno({ sessionStorage });
  assert.equal(base.evento().titulo, EVENTO.titulo);
  assert.equal(hoja.abierta(), true);
  assert.ok(hoja.texto().includes(ALGUIEN_MAS));
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");
  assert.deepEqual(hoja.botones().slice(-2), [VER, LO_MIO]);
  assert.equal(hoja.boton(VER).autoFocus, true, "el foco va a la que no quita nada");
  assert.ok(!hoja.botones().includes("Guardar cambios"));
  assert.equal(hoja.listasPedidas(), 1, "la lista de abajo tambien se pone al dia");
  assert.equal(sessionStorage.guardado.size, 1);
});

test("evento: los botones de abajo miden 44 px, uno solo o los dos", async () => {
  const { hoja } = await conCambioAjeno();
  const botones = [
    (await abrir()).boton("Crear evento"),
    (await abrir({ evento: EVENTO })).boton("Guardar cambios"),
    hoja.boton(VER),
    hoja.boton(LO_MIO),
  ];
  for (const { className, children } of botones) {
    const alto = String(className).split(" ").filter((clase) => /^(min-)?h-/.test(clase));
    assert.deepEqual(alto, ["min-h-11"], String(children));
  }
});

for (const [caso, sessionStorage] of [
  ["", undefined],
  [", tambien sin almacenamiento", BLOQUEADO],
] as const) {
  test(`evento: «${VER}» carga lo nuevo y aparta lo escrito, que vuelve si se pide${caso}`, async () => {
    const { hoja, base } = await conCambioAjeno({ sessionStorage });
    await hoja.tocar(VER);
    assert.equal(hoja.campo("Título").valor, EVENTO.titulo);
    assert.equal(hoja.campo("Nombre del lugar").valor, "Mercado");
    assert.deepEqual([hoja.mapa().initialLat, hoja.mapa().initialLng], [19.06, -98.22]);
    assert.match(hoja.texto(), EVENTO_CAMBIO);
    assert.ok(!hoja.texto().includes(ALGUIEN_MAS));
    assert.equal(hoja.botones().at(-1), "Guardar cambios");
    assert.ok(!hoja.botones().includes(VER));

    await hoja.tocar(USAR);
    assert.equal(hoja.campo("Título").valor, "Bazar de enero");
    assert.equal(hoja.campo("Nombre del lugar").valor, "Parque Juárez");
    // Ya se vio lo nuevo: ahora si se guarda encima.
    await hoja.tocar("Guardar cambios");
    assert.equal(hoja.abierta(), false);
    assert.deepEqual([base.evento().titulo, base.evento().lugar_nombre], ["Bazar de enero", "Parque Juárez"]);
  });
}

test("evento: al ver los cambios se puede seguir desde ahi, sin lo que se habia escrito", async () => {
  const { hoja, base } = await conCambioAjeno();
  await hoja.tocar(VER);
  hoja.escribir("Cupo (opcional)", "40");
  await hoja.tocar("Guardar cambios");
  assert.equal(hoja.abierta(), false);
  assert.deepEqual([base.evento().titulo, base.evento().lugar_nombre, base.evento().cupo], [EVENTO.titulo, "Mercado", 40]);
});

test(`evento: «${LO_MIO}» guarda lo que esta en la pantalla y no deja borrador`, async () => {
  const sessionStorage = pestana();
  const { hoja, base } = await conCambioAjeno({ sessionStorage });
  hoja.escribir("Título", "Bazar de febrero");
  await hoja.tocar(LO_MIO);
  assert.equal(hoja.abierta(), false);
  assert.deepEqual([base.evento().titulo, base.evento().lugar_nombre], ["Bazar de febrero", "Parque Juárez"]);
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: si vuelve a cambiar antes de guardar lo mio, se vuelve a decir y se ve lo ultimo", async () => {
  const { hoja, base } = await conCambioAjeno();
  base.cambiar({ descripcion: "Trae tu mesa." });
  await hoja.tocar(LO_MIO);
  assert.equal(hoja.abierta(), true);
  assert.equal(base.evento().titulo, EVENTO.titulo);
  assert.ok(hoja.texto().includes(ALGUIEN_MAS));
  await hoja.tocar(VER);
  assert.equal(hoja.descripcion(), "Trae tu mesa.");
  await hoja.tocar(USAR);
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");
});

test("evento: si «Guardar lo mio» falla por otra cosa, el motivo se suma y las dos salidas siguen", async () => {
  const base = baseCon();
  const respuestas = [base.guardar, async () => ({ error: "Vas muy rápido." }), cortada];
  const { hoja } = await conCambioAjeno({ guardar: (datos) => respuestas.shift()!(datos) }, base);
  const siguen = (motivo: RegExp) => {
    assert.match(hoja.texto(), motivo);
    assert.ok(hoja.texto().includes(ALGUIEN_MAS));
    assert.deepEqual(hoja.botones().slice(-2), [VER, LO_MIO]);
  };
  hoja.escribir("Título", "B");
  await hoja.tocar(LO_MIO);
  siguen(/El título debe tener entre/);
  hoja.escribir("Título", "Bazar de enero");
  await hoja.tocar(LO_MIO);
  siguen(/Vas muy rápido\./);
  await hoja.tocar(LO_MIO);
  siguen(/No se pudo confirmar si se guardó\./);
});

test("evento: si no se habia escrito nada, ver los cambios solo carga lo nuevo", async () => {
  const sessionStorage = pestana();
  const base = baseCon();
  const hoja = await abrir({ sessionStorage, evento: EVENTO, guardar: base.guardar });
  base.cambiar({ lugar_nombre: "Mercado" });
  await hoja.tocar("Guardar cambios");
  await hoja.tocar(VER);
  assert.equal(hoja.campo("Nombre del lugar").valor, "Mercado");
  assert.ok(!hoja.botones().includes(USAR));
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: si la pagina se recarga antes de guardar, lo escrito se vuelve a ofrecer en cada paso", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
  const { hoja, base } = await conCambioAjeno({ sessionStorage });
  const seOfrece = async () => {
    const otra = await abrir({ sessionStorage, evento: base.evento() });
    assert.match(otra.texto(), EVENTO_CAMBIO);
    await otra.tocar(USAR);
    assert.equal(otra.campo("Título").valor, "Bazar de enero");
  };
  assert.match(hoja.texto(), RECUPERADO);
  await seOfrece();
  await hoja.tocar(VER);
  assert.doesNotMatch(hoja.texto(), RECUPERADO);
  await seOfrece();
  // Haberlo puesto encima no lo pone al dia.
  await hoja.tocar(USAR);
  await seOfrece();
});

test("evento: ver los cambios enseña el evento tambien si volvio a quedar como al empezar a escribir", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
  const base = baseCon({ ...EVENTO, lugar_nombre: "Mercado" });
  const hoja = await abrir({ sessionStorage, evento: base.evento(), guardar: base.guardar });
  await hoja.tocar(USAR);
  base.cambiar({ lugar_nombre: EVENTO.lugar_nombre });
  await hoja.tocar("Guardar cambios");
  await hoja.tocar(VER);
  assert.equal(hoja.campo("Título").valor, EVENTO.titulo);
  await hoja.tocar(USAR);
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");
});

test("evento: al cerrar la hoja se empieza de cero, tambien despues de ver los cambios", async () => {
  const sessionStorage = pestana();
  const { hoja } = await conCambioAjeno({ sessionStorage });
  await hoja.tocar(VER);
  hoja.cerrar();
  assert.equal(sessionStorage.guardado.size, 0);
  hoja.reabrir();
  // El que da la lista, no el que se cargo la vez pasada.
  assert.equal(hoja.campo("Nombre del lugar").valor, EVENTO.lugar_nombre);
  assert.doesNotMatch(hoja.texto(), EVENTO_CAMBIO);
});

for (const [caso, error] of [
  ["lo cambiaron y no se pudo leer como quedo", ALGUIEN_MAS],
  ["lo cancelaron", "Ese evento está cancelado."],
]) {
  test(`evento: si ${caso}, se dice y se puede volver a intentar`, async () => {
    const hoja = await abrir({ evento: EVENTO, guardar: async () => ({ error }) });
    hoja.escribir("Título", "Bazar de enero");
    await hoja.tocar("Guardar cambios");
    assert.ok(hoja.texto().includes(error!));
    assert.equal(hoja.campo("Título").valor, "Bazar de enero");
    assert.equal(hoja.botones().at(-1), "Guardar cambios");
    assert.ok(!hoja.botones().includes(VER));
  });
}

test("evento: la foto elegida tambien vuelve con lo escrito, sin elegirla otra vez", async () => {
  const base = baseCon();
  const hoja = await abrir({ evento: EVENTO, guardar: base.guardar });
  hoja.elegirFoto();
  base.cambiar({ foto_path: FOTO_DE_OTRA, foto_url: "blob:suya" });
  await hoja.tocar("Guardar cambios");
  assert.deepEqual(hoja.fotos, [`sube ${COMUNIDAD}/yo/1.webp`, `borra ${COMUNIDAD}/yo/1.webp`], "no la usa nadie");

  await hoja.tocar(VER);
  assert.deepEqual(hoja.foto(), { tipo: "actual", url: "blob:suya" });
  await hoja.tocar(USAR);
  assert.deepEqual(hoja.foto(), { tipo: "nueva", url: "blob:foto" });
  assert.doesNotMatch(hoja.texto(), FOTO_PERDIDA);
  await hoja.tocar("Guardar cambios");
  assert.equal(base.evento().foto_path, `${COMUNIDAD}/yo/2.webp`);
});

for (const [caso, antes, tocarla, queda] of [
  ["no se toco, se queda la que el evento tiene ahora", FOTO_MIA, () => {}, FOTO_DE_OTRA],
  ["se quito, el evento se queda sin foto", FOTO_MIA, (h: Hoja) => h.quitarFoto(), null],
  ["solo se eligio y se quito una nueva, no se quita la que puso alguien mas", null, (h: Hoja) => (h.elegirFoto(), h.quitarFoto()), FOTO_DE_OTRA],
] as const) {
  test(`evento: al guardar lo mio, si la foto ${caso}`, async () => {
    const base = baseCon({ ...EVENTO, foto_path: antes });
    const hoja = await abrir({ evento: base.evento(), guardar: base.guardar });
    hoja.escribir("Título", "Bazar de enero");
    tocarla(hoja);
    base.cambiar({ foto_path: FOTO_DE_OTRA, foto_url: "blob:suya" });
    await hoja.tocar("Guardar cambios");
    assert.deepEqual(hoja.foto(), queda ? { tipo: "actual", url: "blob:suya" } : { tipo: "ninguna" }, "se ve la que quedara");
    await hoja.tocar(LO_MIO);
    assert.deepEqual([base.evento().titulo, base.evento().foto_path], ["Bazar de enero", queda]);
  });
}

test("evento: si se corta al cambiar la foto pero si se guardo, volver a intentarlo no choca consigo mismo", async () => {
  const base = baseCon({ ...EVENTO, foto_path: FOTO_MIA });
  const guardaYSeCorta = async (datos: unknown) => (await base.guardar(datos), cortada());
  const respuestas = [guardaYSeCorta, async () => ({ error: "Vas muy rápido." }), base.guardar];
  const hoja = await abrir({ evento: base.evento(), guardar: (datos) => respuestas.shift()!(datos) });
  hoja.elegirFoto();
  await hoja.tocar("Guardar cambios");
  await hoja.tocar("Guardar cambios");
  await hoja.tocar("Guardar cambios");
  assert.equal(hoja.abierta(), false);
  // Se sube una vez y no se borra: el evento ya la tenia. La que se va es la de antes.
  assert.deepEqual(hoja.fotos, [`sube ${COMUNIDAD}/yo/1.webp`, `borra ${FOTO_MIA}`]);
  assert.equal(base.evento().foto_path, `${COMUNIDAD}/yo/1.webp`);
});

test("evento: si se corta al crear uno con foto, el segundo intento lleva otro archivo: podrian ser dos eventos", async () => {
  const rutas: unknown[] = [];
  const respuestas = [cortada, async () => ({ data: {} })];
  const guardar = (datos: unknown) => (rutas.push((datos as EditarEventoInput).fotoPath), respuestas.shift()!());
  const hoja = await abrir({ guardar });
  hoja.llenar();
  hoja.elegirFoto();
  await hoja.tocar("Crear evento");
  await hoja.tocar("Crear evento");
  assert.deepEqual(rutas, [`${COMUNIDAD}/yo/1.webp`, `${COMUNIDAD}/yo/2.webp`]);
});
