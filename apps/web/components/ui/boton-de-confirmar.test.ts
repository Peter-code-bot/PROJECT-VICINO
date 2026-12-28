import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { mock, test } from "node:test";
import { cargarReal } from "@/lib/pruebas/cargar-real";

async function montar(props: Record<string, unknown>) {
  let leida: unknown;
  let alMontar: () => (() => void) | void = () => {};
  const Button = () => null;
  const { BotonDeConfirmar } = await cargarReal<{ BotonDeConfirmar: (p: unknown) => { props: Record<string, unknown> } }>(
    "components/ui/boton-de-confirmar.tsx",
    {
      stubs: {
        react: {
          useState: (inicial: unknown) => [leida === undefined ? inicial : leida, (valor: unknown) => { leida = valor; }],
          useEffect: (efecto: typeof alMontar) => { alMontar = efecto; },
        },
        "./button": { Button },
      },
    },
  );
  const pintar = () => BotonDeConfirmar(props).props;
  return { pintar, montado: () => { pintar(); return alMontar(); } };
}

test("no se puede tocar hasta medio segundo después de abrir la pregunta", async () => {
  const boton = await montar({ children: "Eliminar" });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.equal(boton.pintar().disabled, true);
    boton.montado();
    mock.timers.tick(499);
    assert.equal(boton.pintar().disabled, true);
    mock.timers.tick(1);
    assert.equal(boton.pintar().disabled, false);
  } finally {
    mock.timers.reset();
  }
});

test("si la pregunta se cierra antes, el reloj se para", async () => {
  const boton = await montar({ children: "Eliminar" });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const parar = boton.montado();
    assert.equal(typeof parar, "function");
    (parar as () => void)();
    mock.timers.tick(1000);
    assert.equal(boton.pintar().disabled, true);
  } finally {
    mock.timers.reset();
  }
});

test("mientras se guarda sigue sin poder tocarse", async () => {
  const boton = await montar({ children: "Eliminar", disabled: true });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    boton.montado();
    mock.timers.tick(500);
    assert.equal(boton.pintar().disabled, true);
  } finally {
    mock.timers.reset();
  }
});

test("ninguna pregunta confirma con un botón rojo sin espera", () => {
  /** Estos no: uno trae su propia pausa, otro solo abre la pregunta y otro pide escribir el nombre antes. */
  const SIN_ESPERA = [
    "app/(marketplace)/(redes)/vender/redes/pregunta-desconectar.tsx",
    "app/admin/whatsapp/conectar-form.tsx",
    "components/comunidades/admin/eliminar-comunidad.tsx",
  ];
  const raiz = process.cwd();
  const rojos = ["app", "components"].flatMap((carpeta) =>
    readdirSync(join(raiz, carpeta), { recursive: true, encoding: "utf8" })
      .filter((ruta) => ruta.endsWith(".tsx"))
      .map((ruta) => join(raiz, carpeta, ruta))
      .filter((ruta) => readFileSync(ruta, "utf8").split("<").some((etiqueta) => /^Button\b[^]*"danger"/.test(etiqueta)))
      .map((ruta) => relative(raiz, ruta).replaceAll("\\", "/")));
  assert.deepEqual(rojos.sort(), SIN_ESPERA);
});
