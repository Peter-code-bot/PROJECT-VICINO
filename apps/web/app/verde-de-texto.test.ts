/**
 * El verde de la marca, el gris, el rojo y el ámbar, cuando son texto, se leen en los dos temas.
 *
 * --brand y --brand-hi son para rellenos, bordes y anillos: como texto no llegan a 4.5 de contraste
 * (WCAG 1.4.3) en alguno de los dos temas. Para texto está --brand-texto.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { color, conTinte, contraste } from "@/lib/pruebas/contraste";

const FONDOS = ["bg", "card", "card-2", "sidebar-bg", "bg-elev-1", "bg-elev-2"];
const TINTES = ["", "brand-tint", "brand-tint-strong"];

for (const oscuro of [false, true]) {
  for (const fondo of FONDOS) {
    test(`--brand-texto se lee sobre --${fondo} (${oscuro ? "oscuro" : "claro"})`, () => {
      for (const tinte of TINTES) {
        const debajo = color(fondo, oscuro);
        const medida = contraste(color("brand-texto", oscuro), tinte ? conTinte(tinte, debajo, oscuro) : debajo);
        assert.ok(medida >= 4.5, `${tinte ? `con --${tinte} encima` : "sin tinte"}: ${medida.toFixed(2)}`);
      }
    });
  }
}

// El gris de «Publicado», «Entrega», las fechas y los contadores: dice cosas, así que se tiene que leer.
for (const oscuro of [false, true]) {
  test(`--fg-dim se lee sobre los fondos de la app y sigue más apagado que --fg-muted (${oscuro ? "oscuro" : "claro"})`, () => {
    for (const fondo of FONDOS.filter((uno) => uno !== "sidebar-bg" || oscuro)) {
      const debajo = color(fondo, oscuro);
      const medida = contraste(color("fg-dim", oscuro), debajo);
      assert.ok(medida >= 4.5, `sobre --${fondo}: ${medida.toFixed(2)}`);
      assert.ok(medida < contraste(color("fg-muted", oscuro), debajo), `sobre --${fondo} ya no se distingue de --fg-muted`);
    }
  });
}

for (const oscuro of [false, true]) {
  test(`--fg-muted se lee sobre todos los fondos de la app (${oscuro ? "oscuro" : "claro"})`, () => {
    for (const fondo of FONDOS) {
      const medida = contraste(color("fg-muted", oscuro), color(fondo, oscuro));
      assert.ok(medida >= 4.5, `sobre --${fondo}: ${medida.toFixed(2)}`);
    }
  });
}

test("en claro, dentro de una tarjeta gris --fg-dim vale lo que --fg-muted: ahí no se leía", () => {
  // La clase, tal como la escribe Tailwind. Si las tarjetas cambian de clase, la regla deja de alcanzarlas.
  const clase = "bg-[color:var(--sidebar-bg)]";
  const regla = `:root:not(.dark) .${clase.replace(/[[\]:()]/g, "\\$&")} { --fg-dim: var(--fg-muted); }`;
  assert.ok(readFileSync("app/globals.css", "utf8").includes(regla), `falta: ${regla}`);
  for (const ruta of ["components/comunidades/hilo-publicacion.tsx", "app/(marketplace)/chat/chat-item-card.tsx"]) {
    const codigo = readFileSync(ruta, "utf8");
    assert.ok(codigo.includes(clase) && codigo.includes("text-[color:var(--fg-dim)]"), ruta);
  }
});

// El rojo dice lo que falló y lo que se va a borrar. También es el fondo de los botones con letra blanca.
for (const oscuro of [false, true]) {
  test(`--danger se lee sobre los fondos de la app (${oscuro ? "oscuro" : "claro"})`, () => {
    for (const fondo of FONDOS) {
      const medida = contraste(color("danger", oscuro), color(fondo, oscuro));
      assert.ok(medida >= 4.4, `sobre --${fondo}: ${medida.toFixed(2)}`);
    }
  });
}

/** Clases que sí llevan el verde de siempre. Cada una dice por qué; si ya no está en su archivo, se quita de aquí. */
const EXCEPCIONES: Record<string, string[]> = {
  // Las pestañas sin abrir van apagadas a propósito y son texto grande (pide 3): las mide home-tabs.contraste.test.ts.
  "components/home/home-tabs.tsx": [
    "text-[color:var(--brand)]/70", "hover:text-[color:var(--brand)]/90", "dark:text-brand-hi/80", "dark:hover:text-brand-hi",
  ],
  // La palomita del nivel «Confiable» lleva el color de su insignia; es un icono (pide 3).
  "components/profile/trust-levels-modal.tsx": ["text-[#2E8773]"],
  "components/profile/trust-progress-badge.tsx": ["text-[#2E8773]"],
  // El pin va relleno sobre la imagen del mapa, no sobre un fondo de la app.
  "components/product/location-banner.tsx": ["fill-[var(--brand-hi)]"],
  "components/comunidades/eventos/evento-mapa.tsx": ["fill-brand"],
};

const VERDE = "(?:color-)?(?:brand|brand-hi|brand-base|brand-light|primary|accent)";
const CLASE = new RegExp(`[^\\s"'\`]*(?<![\\w-])(?:text|fill)-(?:\\[(?:color:)?var\\(--${VERDE}\\)\\]|\\[#(?:1F5A4E|2E8773)\\]|\\((?:color:)?--${VERDE}\\)|(?:brand|brand-hi|primary|accent)(?![\\w-]))[^\\s"'\`]*`, "gi");
const PROPIEDAD = new RegExp(`(?<![\\w[-])color["']?:\\s*["'\`]?var\\(--${VERDE}\\)`, "g");

/** Una variable propia que trae ese verde y se usa de color: `--acento: var(--brand)` y después `color: var(--acento)`. */
const porVariable = (codigo: string) => [...codigo.matchAll(new RegExp(`(--[\\w-]+):\\s*var\\(--${VERDE}\\)`, "g"))]
  .filter(([, nombre]) => new RegExp(`(?<![\\w-])color:\\s*var\\(${nombre}\\)`).test(codigo));

const archivos = ["app", "components"].flatMap((carpeta) => readdirSync(carpeta, { recursive: true, encoding: "utf8" })
  .filter((ruta) => /\.(tsx?|css)$/.test(ruta) && !/\.test\.tsx?$/.test(ruta))
  .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`));

test("ningún texto vuelve a llevar el verde de los rellenos", () => {
  assert.ok(archivos.length > 300, `solo se recorrieron ${archivos.length} archivos`);
  const sueltos = archivos.flatMap((ruta) => {
    const codigo = readFileSync(ruta, "utf8");
    return [...codigo.matchAll(CLASE), ...codigo.matchAll(PROPIEDAD), ...porVariable(codigo)].map(([hallado]) => hallado)
      .filter((hallado) => !EXCEPCIONES[ruta]?.includes(hallado)).map((hallado) => `${ruta}: ${hallado}`);
  });
  assert.deepEqual(sueltos, [], "Para texto e iconos se usa text-brand-texto");
});

/** Lo que no se lee, y por eso puede ir más claro: iconos, estrellas, separadores y los días que no se ofrecen. */
const NO_SON_TEXTO: Record<string, string[]> = {
  "components/shared/aviso-en-revision.tsx": ["text-[color:var(--warning)]"],
  "components/comunidades/eventos/evento-form-sheet.tsx": ["text-[color:var(--warning)]"],
  "components/solicitudes/offers-list.tsx": ["text-amber-400"],
  "app/(account)/historial/review/review-form.tsx": ["text-amber-400"],
  "app/(auth)/register/verificar-codigo.tsx": ["text-muted-foreground/40"],
  "app/(marketplace)/notificaciones/notification-list.tsx": ["text-muted-foreground/40"],
  "app/seller/layout.tsx": ["text-muted-foreground/40"],
  "components/product/appointment-scheduler.tsx": ["text-muted-foreground/30"],
};
const AMBAR = "warning|\\[color:var\\(--warning\\)\\]|amber-[1-6]00";
const GRIS_ACLARADO = "(?:muted-foreground|fg-muted|fg-dim|\\[color:var\\(--fg-(?:muted|dim)\\)\\])/\\d+";
const NO_SE_LEE = new RegExp(`(?<![\\w-])(?<!(?:dark|hover|placeholder):)text-(?:${AMBAR}|${GRIS_ACLARADO})(?![\\w-])`, "g");

test("ningún texto lleva el ámbar de los avisos ni un gris aclarado: en claro no se leen", () => {
  const sueltos = archivos.flatMap((ruta) => [...readFileSync(ruta, "utf8").matchAll(NO_SE_LEE)].map(([hallado]) => hallado)
    .filter((hallado) => !NO_SON_TEXTO[ruta]?.includes(hallado)).map((hallado) => `${ruta}: ${hallado}`));
  assert.deepEqual(sueltos, [], "El ámbar va en el fondo o en el borde, y el texto en text-foreground o text-muted-foreground");
});

test("las excepciones siguen haciendo falta", () => {
  for (const [ruta, clases] of [...Object.entries(EXCEPCIONES), ...Object.entries(NO_SON_TEXTO)]) {
    const codigo = readFileSync(ruta, "utf8");
    for (const clase of clases) assert.ok(codigo.includes(clase), `${ruta} ya no usa ${clase}`);
  }
});
