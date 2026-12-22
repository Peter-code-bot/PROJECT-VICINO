import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { quitarEtiquetasHtml } from "./quitar-etiquetas";

// La misma regla escrita como regex. Sirve de referencia: el resultado tiene que
// ser el mismo. Solo se usa con textos cortos.
const conRegex = (texto: string): string => texto.replace(/<+[a-z/!][^>]*>/gi, "");

const casos: Array<[string, string, string]> = [
  ["texto normal", "Hola, ¿sigue disponible?", "Hola, ¿sigue disponible?"],
  ["vacio", "", ""],
  ["una etiqueta", "<b>hola</b>", "hola"],
  ["etiqueta con atributos", '<a href="https://x.example">ver</a> aqui', "ver aqui"],
  ["script", "<script>alert(1)</script>ok", "alert(1)ok"],
  ["menor que suelto", "lo dejo en < 500", "lo dejo en < 500"],
  ["mayor que suelto", "pago > 500", "pago > 500"],
  ["menor y mayor en la misma frase", "3 < 5 y 7 > 2", "3 < 5 y 7 > 2"],
  ["menor y mayor pegados a un numero", "cuesta <500 pero >200", "cuesta <500 pero >200"],
  ["corazon y despues un mayor", "te quiero <3 y >>", "te quiero <3 y >>"],
  ["menor que y despues una etiqueta", "a <5 <b>ya</b>", "a <5 ya"],
  ["comentario", "hola<!-- nota --> ok", "hola ok"],
  ["en mayusculas", "<B>hola</B>", "hola"],
  ["abre sin cerrar al final", "hola <b", "hola <b"],
  ["varias aperturas antes del cierre", "a<<b>c", "ac"],
  ["quitar una etiqueta no deja armada otra", "<<b>script>alert(1)</script>", "script>alert(1)"],
  ["cierre antes de la apertura", "a>b<c>d", "a>bd"],
  ["menor y mayor sin nada en medio", "<>", "<>"],
  ["acentos y emoji", "¡Qué <i>bien</i>! 👍", "¡Qué bien! 👍"],
  ["salto de linea dentro", "a<b\nc>d", "ad"],
  ["solo cierres", ">>>", ">>>"],
];

for (const [nombre, entrada, esperado] of casos) {
  test(`mismo resultado que la regex: ${nombre}`, () => {
    assert.equal(conRegex(entrada), esperado, "el caso esta mal escrito");
    assert.equal(quitarEtiquetasHtml(entrada), esperado);
  });
}

test("mismo resultado que la regex en 5000 textos al azar", () => {
  // Generador con semilla fija: si falla, el mismo texto vuelve a salir.
  let semilla = 20261206;
  const azar = (): number => {
    semilla = (semilla + 0x6d2b79f5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const letras = ["<", ">", "<", ">", "a", "b", " ", "/", "!", "5", "\n", "é", "👍"];
  for (let i = 0; i < 5000; i += 1) {
    const largo = Math.floor(azar() * 60);
    let texto = "";
    for (let j = 0; j < largo; j += 1) texto += letras[Math.floor(azar() * letras.length)];
    assert.equal(quitarEtiquetasHtml(texto), conRegex(texto), `texto ${JSON.stringify(texto)}`);
  }
});

// Textos de hasta 1 MiB, de varias formas. Primero van los de 64 KiB: si alguno
// pasa de su tope, los de 1 MiB se saltan para que la prueba termine pronto.
// Los topes dejan mucho margen para una maquina de CI lenta: aqui tardan pocos
// milisegundos.
let lento = false;
const formas: Array<[string, (n: number) => string, (n: number) => string]> = [
  ["solo aperturas", (n) => "<".repeat(n), (n) => "<".repeat(n)],
  ["una apertura y texto", (n) => "<" + "a".repeat(n - 1), (n) => "<" + "a".repeat(n - 1)],
  ["aperturas y letras alternadas", (n) => "<a".repeat(n / 2), (n) => "<a".repeat(n / 2)],
  ["muchas aperturas y un cierre al final", (n) => "<".repeat(n - 1) + ">", (n) => "<".repeat(n - 1) + ">"],
  ["menores y mayores seguidos", (n) => "<>".repeat(n / 2), (n) => "<>".repeat(n / 2)],
  ["etiquetas abiertas una dentro de otra", (n) => "<a".repeat(n / 2 - 1) + "a>", () => ""],
  ["menores que no abren etiqueta", (n) => "<5".repeat(n / 2), (n) => "<5".repeat(n / 2)],
  ["texto y etiquetas cortas", (n) => "x<y>".repeat(n / 4), (n) => "x".repeat(n / 4)],
  ["solo cierres", (n) => ">".repeat(n), (n) => ">".repeat(n)],
];

for (const [tamano, topeMs] of [
  [64 * 1024, 250],
  [1024 * 1024, 1000],
] as const) {
  for (const [nombre, crear, esperado] of formas) {
    test(`${tamano / 1024} KiB en menos de ${topeMs} ms: ${nombre}`, (t) => {
      if (lento) {
        t.skip("ya fue lento con 64 KiB");
        return;
      }
      const texto = crear(tamano);
      const inicio = performance.now();
      const limpio = quitarEtiquetasHtml(texto);
      const ms = performance.now() - inicio;
      if (ms >= topeMs) lento = true;
      assert.equal(limpio, esperado(tamano));
      assert.ok(ms < topeMs, `tardo ${ms.toFixed(1)} ms`);
    });
  }
}

test("el codigo del servidor no vuelve a limpiar etiquetas con regex", () => {
  // Rutas desde apps/web. Las pruebas quedan fuera: comparan con la regex.
  const web = fileURLToPath(new URL("../..", import.meta.url));
  const carpetas = [join(web, "app"), join(web, "lib"), join(web, "../../packages/shared/src")];
  const regexes = ["<[^>]*>", "<[^>]+>"];
  const hallazgos: string[] = [];
  const recorrer = (carpeta: string): void => {
    for (const nombre of readdirSync(carpeta)) {
      if (nombre === "node_modules" || nombre.startsWith(".")) continue;
      const ruta = join(carpeta, nombre);
      if (statSync(ruta).isDirectory()) {
        recorrer(ruta);
      } else if (/\.(ts|tsx)$/.test(nombre) && !/\.test\.tsx?$/.test(nombre)) {
        const fuente = readFileSync(ruta, "utf8");
        if (regexes.some((r) => fuente.includes(r))) hallazgos.push(relative(web, ruta));
      }
    }
  };
  for (const carpeta of carpetas) {
    assert.ok(existsSync(carpeta), `no existe ${carpeta}`);
    recorrer(carpeta);
  }
  assert.deepEqual(hallazgos, [], "usar quitarEtiquetasHtml de lib/chat/quitar-etiquetas");
});
