/**
 * Botones que se deshacen solos cuando la accion falla: tienen que decir por que.
 *
 * Y si la respuesta se perdio, el aviso pide recargar. Dentro de la app no hay
 * con que hacerlo en casi ninguna pantalla, asi que trae un boton. No lo trae
 * donde se perderia algo escrito.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal } from "./pruebas/cargar-real";
import { pintorDeCliente, type ComponentePintado } from "./pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION, MENSAJE_SIN_RESPUESTA } from "./sin-lanzar";
import { pideActualizar } from "./avisar-error";

type Accion = () => Promise<unknown>;
interface Boton {
  label: string;
  onClick: () => void;
}
interface Aviso {
  texto: string;
  boton?: Boton;
  dura?: number;
}

const cortada: Accion = () => Promise.reject(new TypeError("Failed to fetch (proyecto.supabase.co)"));
const conRecarga = { texto: MENSAJE_SIN_RESPUESTA, boton: "Actualizar" };
const deOtraVersion: Accion = () =>
  Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }));
const conOtraVersion = { texto: MENSAJE_OTRA_VERSION, boton: "Actualizar" };

/** Carga el componente con su accion cambiada y apunta los avisos y las recargas. */
async function abrir(
  archivo: string,
  exporta: string,
  props: Record<string, unknown>,
  stubs: Record<string, object>,
): Promise<{ pantalla: ComponentePintado; avisos: Aviso[]; dichos: () => object[]; recargas: () => number }> {
  const pintor = pintorDeCliente();
  const avisos: Aviso[] = [];
  let recargas = 0;
  const modulo = await cargarReal<Record<string, (p: Record<string, unknown>) => unknown>>(archivo, {
    aislarEntrada: { reales: ["@/hooks/use-optimistic-mutation", "@/lib/avisar-error", "@/lib/comunidades/al-dia", "@/lib/sin-lanzar", "@/lib/utils"] },
    stubs: {
      react: { ...pintor.react, useId: () => "id", useCallback: (f: unknown) => f },
      sonner: {
        toast: {
          error: (texto: string, o?: { action?: Boton; duration?: number }) => avisos.push({ texto, boton: o?.action, dura: o?.duration }),
          success: () => undefined,
        },
      },
      ...stubs,
    },
    globales: { window: { location: { reload: () => { recargas += 1; } } } },
  });
  const Componente = modulo[exporta];
  assert.ok(Componente, `${archivo} ya no exporta ${exporta}`);
  return {
    pantalla: pintor.montar(Componente, props),
    avisos,
    dichos: () => avisos.map(({ texto, boton }) => ({ texto, ...(boton ? { boton: boton.label } : {}) })),
    recargas: () => recargas,
  };
}

const misPublicaciones = (accion: Accion) =>
  abrir("app/seller/listings/listing-actions.tsx", "ListingActions", { id: "p1", estatus: "pausado" }, {
    "@/app/(marketplace)/vender/actions": { toggleProductStatus: accion },
  });

test("Mis publicaciones: si se pierde la respuesta, lo dice y deja recargar", async () => {
  const { pantalla, avisos, dichos, recargas } = await misPublicaciones(cortada);
  await pantalla.tocar("Mostrar publicación");
  assert.ok(pantalla.botones().includes("Mostrar publicación"), "tiene que volver a como estaba");
  assert.deepEqual(dichos(), [conRecarga]);
  assert.ok((avisos[0]?.dura ?? 0) >= 10_000, "4 segundos no alcanzan para leerlo y tocar el boton");
  avisos[0]?.boton?.onClick();
  assert.equal(recargas(), 1);
});

test("Mis publicaciones: si la pagina es de una version anterior, lo dice y deja recargar", async () => {
  const { pantalla, dichos } = await misPublicaciones(deOtraVersion);
  await pantalla.tocar("Mostrar publicación");
  assert.deepEqual(dichos(), [conOtraVersion]);
});

test("Mis publicaciones: el motivo que da el servidor sale tal cual, sin boton", async () => {
  const motivo = "Activa Modo Vendedor para volver a mostrar tus publicaciones.";
  const { pantalla, dichos } = await misPublicaciones(async () => ({ error: motivo }));
  await pantalla.tocar("Mostrar publicación");
  assert.deepEqual(dichos(), [{ texto: motivo }]);
});

const AVISO = { id: "n1", tipo: "review", titulo: "Nueva reseña", mensaje: "", leida: false, created_at: null, data: {} };

async function notificaciones(una: Accion, todas: Accion, abre: string | null = null) {
  const cuenta: string[] = [];
  const abierta = await abrir("app/(marketplace)/notificaciones/notification-list.tsx", "NotificationList", { notifications: [AVISO] }, {
    "./actions": { markAsRead: una, markAllAsRead: todas },
    "next/navigation": { useRouter: () => ({ push: () => undefined }) },
    "@/lib/notificaciones/destino": { getNotificationHref: () => abre },
    "@/components/layout/notification-unread-provider": {
      useNotificationUnread: () => ({
        decrement: () => cuenta.push("-1"), decrementAll: () => cuenta.push("-todas"), increment: () => cuenta.push("+1"),
      }),
    },
  });
  return { ...abierta, cuenta };
}

// Tocar una notificacion lleva a otra pantalla, y ahi un aviso que pide
// recargar no se entiende. Repetirlo no hace dano: se dice que no se pudo.
for (const [caso, una] of [
  ["sin red", cortada],
  ["con el motivo del servidor", async () => ({ error: "No se pudo marcar como leída. Intenta de nuevo." })],
] as Array<[string, Accion]>) {
  test(`Notificaciones: si no se pudo marcar una, lo dice (${caso})`, async () => {
    const { pantalla, dichos, cuenta } = await notificaciones(una, cortada);
    const [, tarjeta] = pantalla.botones();
    await pantalla.tocar(String(tarjeta));
    assert.deepEqual(dichos(), [{ texto: "No se pudo marcar como leída. Intenta de nuevo." }]);
    assert.deepEqual(cuenta, ["-1", "+1"]);
    assert.ok(pantalla.botones().includes("Marcar todo como leído"), "tiene que seguir sin leer");
  });
}

test("Notificaciones: si la pagina es de una version anterior, repetir no sirve y deja recargar", async () => {
  const { pantalla, dichos } = await notificaciones(cortada, deOtraVersion);
  await pantalla.tocar("Marcar todo como leído");
  assert.deepEqual(dichos(), [conOtraVersion]);
});

// El boton recargaria la pantalla recien abierta, con lo que se este escribiendo en ella.
test("Notificaciones: con una version anterior, solo ofrece recargar si al tocarla no se abrio otra pantalla", async () => {
  for (const [abre, dicho] of [
    [null, conOtraVersion],
    ["/chat/c1", { texto: "No se pudo marcar como leída. Intenta de nuevo." }],
  ] as const) {
    const { pantalla, dichos } = await notificaciones(deOtraVersion, cortada, abre);
    const [, tarjeta] = pantalla.botones();
    await pantalla.tocar(String(tarjeta));
    assert.deepEqual(dichos(), [dicho], String(abre));
  }
});

test("Notificaciones: si no se pudieron marcar todas, lo dice", async () => {
  const { pantalla, dichos, cuenta } = await notificaciones(cortada, cortada);
  await pantalla.tocar("Marcar todo como leído");
  assert.deepEqual(dichos(), [{ texto: "No se pudieron marcar como leídas. Intenta de nuevo." }]);
  assert.deepEqual(cuenta, ["-todas", "+1"]);
});

test("Cancelar cita: si se pierde la respuesta, deja recargar", async () => {
  const { pantalla, dichos } = await abrir("components/appointments/cancel-appointment-button.tsx", "CancelAppointmentButton", { appointmentId: "c1" }, {
    "@/app/(marketplace)/citas/[id]/actions": { cancelAppointment: cortada },
  });
  await pantalla.tocar("Cancelar cita");
  const confirmar = pantalla.botones().find((nombre) => /^Sí/.test(nombre));
  await pantalla.tocar(String(confirmar));
  assert.deepEqual(dichos(), [conRecarga]);
});

test("Seguir una tienda: si se pierde la respuesta, deja recargar", async () => {
  const { pantalla, dichos } = await abrir("components/shared/follow-button.tsx", "FollowButton", { storeId: "v1", following: false }, {
    "@/app/actions": { toggleFollowStore: cortada },
    "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
  });
  const [seguir] = pantalla.arbol() ? [pantalla.arbol() as { props: { onClick: (e: object) => void } }] : [];
  seguir?.props.onClick({ preventDefault: () => undefined, stopPropagation: () => undefined });
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual(dichos(), [conRecarga]);
});

const comunidad = (acciones: Record<string, Accion>, estado: Record<string, unknown>) =>
  abrir("components/comunidades/join-button.tsx", "JoinButton", {
    communityId: "c1", nombre: "Vecinos", esPrivada: true,
    estado: { soy_miembro: false, mi_rol: null, solicitud_pendiente: false, miembros_count: 3, ...estado },
  }, {
    "@/app/(marketplace)/comunidades/actions": acciones,
    "@/components/ui/button": { Button: "button" },
  });

test("Entrar a una comunidad o cancelar la solicitud: si se pierde la respuesta, deja recargar", async () => {
  const entrar = await comunidad({ alternarMembresia: cortada }, { puedo_entrar: true });
  await entrar.pantalla.tocar("Volver a entrar");
  assert.deepEqual(entrar.dichos(), [conRecarga]);

  const cancelar = await comunidad({ cancelarSolicitudPropia: cortada }, { solicitud_pendiente: true });
  await cancelar.pantalla.tocar("Cancelar solicitud");
  assert.deepEqual(cancelar.dichos(), [conRecarga]);
});

// Cupones y tarjetas de lealtad: varios motivos del servidor tambien piden actualizar.
const CADUCO = "Este cupón ya no existe. Actualiza la página.";
const SIN_LEER = "No se pudo leer la respuesta. Actualiza la página.";
const TARJETA = "app/(marketplace)/tarjetas/[id]/acciones-tarjeta.tsx";
const CANJE = { id: "k1", codigo: "123456", expires_at: "2099-01-01T00:00:00Z", premio: "1 café" };

async function tarjeta(acciones: Record<string, Accion>, canjePendiente: object | null = null) {
  return abrir(TARJETA, "AccionesTarjeta", {
    membershipId: "m1", sellos: 5, meta: 5, premio: "1 café", activa: true, canjePendiente,
    wallet: { apple: false, google: true }, pases: [],
  }, {
    "../actions": acciones,
    "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
    "@capacitor/core": { Capacitor: { isNativePlatform: () => false } },
  });
}

for (const [caso, accion, texto] of [
  ["el servidor pide actualizar", async () => ({ error: SIN_LEER }), SIN_LEER],
  ["se pierde la respuesta", cortada, MENSAJE_SIN_RESPUESTA],
] as Array<[string, Accion, string]>) {
  test(`Tarjeta de lealtad: si ${caso}, deja actualizar y la pantalla sigue`, async () => {
    const canjear = await tarjeta({ iniciarCanje: accion });
    await canjear.pantalla.tocar("Canjear 1 café");
    assert.deepEqual(canjear.dichos(), [{ texto, boton: "Actualizar" }]);

    const cancelar = await tarjeta({ cancelarCanje: accion }, CANJE);
    await cancelar.pantalla.tocar("Cancelar canje");
    assert.deepEqual(cancelar.dichos(), [{ texto, boton: "Actualizar" }]);

    const unirse = await abrir("components/lealtad/unirme-boton.tsx", "UnirmeBoton", { programId: "p1" }, {
      "@/app/(marketplace)/tarjetas/actions": { inscribirse: accion },
      "next/navigation": { useRouter: () => ({ push: () => undefined }) },
    });
    await unirse.pantalla.tocar("Unirme");
    assert.deepEqual(unirse.dichos(), [{ texto, boton: "Actualizar" }]);
  });
}

test("Google Wallet: si el servidor pide actualizar, trae el boton; sin conexion se repite sin mas", async () => {
  const respuestas: Accion[] = [async () => ({ error: SIN_LEER }), cortada];
  const { pantalla, dichos } = await tarjeta({ enlaceGoogleWallet: () => respuestas.shift()!() });
  await pantalla.tocar("Añadir a Google Wallet");
  await pantalla.tocar("Añadir a Google Wallet");
  assert.deepEqual(dichos(), [{ texto: SIN_LEER, boton: "Actualizar" }, { texto: "Sin conexión. Inténtalo de nuevo." }]);
});

test("Cupones: si el cupon ya no existe, deja actualizar la lista", async () => {
  const caduco: Accion = async () => ({ error: CADUCO });
  const { pantalla, dichos } = await abrir("app/seller/cupones/coupon-actions.tsx", "CouponActions", { id: "c1", codigo: "PAN10", activo: true }, {
    "./actions": { toggleCoupon: caduco, deleteCoupon: caduco },
  });
  await pantalla.tocar("Desactivar");
  await pantalla.tocar("Eliminar");
  const [hoja] = buscarPorProp(pantalla.arbol(), "confirmar", "Eliminar");
  (hoja?.onConfirmar as () => void)();
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual(dichos(), [{ texto: CADUCO, boton: "Actualizar" }, { texto: CADUCO, boton: "Actualizar" }]);
});

test("Programa de lealtad: publicar, pausar o registrar un sello sin respuesta deja actualizar", async () => {
  const lealtad = (archivo: string, exporta: string, props: Record<string, unknown>, acciones: Record<string, Accion>) =>
    abrir(archivo, exporta, props, { "./actions": acciones, "next/navigation": { useRouter: () => ({ refresh: () => undefined }) } });
  const publicar = await lealtad("app/seller/lealtad/estado-programa.tsx", "EstadoPrograma", { status: "borrador" }, { cambiarEstadoPrograma: cortada });
  await publicar.pantalla.tocar("Publicar programa");
  assert.deepEqual(publicar.dichos(), [conRecarga]);

  const venta = { sale_id: "v1", created_at: "2026-12-01T18:00:00Z", error: null };
  const sello = await lealtad("app/seller/lealtad/ventas-sin-sello.tsx", "VentasSinSello", { ventas: [venta] }, { selloDesdeVenta: cortada });
  await sello.pantalla.tocar("Registrar sello");
  assert.deepEqual(sello.dichos(), [conRecarga]);
});

// El boton sale por lo que dice el texto: uno que hable de otra cosa no lo trae.
test("solo trae boton el aviso que pide recargar", () => {
  for (const texto of [
    MENSAJE_SIN_RESPUESTA, MENSAJE_OTRA_VERSION, CADUCO,
    "La cuenta cambió. Recarga antes de continuar.", "Tu sesión cambió a otra cuenta. No se borró nada: recarga la página.",
    "Los documentos cambiaron. Recarga y revisa las versiones actuales.", "No encontramos tu verificación. Recarga la pantalla e intenta de nuevo.",
  ]) assert.equal(pideActualizar(texto), true, texto);
  for (const texto of [
    "", "El precio cambió. Actualiza el producto y revisa el total antes de confirmar.",
    "VICINO se actualizó.", "Tu tarjeta se actualiza sola.", "No se pudo guardar. Intenta de nuevo.",
    "Tu recarga no se registró. Intenta de nuevo.", "La recarga de saldo ya no está disponible.",
  ]) assert.equal(pideActualizar(texto), false, texto);
});

// El boton de salir esta en la misma pantalla que el editor de publicaciones.
test("Salir de una comunidad: sin boton de recargar, que borraria lo que este escribiendo", async () => {
  const { pantalla, dichos } = await comunidad({ alternarMembresia: cortada }, { soy_miembro: true, mi_rol: "member" });
  const [dialogo] = buscarPorProp(pantalla.arbol(), "confirmar", "Salir");
  (dialogo?.onConfirmar as () => void)();
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual(dichos(), [{ texto: MENSAJE_SIN_RESPUESTA }]);
});

test("Solicitar unirse: sin boton de recargar, que borraria el mensaje escrito", async () => {
  const { pantalla, dichos } = await comunidad({ solicitarUnion: cortada }, {});
  await pantalla.tocar("Enviar solicitud");
  assert.deepEqual(dichos(), [{ texto: MENSAJE_SIN_RESPUESTA }]);
});
