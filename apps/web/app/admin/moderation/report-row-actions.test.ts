/**
 * Los botones de una fila de la cola de moderacion y lo que hace cada uno.
 *
 * Lo que un reporte puede ocultar se tiene que poder devolver desde el panel:
 * antes solo tenian boton el anuncio, la publicacion de comunidad y la cuenta,
 * y una reseña o un mensaje se quedaban ocultos aunque el reporte se
 * desestimara. Las cuentas van aparte: restaurarlas es de admin y pide la clave.
 * Lo reportado por seguridad infantil lo decide un admin: quien no lo es solo
 * puede ocultarlo, si sigue a la vista. Y lo que ya se elimino y se conserva no
 * se restaura; desestimarlo lo borra, asi que se confirma antes.
 *
 * Y lo que ya esta oculto se tiene que poder cerrar como resuelto: si solo queda
 * «Desestimar», un reporte con razon se guarda como si no la tuviera.
 *
 * Si otra persona del equipo ya lo decidio, se dice y la fila se refresca.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReportTargetType } from "@vicino/shared";
import { MENSAJE_SIN_RESPUESTA } from "../../../lib/sin-lanzar";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe, type ComponentePintado } from "../../../lib/pruebas/pintar-cliente";

type Acciones = typeof import("./actions");
type Fila = typeof import("./report-row-actions");

const REPORTE = "00000000-0000-4000-8000-000000000077";
const CONTENIDO = "00000000-0000-4000-8000-000000000099";

const ACCIONES = [
  "resolveReport",
  "dismissReport",
  "restoreReport",
  "suspendUser",
  "unsuspendUser",
] as const satisfies ReadonlyArray<keyof Acciones>;
type Accion = (typeof ACCIONES)[number];

const RESTAURABLES = [
  ["listing", "Restaurar producto", "Producto restaurado"],
  ["review", "Restaurar reseña", "Reseña restaurada"],
  ["message", "Restaurar mensaje", "Mensaje restaurado"],
  ["community_post", "Restaurar publicación", "Publicación restaurada"],
  ["community_event", "Restaurar evento", "Evento restaurado"],
  ["community", "Restaurar comunidad", "Comunidad restaurada"],
] as const satisfies ReadonlyArray<readonly [ReportTargetType, string, string]>;

const ConfirmarDialog = () => null;

async function pintarFila(
  props: {
    targetType: ReportTargetType;
    targetHidden?: boolean;
    isAdmin?: boolean;
    seguridadInfantil?: boolean | "sin_comprobar";
    conservada?: boolean;
  },
  respuestas: Partial<Record<Accion, { error: string; yaResuelto?: true } | Error>> = {},
) {
  const llamadas: Array<[Accion, ...unknown[]]> = [];
  const avisos: Array<["bien" | "mal", string]> = [];
  const refrescos: true[] = [];
  const pintor = pintorDeCliente();
  const { ReportRowActions } = await cargarReal<Fila>("app/admin/moderation/report-row-actions.tsx", {
    globales: { document: { body: null } },
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      sonner: {
        toast: {
          success: (texto: string) => avisos.push(["bien", texto]),
          error: (texto: string) => avisos.push(["mal", texto]),
        },
      },
      "next/navigation": { useRouter: () => ({ refresh: () => refrescos.push(true) }) },
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog },
      "./actions": Object.fromEntries(
        ACCIONES.map((accion) => [
          accion,
          async (...argumentos: unknown[]) => {
            llamadas.push([accion, ...argumentos]);
            const respuesta = respuestas[accion] ?? { success: true };
            // Sin red, una accion del servidor lanza en vez de contestar.
            if (respuesta instanceof Error) throw respuesta;
            return respuesta;
          },
        ]),
      ),
    },
  });
  const fila = pintor.montar(ReportRowActions, { reportId: REPORTE, targetId: CONTENIDO, ...props });
  return { fila, llamadas, avisos, refrescos };
}

/** Escribe la clave en el dialogo abierto y lo confirma. */
async function confirmarConClave(fila: ComponentePintado) {
  const uno = (tipo: string) => buscarElementos(fila.arbol(), tipo)[0]?.props as Record<string, (evento: unknown) => void>;
  uno("input").onChange?.({ target: { value: "la-clave" } });
  uno("form").onSubmit?.({ preventDefault: () => {} });
  await new Promise((listo) => setImmediate(listo));
}

/** La pregunta que sale antes de algo que alcanza a mas gente o no se deshace: cancelar no hace nada, y luego confirma. */
async function confirmarAntes(fila: ComponentePintado, llamadas: unknown[], boton: string, dice: RegExp) {
  const pregunta = () => {
    const [abierta] = buscarElementos(fila.arbol(), ConfirmarDialog).map(({ props }) => props as unknown as {
      open: boolean; cuerpo: string; onOpenChange: (abierta: boolean) => void; onConfirmar: () => void;
    });
    assert.ok(abierta, "falta la pregunta");
    return abierta;
  };
  assert.equal(pregunta().open, true);
  assert.match(pregunta().cuerpo, dice);
  pregunta().onOpenChange(false);
  assert.equal(pregunta().open, false);
  assert.deepEqual(llamadas, [], "sin confirmar no pasa nada");
  await fila.tocar(boton);
  pregunta().onConfirmar();
  await new Promise((listo) => setImmediate(listo));
  assert.equal(pregunta().open, false);
}

for (const [targetType, boton, aviso] of RESTAURABLES) {
  test(`${targetType} oculto: «${boton}» lo devuelve sin cerrar el reporte`, async () => {
    const { fila, llamadas, avisos, refrescos } = await pintarFila({ targetType, targetHidden: true });
    await fila.tocar(boton);
    assert.deepEqual(llamadas, [["restoreReport", REPORTE, false]]);
    assert.deepEqual(avisos, [["bien", aviso]]);
    assert.equal(refrescos.length, 1);
  });

  test(`${targetType} oculto: «Desestimar y restaurar» lo devuelve y cierra el reporte, todo en una llamada`, async () => {
    const { fila, llamadas, avisos, refrescos } = await pintarFila({ targetType, targetHidden: true });
    await fila.tocar("Desestimar y restaurar");
    assert.deepEqual(llamadas, [["restoreReport", REPORTE, true]]);
    assert.deepEqual(avisos, [["bien", `Reporte desestimado. ${aviso}`]]);
    assert.equal(refrescos.length, 1);
  });

  test(`${targetType} oculto: «Marcar resuelto» cierra el reporte sin tocar el contenido`, async () => {
    const { fila, llamadas, avisos, refrescos } = await pintarFila({ targetType, targetHidden: true });
    await fila.tocar("Marcar resuelto");
    assert.deepEqual(llamadas, [["resolveReport", REPORTE, { hideTarget: false }]]);
    assert.deepEqual(avisos, [["bien", "Reporte marcado como resuelto"]]);
    assert.equal(refrescos.length, 1);
  });

  test(`${targetType} a la vista: no hay nada que restaurar, y resolver lo oculta`, async () => {
    const { fila, llamadas } = await pintarFila({ targetType, targetHidden: false });
    assert.deepEqual(fila.botones(), ["Resolver y ocultar", "Desestimar"]);
    await fila.tocar("Resolver y ocultar");
    if (targetType === "community") await confirmarAntes(fila, llamadas, "Resolver y ocultar", /ni sus miembros/);
    assert.deepEqual(llamadas, [["resolveReport", REPORTE, { hideTarget: true }]]);
  });
}

test("oculto y reportado por seguridad infantil: el moderador lee quien decide, y el admin lo restaura", async () => {
  for (const [targetType, boton] of RESTAURABLES) {
    const props = { targetType, targetHidden: true, seguridadInfantil: true };
    const moderador = await pintarFila({ ...props, isAdmin: false });
    assert.deepEqual(moderador.fila.botones(), ["Marcar resuelto"], targetType);
    assert.match(textoDe(moderador.fila.arbol()), /seguridad infantil[^.]*admin/i);
    await assert.rejects(moderador.fila.tocar("Marcar resuelto"), "un moderador tampoco lo cierra");
    assert.deepEqual(moderador.llamadas, []);

    const admin = await pintarFila({ ...props, isAdmin: true });
    assert.deepEqual(admin.fila.botones(), ["Marcar resuelto", boton, "Desestimar y restaurar", "Desestimar"]);
    assert.doesNotMatch(textoDe(admin.fila.arbol()), /seguridad infantil/i);
  }
});

test("reportado por seguridad infantil y todavia a la vista: el moderador solo lo oculta; desestimarlo es del admin", async () => {
  for (const [targetType] of RESTAURABLES) {
    const props = { targetType, targetHidden: false, seguridadInfantil: true };
    const { fila, llamadas } = await pintarFila({ ...props, isAdmin: false });
    assert.deepEqual(fila.botones(), ["Resolver y ocultar"], targetType);
    assert.match(textoDe(fila.arbol()), /seguridad infantil[^.]*ocultarlo[^.]*admin/i);
    await fila.tocar("Resolver y ocultar");
    if (targetType === "community") await confirmarAntes(fila, llamadas, "Resolver y ocultar", /ni sus miembros/);
    assert.deepEqual(llamadas, [["resolveReport", REPORTE, { hideTarget: true }]]);

    const admin = await pintarFila({ ...props, isAdmin: true });
    assert.deepEqual(admin.fila.botones(), ["Resolver y ocultar", "Desestimar"]);
  }
});

test("si no se pudo comprobar, el moderador tiene los mismos botones, y la fila dice eso y no que se reporto por ese motivo", async () => {
  for (const targetHidden of [true, false]) {
    const { fila } = await pintarFila({ targetType: "listing", targetHidden, seguridadInfantil: "sin_comprobar" });
    assert.deepEqual(fila.botones(), [targetHidden ? "Marcar resuelto" : "Resolver y ocultar"]);
    assert.match(textoDe(fila.arbol()), /No se pudo comprobar si se reportó por seguridad infantil\. Recarga la página/);
    assert.doesNotMatch(textoDe(fila.arbol()), /Reportado por|lo decide un admin/);
  }
  // Un admin decide igual en los dos casos.
  const admin = await pintarFila({ targetType: "listing", targetHidden: true, isAdmin: true, seguridadInfantil: "sin_comprobar" });
  assert.doesNotMatch(textoDe(admin.fila.arbol()), /comprobar/);
});

test("una solicitud no se oculta: se cierra, se pregunta antes, y cerrada ya no se restaura", async () => {
  const abierta = await pintarFila({ targetType: "purchase_request", targetHidden: false });
  assert.deepEqual(abierta.fila.botones(), ["Resolver y cerrar la solicitud", "Desestimar"]);
  await abierta.fila.tocar("Resolver y cerrar la solicitud");
  await confirmarAntes(abierta.fila, abierta.llamadas, "Resolver y cerrar la solicitud", /no se puede volver a abrir/);
  assert.deepEqual(abierta.llamadas, [["resolveReport", REPORTE, { hideTarget: true }]]);
  assert.deepEqual(abierta.avisos, [["bien", "Reporte resuelto y solicitud cerrada"]]);

  const cerrada = await pintarFila({ targetType: "purchase_request", targetHidden: true, isAdmin: true, seguridadInfantil: true });
  assert.deepEqual(cerrada.fila.botones(), ["Marcar resuelto", "Desestimar"]);

  const moderador = await pintarFila({ targetType: "purchase_request", targetHidden: false, seguridadInfantil: true });
  assert.deepEqual(moderador.fila.botones(), ["Resolver y cerrar la solicitud"]);
  assert.match(textoDe(moderador.fila.arbol()), /seguridad infantil[^.]*cerrarla[^.]*admin/i);
});

test("lo que ya se elimino y se conserva no se restaura, y desestimarlo se confirma antes", async () => {
  const { fila, llamadas, avisos, refrescos } = await pintarFila({
    targetType: "community_post", targetHidden: true, isAdmin: true, seguridadInfantil: true, conservada: true,
  });
  const dialogo = () => {
    const [abierto] = buscarElementos(fila.arbol(), ConfirmarDialog);
    assert.ok(abierto?.props, "falta el dialogo");
    return abierto.props as {
      open: boolean; cuerpo: string; onOpenChange: (abierto: boolean) => void; onConfirmar: () => void;
    };
  };
  assert.deepEqual(fila.botones(), ["Marcar resuelto", "Desestimar"]);
  assert.equal(dialogo().open, false);

  await fila.tocar("Desestimar");
  assert.equal(dialogo().open, true);
  assert.match(dialogo().cuerpo, /se borra del todo/);
  dialogo().onOpenChange(false);
  assert.equal(dialogo().open, false);
  assert.deepEqual(llamadas, [], "cancelar no desestima nada");

  await fila.tocar("Desestimar");
  dialogo().onConfirmar();
  await new Promise((listo) => setImmediate(listo));
  assert.equal(dialogo().open, false);
  assert.deepEqual(llamadas, [["dismissReport", REPORTE]]);
  assert.deepEqual(avisos, [["bien", "Reporte desestimado"]]);
  assert.equal(refrescos.length, 1);
});

test("si no se pudo restaurar se ve el motivo, y la fila se queda como estaba", async () => {
  const { fila, avisos, refrescos } = await pintarFila(
    { targetType: "review", targetHidden: true },
    { restoreReport: { error: "No puedes moderar tu propio contenido." } },
  );
  await fila.tocar("Desestimar y restaurar");
  assert.deepEqual(avisos, [["mal", "No puedes moderar tu propio contenido."]]);
  assert.equal(refrescos.length, 0);
});

test("si otra persona ya lo resolvio se dice y la fila se refresca, con cualquier boton", async () => {
  const yaResuelto = { error: "Este reporte ya estaba cerrado.", yaResuelto: true } as const;
  for (const [targetHidden, boton, accion] of [
    [false, "Resolver y ocultar", "resolveReport"],
    [false, "Desestimar", "dismissReport"],
    [true, "Marcar resuelto", "resolveReport"],
    [true, "Restaurar producto", "restoreReport"],
    [true, "Desestimar y restaurar", "restoreReport"],
  ] as const) {
    const { fila, llamadas, avisos, refrescos } = await pintarFila({ targetType: "listing", targetHidden }, { [accion]: yaResuelto });
    await fila.tocar(boton);
    assert.deepEqual(llamadas.map(([cual]) => cual), [accion], boton);
    assert.deepEqual(avisos, [["mal", yaResuelto.error]], boton);
    assert.equal(refrescos.length, 1, boton);
  }
});

test("una cuenta suspendida solo se restaura con la clave, y solo la ve un admin", async () => {
  const admin = await pintarFila({ targetType: "user", targetHidden: true, isAdmin: true });
  assert.deepEqual(admin.fila.botones(), ["Marcar resuelto", "Desestimar", "Restaurar autor"]);
  await admin.fila.tocar("Restaurar autor");
  assert.deepEqual(admin.llamadas, [], "tocar el boton abre el dialogo de la clave, no restaura");

  const moderador = await pintarFila({ targetType: "user", targetHidden: true, isAdmin: false });
  assert.deepEqual(moderador.fila.botones(), ["Marcar resuelto", "Desestimar"]);

  const reportada = await pintarFila({ targetType: "user", targetHidden: true, seguridadInfantil: true });
  assert.deepEqual(reportada.fila.botones(), ["Marcar resuelto", "Desestimar"], "una cuenta no se oculta por un reporte");
});

test("una cuenta a la vista solo se suspende con la clave: resolver su reporte no la toca", async () => {
  const { fila, llamadas, avisos } = await pintarFila({ targetType: "user", targetHidden: false, isAdmin: true });
  assert.deepEqual(fila.botones(), ["Resolver sin suspender", "Desestimar", "Suspender autor"]);
  await fila.tocar("Resolver sin suspender");
  assert.deepEqual(llamadas, [["resolveReport", REPORTE, { hideTarget: false }]]);
  assert.deepEqual(avisos, [["bien", "Reporte resuelto sin suspender la cuenta."]]);

  const moderador = await pintarFila({ targetType: "user", targetHidden: false, isAdmin: false });
  assert.deepEqual(moderador.fila.botones(), ["Resolver sin suspender", "Desestimar"]);
  assert.match(textoDe(moderador.fila.arbol()), /Suspender la cuenta lo hace un admin\./);
  assert.doesNotMatch(textoDe(fila.arbol()), /lo hace un admin/);
});

test("el reporte de una cuenta que ya se suspendio se puede marcar resuelto", async () => {
  const { fila, llamadas } = await pintarFila({ targetType: "user", targetHidden: true, isAdmin: true });
  await fila.tocar("Marcar resuelto");
  assert.deepEqual(llamadas, [["resolveReport", REPORTE, { hideTarget: false }]]);
});

test("si la llamada se corta, sale un aviso y los botones de la fila siguen sirviendo", async () => {
  const { fila, llamadas, avisos, refrescos } = await pintarFila(
    { targetType: "listing" },
    { resolveReport: new Error("Failed to fetch") },
  );
  await fila.tocar("Resolver y ocultar");
  assert.deepEqual(avisos, [["mal", MENSAJE_SIN_RESPUESTA]]);
  assert.equal(refrescos.length, 0);
  await fila.tocar("Desestimar");
  assert.deepEqual(llamadas.at(-1), ["dismissReport", REPORTE]);
});

for (const [boton, accion, targetHidden] of [
  ["Suspender autor", "suspendUser", false],
  ["Restaurar autor", "unsuspendUser", true],
] as const) {
  test(`si la llamada se corta en «${boton}», el dialogo lo dice y se puede cerrar`, async () => {
    const { fila, llamadas, avisos } = await pintarFila(
      { targetType: "user", targetHidden, isAdmin: true },
      { [accion]: new Error("Failed to fetch") },
    );
    await fila.tocar(boton);
    await confirmarConClave(fila);
    assert.deepEqual(llamadas, [[accion, CONTENIDO, "la-clave"]]);
    assert.ok(textoDe(fila.arbol()).includes(MENSAJE_SIN_RESPUESTA));
    await fila.tocar("Cancelar");
    assert.equal(buscarElementos(fila.arbol(), "form").length, 0, "el dialogo se cerro");
    assert.deepEqual(avisos, []);
  });
}

test("si falta el segundo factor, el motivo se lee en el dialogo y la cuenta sigue igual", async () => {
  const error = "Esta acción pide tu segundo factor.";
  const { fila, avisos, refrescos } = await pintarFila({ targetType: "user", isAdmin: true }, { suspendUser: { error } });
  await fila.tocar("Suspender autor");
  await confirmarConClave(fila);
  assert.equal(buscarElementos(fila.arbol(), "form").length, 1, "el dialogo sigue abierto");
  assert.ok(textoDe(fila.arbol()).includes(error));
  assert.deepEqual(avisos, []);
  assert.equal(refrescos.length, 0);
});
