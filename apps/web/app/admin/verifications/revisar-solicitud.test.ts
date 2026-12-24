/**
 * «Aprobar» espera a que se vean las tres imagenes. La tarjeta, el visor y los botones son
 * los de verdad: aqui se hace lo que el navegador hace con cada <img> y se mira que deja
 * tocar, que dice y a quien le pasa el foco.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { pideActualizar } from "../../../lib/avisar-error";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Props = Record<string, unknown>;
type Componente = (props: Props) => unknown;
type Imagen = {
  src: string;
  ref: (elemento: unknown) => void;
  onLoad: () => void;
  onError: () => void;
};

const Visor = () => null;
const Acciones = () => null;
const BotonActualizar = () => null;

const foto = (nombre: string) => ({ ruta: `u/${nombre}`, version: "2026-12-23T18:00:00.123Z" });
const FOTOS = {
  selfie: foto("selfie"), frente: foto("frente"), reverso: foto("reverso"),
  tipo: "INE", universidad: null as string | null,
};
const firmada = (nombre: string, firma = "1") => `https://firmadas.invalid/${nombre}?token=${firma}`;
const DOCUMENTOS = [
  { etiqueta: "Selfie", url: firmada("selfie") },
  { etiqueta: "Frente", url: firmada("frente") },
  { etiqueta: "Reverso", url: firmada("reverso") },
];
const TODAS = DOCUMENTOS.map(({ etiqueta }) => etiqueta);
const YA_SE_VEN = "Ya se ven las tres imágenes.";

/** El documento del navegador, que sabe quien tiene el foco. */
function navegador() {
  const body = { nombre: "body" };
  return { body, activeElement: body as unknown, addEventListener() {}, removeEventListener() {} };
}

/** Una <img> del navegador que no termina de cargar, y que apunta cuando le quitan la direccion. */
function colgada(src: string) {
  let actual: string | null = src;
  return {
    complete: false, currentSrc: src, naturalWidth: 0,
    getAttribute: () => actual, removeAttribute: () => { actual = null; }, suelta: () => actual === null,
  };
}

async function cargarVisor(document: object) {
  const pintor = pintorDeCliente();
  const efectos: Array<() => unknown> = [];
  const { VisorDeImagenes } = await cargarReal<{ VisorDeImagenes: Componente }>("components/admin/visor-de-imagenes.tsx", {
    globales: { document },
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f, useEffect: (efecto: () => unknown) => { efectos.push(efecto); } },
      "react-dom": { createPortal: (hijo: unknown) => hijo },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
    },
  });
  return {
    pintar: (props: Props) => {
      const visor = pintor.montar(VisorDeImagenes, props);
      const ranura = (etiqueta: string) => buscarElementos(visor.arbol(), "li").find((li) => li.key === etiqueta);
      return {
        ...visor,
        /** La miniatura de ese documento; undefined si en su lugar hay otra cosa. */
        imagen: (etiqueta: string) => buscarElementos(ranura(etiqueta), "img")[0]?.props as Imagen | undefined,
        clave: (etiqueta: string) => buscarElementos(ranura(etiqueta), "img")[0]?.key,
        abrir: (etiqueta: string) => {
          const miniatura = buscarElementos(ranura(etiqueta), "button")[0]?.props;
          assert.equal(miniatura?.["aria-label"], `Ver ${etiqueta} en grande`);
          (miniatura.onClick as (evento: object) => void)({ currentTarget: null });
        },
        enGrande: () => buscarElementos(visor.arbol(), "div").filter((div) => div.props?.role === "dialog")
          .flatMap((div) => buscarElementos(div, "img"))[0]?.props as (Imagen & { alt: string }) | undefined,
      };
    },
    /** El primer efecto del visor es el que lo da por montado. */
    montarPortal: (pintado: { arbol(): unknown }) => {
      efectos.length = 0;
      pintado.arbol();
      efectos[0]?.();
    },
  };
}

/** Abre la tarjeta de una solicitud con sus tres piezas de verdad. */
async function abrirTarjeta(cambios: Props = {}) {
  const document = navegador();
  const props: Props = { id: "v", userId: "u", fotos: FOTOS, documentos: DOCUMENTOS, children: "avisos", ...cambios };

  const pintorTarjeta = pintorDeCliente();
  const { RevisarSolicitud } = await cargarReal<{ RevisarSolicitud: Componente }>("app/admin/verifications/revisar-solicitud.tsx", {
    globales: { document },
    stubs: {
      react: { ...pintorTarjeta.react, useCallback: (f: unknown) => f },
      "@/components/admin/visor-de-imagenes": { VisorDeImagenes: Visor },
      "./verification-actions": { VerificationActions: Acciones },
    },
  });
  const tarjeta = pintorTarjeta.montar(RevisarSolicitud, props);
  const propsDe = (tipo: unknown): Props => {
    const [elemento, ...resto] = buscarElementos(tarjeta.arbol(), tipo);
    assert.ok(elemento?.props && resto.length === 0);
    return elemento.props;
  };

  const visor = await cargarVisor(document);

  const decididas: unknown[][] = [];
  const decidir = (cual: string) => async (...datos: unknown[]) => {
    decididas.push([cual, ...datos]);
    return { success: true };
  };
  const pintorBotones = pintorDeCliente();
  let efecto: () => void = () => {};
  const { VerificationActions } = await cargarReal<{ VerificationActions: Componente }>("app/admin/verifications/verification-actions.tsx", {
    globales: { document },
    stubs: {
      react: { ...pintorBotones.react, useId: () => "motivo", useEffect: (f: () => void) => { efecto = f; } },
      sonner: { toast: { success: () => {} } },
      "next/navigation": { useRouter: () => ({ refresh: () => {} }) },
      "@/components/shared/boton-actualizar": { BotonActualizar },
      "./actions": { approveVerification: decidir("aprobar"), rejectVerification: decidir("rechazar") },
    },
  });
  const botones = () => pintorBotones.montar(VerificationActions, propsDe(Acciones));
  const boton = (nombre: string) => buscarElementos(botones().arbol(), "button").find((b) => textoDe(b) === nombre)?.props;
  const motivo = () => buscarElementos(botones().arbol(), "p").find((p) => p.props?.id === "motivo")?.props;

  return {
    props,
    document,
    decididas,
    tarjeta,
    visor: () => visor.pintar(propsDe(Visor)),
    montarPortal: () => visor.montarPortal(visor.pintar(propsDe(Visor))),
    boton,
    tocar: (nombre: string) => botones().tocar(nombre),
    texto: () => textoDe(botones().arbol()),
    motivo: () => textoDe(motivo()?.children),
    propsDelMotivo: () => motivo() ?? {},
    actualizar: () => buscarElementos(botones().arbol(), BotonActualizar)[0]?.props?.mensaje as string,
    pasarElFoco: () => { botones().arbol(); efecto(); },
    cargan: (...etiquetas: string[]) => {
      for (const etiqueta of etiquetas) visor.pintar(propsDe(Visor)).imagen(etiqueta)?.onLoad();
    },
    falla: (etiqueta: string) => visor.pintar(propsDe(Visor)).imagen(etiqueta)?.onError(),
  };
}

type Tarjeta = Awaited<ReturnType<typeof abrirTarjeta>>;

/** Apagado para decidir, pero se puede llegar a el con el teclado y dice por que. */
function noDejaAprobar({ boton }: Tarjeta) {
  const aprobar = boton("Aprobar");
  assert.deepEqual([aprobar?.["aria-disabled"], aprobar?.disabled, aprobar?.["aria-describedby"]], [true, false, "motivo"]);
}

function dejaAprobar({ boton }: Tarjeta) {
  const aprobar = boton("Aprobar");
  assert.deepEqual([aprobar?.["aria-disabled"], aprobar?.disabled, aprobar?.["aria-describedby"]], [undefined, false, undefined]);
}

test("«Aprobar» espera a las tres imagenes y dice cuales faltan; con las tres vistas, decide", async () => {
  const tarjeta = await abrirTarjeta();
  noDejaAprobar(tarjeta);
  assert.match(tarjeta.motivo(), /^Cargando: Selfie, Frente, Reverso\./);
  assert.ok(tarjeta.boton("Reintentar"));

  tarjeta.cargan("Selfie", "Frente");
  noDejaAprobar(tarjeta);
  assert.match(tarjeta.motivo(), /^Cargando: Reverso\./);
  await tarjeta.tocar("Aprobar");
  assert.deepEqual(tarjeta.decididas, []);

  tarjeta.cargan("Reverso");
  dejaAprobar(tarjeta);
  assert.equal(tarjeta.boton("Reintentar"), undefined);
  await tarjeta.tocar("Aprobar");
  assert.deepEqual(tarjeta.decididas, [["aprobar", "v", "u", FOTOS]]);
});

test("si nadie toca nada, al verse las tres no queda ningun texto", async () => {
  const tarjeta = await abrirTarjeta();
  tarjeta.cargan(...TODAS);
  assert.equal(tarjeta.motivo(), "");
});

test("con una imagen que falla no se aprueba; «Reintentar» pide solo esa y, si llega, se puede", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tarjeta = await abrirTarjeta();
  tarjeta.cargan("Selfie");
  tarjeta.falla("Reverso");
  noDejaAprobar(tarjeta);
  assert.match(tarjeta.motivo(), /^No se pudo cargar: Reverso\./, "la que fallo va antes que la que sigue cargando");
  assert.ok(pideActualizar(tarjeta.actualizar()), "tambien hay con que recargar");
  assert.equal(tarjeta.visor().imagen("Reverso"), undefined, "la miniatura lo dice");

  const frente = tarjeta.visor().clave("Frente");
  await tarjeta.tocar("Reintentar");
  t.mock.timers.runAll();
  assert.match(tarjeta.motivo(), /^Cargando: Frente, Reverso\./);
  assert.equal(tarjeta.visor().imagen("Reverso")?.src, firmada("reverso"), "la misma direccion: cambiarla rompe la firma");
  assert.equal(tarjeta.visor().clave("Frente"), frente, "la que seguia cargando no se vuelve a pedir");
  noDejaAprobar(tarjeta);

  tarjeta.cargan("Frente", "Reverso");
  dejaAprobar(tarjeta);
});

test("una imagen colgada: «Reintentar» suelta la peticion, deja un hueco y la pide de nuevo", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tarjeta = await abrirTarjeta();
  tarjeta.montarPortal();
  const [selfie, miniatura, enGrande] = [firmada("selfie"), firmada("reverso"), firmada("reverso")].map(colgada);
  tarjeta.visor().imagen("Selfie")?.ref(selfie);
  tarjeta.visor().imagen("Reverso")?.ref(miniatura);
  tarjeta.visor().abrir("Reverso");
  tarjeta.visor().enGrande()?.ref(enGrande);
  await tarjeta.visor().tocar("Cerrar");
  assert.equal(tarjeta.visor().enGrande(), undefined);
  tarjeta.cargan("Selfie", "Frente");
  const clave = tarjeta.visor().clave("Reverso");

  await tarjeta.tocar("Reintentar");
  assert.equal(miniatura?.suelta(), true);
  assert.equal(enGrande?.suelta(), true, "la del visor sigue cargando aunque ya se haya cerrado");
  assert.equal(selfie?.suelta(), false);
  assert.equal(tarjeta.visor().imagen("Reverso"), undefined, "si no hay hueco, la nueva recibe la misma peticion");
  noDejaAprobar(tarjeta);

  t.mock.timers.runAll();
  assert.equal(tarjeta.visor().imagen("Reverso")?.src, firmada("reverso"));
  assert.notEqual(tarjeta.visor().clave("Reverso"), clave, "es otra <img>");
  noDejaAprobar(tarjeta);
  tarjeta.cargan("Reverso");
  dejaAprobar(tarjeta);
});

test("cuenta lo que paso con cada imagen antes de que la pagina despertara", async () => {
  const tarjeta = await abrirTarjeta();
  const elemento = { complete: true, currentSrc: "https://firmadas.invalid/x", naturalWidth: 800 };
  tarjeta.visor().imagen("Selfie")?.ref(elemento);
  tarjeta.visor().imagen("Frente")?.ref({ ...elemento, naturalWidth: 0 });
  assert.match(tarjeta.motivo(), /^No se pudo cargar: Frente\./);

  const otra = await abrirTarjeta();
  otra.visor().imagen("Selfie")?.ref(elemento);
  otra.visor().imagen("Frente")?.ref({ ...elemento, complete: false });
  otra.visor().imagen("Reverso")?.ref({ ...elemento, currentSrc: "", naturalWidth: 0 });
  otra.visor().imagen("Reverso")?.ref(null);
  assert.match(otra.motivo(), /^Cargando: Frente, Reverso\./, "las que no han pedido nada siguen pendientes");
});

test("sin las tres imagenes en la solicitud no se aprueba, y «Reintentar» no se ofrece", async () => {
  for (const [cambios, dice, recargar] of [
    [{ fotos: { ...FOTOS, reverso: { ruta: null, version: null } } }, /le faltan documentos/, false],
    [{ fotos: { ...FOTOS, reverso: { ruta: "ajena/reverso", version: null } } }, /no se pudo enseñar/, true],
  ] as const) {
    const tarjeta = await abrirTarjeta({ ...cambios, documentos: DOCUMENTOS.slice(0, 2) });
    tarjeta.cargan("Selfie", "Frente");
    noDejaAprobar(tarjeta);
    assert.match(tarjeta.motivo(), dice);
    assert.equal(pideActualizar(tarjeta.actualizar()), recargar);
    assert.equal(tarjeta.boton("Reintentar"), undefined);
    await tarjeta.tocar("Aprobar");
    assert.deepEqual(tarjeta.decididas, []);
  }
});

test("«Rechazar» no espera a ninguna imagen", async () => {
  const preparar: Array<(tarjeta: Tarjeta) => unknown> = [
    () => {},
    (tarjeta) => tarjeta.falla("Selfie"),
    (tarjeta) => tarjeta.cargan(...TODAS),
  ];
  for (const antes of preparar) {
    const tarjeta = await abrirTarjeta();
    antes(tarjeta);
    await tarjeta.tocar("Rechazar");
    await tarjeta.tocar("Confirmar rechazo");
    assert.deepEqual(tarjeta.decididas, [["rechazar", "v", "", FOTOS]]);
  }
});

test("si la pagina se refresca con otras direcciones, hay que ver las nuevas", async () => {
  const tarjeta = await abrirTarjeta();
  tarjeta.cargan(...TODAS);
  dejaAprobar(tarjeta);
  tarjeta.props.documentos = DOCUMENTOS.map((doc) => ({ ...doc, url: doc.url.replace("token=1", "token=2") }));
  noDejaAprobar(tarjeta);
  tarjeta.cargan(...TODAS);
  dejaAprobar(tarjeta);
});

test("en el visor grande tambien cuenta: si ahi se ve o falla, los botones lo saben", async () => {
  const tarjeta = await abrirTarjeta();
  tarjeta.montarPortal();
  tarjeta.cargan("Selfie", "Reverso");
  tarjeta.visor().abrir("Frente");
  assert.equal(tarjeta.visor().enGrande()?.alt, "Frente de la verificación");
  tarjeta.visor().enGrande()?.onLoad();
  dejaAprobar(tarjeta);
  tarjeta.visor().enGrande()?.onError();
  noDejaAprobar(tarjeta);
  assert.match(tarjeta.motivo(), /^No se pudo cargar: Frente\./);
});

test("a la <img> se le pregunta solo mientras carga: despues manda lo ultimo que aviso", async () => {
  const tarjeta = await abrirTarjeta();
  const rota = { complete: true, currentSrc: firmada("frente"), naturalWidth: 0 };
  tarjeta.cargan(...TODAS);
  tarjeta.visor().imagen("Frente")?.ref(rota);
  dejaAprobar(tarjeta);
});

test("con teclado: Enter en «Aprobar» apagado no decide y lleva al motivo; lo siguiente es «Reintentar»", async () => {
  const tarjeta = await abrirTarjeta();
  const enfocados: string[] = [];
  const motivo = tarjeta.propsDelMotivo();
  assert.equal(motivo.tabIndex, -1);
  (motivo.ref as { current: unknown }).current = { focus: () => enfocados.push("motivo") };
  assert.equal(tarjeta.texto(), `AprobarRechazar${tarjeta.motivo()}Reintentar`);

  await tarjeta.tocar("Aprobar");
  assert.deepEqual([enfocados, tarjeta.decididas], [["motivo"], []]);
  tarjeta.cargan(...TODAS);
  await tarjeta.tocar("Aprobar");
  assert.deepEqual(enfocados, ["motivo"], "encendido ya no mueve el foco");
  assert.equal(tarjeta.decididas.length, 1);
});

test("con lector de pantalla: calla mientras carga sola la cola y habla despues de tocar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const callada = await abrirTarjeta();
  assert.equal(callada.propsDelMotivo()["aria-live"], "off");
  await callada.tocar("Aprobar");
  assert.equal(callada.propsDelMotivo()["aria-live"], "polite", "pidio aprobar: le toca saber cuando se puede");
  callada.cargan(...TODAS);
  assert.equal(callada.motivo(), YA_SE_VEN);

  const tarjeta = await abrirTarjeta();
  tarjeta.cargan("Selfie", "Frente");
  tarjeta.falla("Reverso");
  assert.equal(tarjeta.propsDelMotivo()["aria-live"], "off");
  assert.equal(tarjeta.boton("Reintentar")?.["aria-describedby"], "motivo", "dice que se reintenta");
  await tarjeta.tocar("Reintentar");
  t.mock.timers.runAll();
  assert.equal(tarjeta.propsDelMotivo()["aria-live"], "polite");
  tarjeta.cargan("Reverso");
  assert.equal(tarjeta.motivo(), YA_SE_VEN);
});

test("al irse «Reintentar», el foco pasa al texto solo si se quedo en ninguna parte", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [conFoco, esperado] of [["nada", ["motivo"]], ["otro boton", []]] as const) {
    const tarjeta = await abrirTarjeta();
    const enfocados: string[] = [];
    (tarjeta.propsDelMotivo().ref as { current: unknown }).current = { focus: () => enfocados.push("motivo") };
    tarjeta.cargan("Selfie", "Frente");
    tarjeta.pasarElFoco();
    await tarjeta.tocar("Reintentar");
    t.mock.timers.runAll();
    tarjeta.pasarElFoco();
    assert.deepEqual(enfocados, [], "mientras carga, el foco sigue en «Reintentar»");

    tarjeta.cargan("Reverso");
    if (conFoco === "otro boton") tarjeta.document.activeElement = { nombre: conFoco };
    tarjeta.pasarElFoco();
    assert.deepEqual(enfocados, esperado);
  }
});

test("quien carga sin tocar nada no pierde el foco", async () => {
  const tarjeta = await abrirTarjeta();
  const enfocados: string[] = [];
  (tarjeta.propsDelMotivo().ref as { current: unknown }).current = { focus: () => enfocados.push("motivo") };
  tarjeta.cargan(...TODAS);
  tarjeta.pasarElFoco();
  assert.deepEqual(enfocados, []);
});

test("suelto, como en la solicitud propia, el visor lleva su propia cuenta", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pintar } = await cargarVisor(navegador());
  const visor = pintar({ documentos: DOCUMENTOS });
  assert.equal(visor.imagen("Frente")?.src, firmada("frente"));
  visor.imagen("Frente")?.onError();
  assert.equal(visor.imagen("Frente"), undefined);

  await visor.tocar("No se pudo cargar la imagen de Frente. Reintentar");
  t.mock.timers.runAll();
  assert.equal(visor.imagen("Frente")?.src, firmada("frente"));
});
