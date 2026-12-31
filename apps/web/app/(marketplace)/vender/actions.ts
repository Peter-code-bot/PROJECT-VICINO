"use server";

import { z } from "zod";
import { redirect, RedirectType } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "@/lib/revalidate-session";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { esDeOtraCuenta, OTRA_CUENTA } from "@/lib/cuentas/otra-cuenta";
import { CATEGORIES, createProductSchema, normalizeCardCategories, updateProductSchema } from "@vicino/shared";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { traducirError } from "@/lib/errores/traducir";
import { cleanupRemovedMedia } from "@/lib/media/cleanup";
import { VIDEO_EXT_RE } from "@/lib/video-thumbnail";
import type { MediaAssetInsert } from "@vicino/shared";
import type { Database } from "@/types/database.types";
import { parseProductGallery, validateProductGallery } from "@/lib/media/validate-product-gallery";
import { cambiosAlEditar, leerEntradaUbicacion, ubicacionAlCrear, type UbicacionGuardada } from "@/lib/geo/escritura-ubicacion";
import { uuidDeInteraccion } from "@/lib/metricas/interacciones-controles";
import { avisoDeSuspension } from "@/lib/perfil/cuenta-en-revision";
import { guardarConUnidad, publicadaSinUnidad } from "@/lib/precio/guardar-con-unidad";
import { diasPorGuardar, guardarConDias, publicadaSinDias } from "./dias-al-guardar";
import { versionDePublicacion } from "./version-de-publicacion";

type CambiosDePublicacion = Database["public"]["Tables"]["products_services"]["Update"];

const RETORNO_PUBLICACION = "/perfil?tab=products";

/**
 * Lo que contestan publicar y guardar cuando no abren la ficha. `guardada`: la publicación sí quedó; con `error`, falta
 * terminarla, y sin él, la persona ya había salido del formulario. `cambio`: no se guardó porque cambió por otro lado.
 */
type AvisoAlGuardar = { error?: string; guardada?: true; cambio?: true };

const CAMBIO: AvisoAlGuardar = {
  error: "Esta publicación cambió después de que abriste este formulario, quizá en otra pestaña o teléfono. Para dejar lo que ves aquí, vuelve a tocar «Guardar». Para ver cómo quedó, toca «Actualizar»: se borra lo que cambiaste aquí.",
  cambio: true,
};

/** Sin sesión manda a entrar, salvo a quien ya salió del formulario. */
function sinSesion(regreso: string, formData: FormData): AvisoAlGuardar {
  if (formData.get("sin_abrir") === "1") return { error: "Tu sesión se cerró. Entra otra vez." };
  redirect(loginPara(regreso));
}

/** Abre la ficha en lugar del formulario. Quien ya salió manda `sin_abrir` y se queda donde está. */
function abrirFicha(ficha: string, formData: FormData): AvisoAlGuardar {
  if (formData.get("sin_abrir") === "1") return { guardada: true };
  redirect(ficha, RedirectType.replace);
}

/** La publicación ya quedó guardada y sus categorías no: basta repetir, o hay que elegir otra. */
type CategoriasPendientes = "sin guardar" | "no disponible";

interface CategoriasDePublicacion {
  productId: string;
  categories: ReadonlyArray<{ slug: string; is_primary: boolean }>;
  mode: "create" | "update";
}

// Dual-write helper for the product_categories pivot while the database does
// not have cambiar_categorias_de_publicacion yet.
//
// MP#08 #5c-2: now writes N rows (1..3) with an explicit is_primary flag
// per row. The previous single-row signature shipped in 1b (d95f1a5) is
// replaced; the helper deletes all rows for the product and re-inserts
// the new set in two phases (primary first, then secondaries) so the
// partial unique index from 5c-1 validates against an empty state first.
//
// Failures (RLS, network, supabase outage, orphan slug) are captured to
// Sentry and returned. The listing itself is already saved, and
// products_services.categoria TEXT (mirror of the primary slug) is still
// there during coexistence (drop is #4 future).
async function escribirCategoriasAMano(
  supabase: Awaited<ReturnType<typeof createClient>>,
  { productId, categories, mode }: CategoriasDePublicacion,
): Promise<CategoriasPendientes | null> {
  if (mode === "update") {
    const { error: deleteErr } = await supabase
      .from("product_categories")
      .delete()
      .eq("product_id", productId);
    if (deleteErr) {
      Sentry.captureException(deleteErr, {
        tags: { action: "syncProductCategories", step: "delete" },
        contexts: {
          product: { id: productId },
          supabase: { code: deleteErr.code },
        },
      });
      return "sin guardar";
    }
  }

  if (categories.length === 0) return null;

  // Batch lookup: 1 query resolves N slugs to ids. Normalized to lowercase
  // (mirror of the 1b fc846a3 mitigation) even though the zod validator
  // already rejects non-canonical slugs.
  const slugsLower = categories.map((c) => c.slug.toLowerCase());
  const { data: catRows, error: lookupErr } = await supabase
    .from("categories")
    .select("id, slug")
    .in("slug", slugsLower);

  if (lookupErr) {
    Sentry.captureException(lookupErr, {
      tags: { action: "syncProductCategories", step: "category_slug_lookup" },
      contexts: {
        product: { id: productId },
        category: { slugs: slugsLower.join(",") },
        supabase: { code: lookupErr.code },
      },
    });
    return "sin guardar";
  }

  const slugToId = new Map<string, string>(
    (catRows ?? []).map((r) => [r.slug as string, r.id as string]),
  );

  // Detect orphan slugs (validator would have caught them at parse time,
  // so this is defense in depth for alternative write paths).
  const orphans = slugsLower.filter((s) => !slugToId.has(s));
  if (orphans.length > 0) {
    Sentry.captureMessage(
      `product_categories sync miss: ${orphans.length} slug(s) not in categories: ${orphans.join(",")}`,
      {
        level: "warning",
        tags: { action: "syncProductCategories", step: "category_slug_lookup_miss" },
        contexts: { product: { id: productId } },
      },
    );
  }

  // Order matters: insert the primary first so the partial unique index
  // (5c-1 idx_product_categories_one_primary WHERE is_primary = true)
  // validates against an empty state. Then the secondaries (is_primary=false)
  // do not touch the partial index.
  const rows = categories
    .map((c) => {
      const id = slugToId.get(c.slug.toLowerCase());
      return id
        ? { product_id: productId, categoria_id: id, is_primary: c.is_primary }
        : null;
    })
    .filter((r): r is { product_id: string; categoria_id: string; is_primary: boolean } => r !== null)
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary));

  if (rows.length === 0) return "no disponible";

  const { error: insertErr } = await supabase
    .from("product_categories")
    .insert(rows);
  if (insertErr) {
    Sentry.captureException(insertErr, {
      tags: { action: "syncProductCategories", step: "insert", mode },
      contexts: {
        product: { id: productId },
        category: { count: rows.length },
        supabase: { code: insertErr.code },
      },
    });
    return "sin guardar";
  }
  return orphans.length > 0 ? "no disponible" : null;
}

/**
 * Deja las categorías de una publicación ya guardada: la lista completa, con la principal primero. La base las cambia
 * de una vez: queda la lista nueva entera o se queda la que había.
 */
async function syncProductCategoriesForProduct(
  supabase: Awaited<ReturnType<typeof createClient>>,
  args: CategoriasDePublicacion,
): Promise<CategoriasPendientes | null> {
  const { productId, categories, mode } = args;
  const principalPrimero = [...categories].sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
  const { error } = await supabase.rpc("cambiar_categorias_de_publicacion", {
    p_publicacion: productId,
    p_categorias: principalPrimero.map((c) => c.slug.toLowerCase()),
  });
  if (!error) return null;
  // La base todavía no tiene la función.
  if (error.code === "PGRST202") return escribirCategoriasAMano(supabase, args);
  Sentry.captureException(error, {
    tags: { action: "syncProductCategories", step: "rpc", mode },
    contexts: { product: { id: productId }, supabase: { code: error.code } },
  });
  return error.hint === "categoria_no_disponible" ? "no disponible" : "sin guardar";
}

const SIN_CATEGORIAS = {
  publicar: {
    "sin guardar": "Tu publicación ya salió, pero faltó guardar sus categorías. Vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
    "no disponible": "Tu publicación ya salió, pero una de sus categorías ya no está disponible. Elige otra y vuelve a tocar «Publicar»: no saldrá repetida.",
  },
  guardar: {
    "sin guardar": "Se guardó todo menos las categorías. Vuelve a tocar «Guardar» para terminar.",
    "no disponible": "Se guardó todo menos las categorías: una ya no está disponible. Elige otra y vuelve a tocar «Guardar».",
  },
} as const;

/**
 * Lo que se contesta cuando la publicación quedó guardada y sus categorías no. `guardada` le dice al formulario que se
 * quede abierto sin quitar las fotos que subió: otro toque la termina, y no sale repetida.
 *
 * Solo se le contesta así a un formulario que manda `termina_lo_que_falte`. Uno cargado antes de que existiera
 * entiende cualquier error como que no se guardó nada: ese sigue a la ficha, y lo que faltó queda en Sentry.
 */
function publicadaSinCategorias(falta: CategoriasPendientes | null, formData: FormData): AvisoAlGuardar | null {
  if (!falta || formData.get("termina_lo_que_falte") !== "1") return null;
  // Solo el alta manda `publicacion_id`, también en el toque que la termina.
  const alTocar = formData.has("publicacion_id") ? "publicar" : "guardar";
  return { error: SIN_CATEGORIAS[alTocar][falta], guardada: true };
}

// Helper to extract the primary slug from a categories array. The zod
// validator guarantees exactly one primary exists when the array is non-
// empty, so this returns the slug or null (for safety, never throws).
function primarySlug(
  categories: ReadonlyArray<{ slug: string; is_primary: boolean }>,
): string | null {
  return categories.find((c) => c.is_primary)?.slug ?? null;
}

// Copia la galería a media_assets, a la par de galeria_imagenes (MP#07 #7-5b).
// La base la escribe de una vez desde lo que ya quedó guardado: o queda entera,
// o se queda la que había. Un fallo aquí NO detiene a quien llama: la ficha lee
// galeria_imagenes, que ya se guardó, y el error se apunta en Sentry.
//
// Mientras la base no tenga copiar_galeria_de_publicacion, se escribe a mano en
// dos pasos; ahí, si falla el segundo, la copia de esa publicación queda vacía
// hasta que se vuelva a guardar.
async function syncMediaAssetsForProduct(
  supabase: Awaited<ReturnType<typeof createClient>>,
  args: {
    productId: string;
    ownerType: "producto" | "servicio";
    galeria: string[];
    mode: "create" | "update";
  },
): Promise<void> {
  const { productId, ownerType, galeria, mode } = args;

  const { error: rpcErr } = await supabase.rpc("copiar_galeria_de_publicacion", { p_publicacion: productId });
  if (!rpcErr) return;
  if (rpcErr.code !== "PGRST202") {
    Sentry.captureException(rpcErr, {
      tags: { action: "syncMediaAssets", step: "rpc", mode },
      contexts: { product: { id: productId }, supabase: { code: rpcErr.code } },
    });
    return;
  }

  if (mode === "update") {
    const { error: deleteErr } = await supabase
      .from("media_assets")
      .delete()
      .eq("owner_id", productId)
      .in("owner_type", ["producto", "servicio"]);
    if (deleteErr) {
      Sentry.captureException(deleteErr, {
        tags: { action: "syncMediaAssets", step: "delete" },
        contexts: {
          product: { id: productId },
          supabase: { code: deleteErr.code },
        },
      });
      return;
    }
  }

  if (galeria.length === 0) return;

  const rows: MediaAssetInsert[] = galeria.map((url, idx) => ({
    owner_type: ownerType,
    owner_id: productId,
    type: VIDEO_EXT_RE.test(url) ? "video" : "image",
    url_original: url,
    order_index: idx,
  }));

  const { error: insertErr } = await supabase.from("media_assets").insert(rows);
  if (insertErr) {
    Sentry.captureException(insertErr, {
      tags: { action: "syncMediaAssets", step: "insert", mode },
      contexts: {
        product: { id: productId },
        supabase: { code: insertErr.code },
      },
    });
  }
}

export async function createProduct(formData: FormData): Promise<AvisoAlGuardar | undefined> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return sinSesion("/vender", formData);
  if (esDeOtraCuenta(formData, user.id)) return { error: OTRA_CUENTA };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  // Validate
  const estadoRaw = (formData.get("estado") as string) || "";
  const colorRaw = (formData.get("color") as string) || "";

  // MP#08 #5c-2: categories llega como JSON.stringify de Array<{slug, is_primary}>
  // (mirror del patron de galeria_imagenes). El zod valida shape + max 3 +
  // exactly-1-primary + no duplicados. JSON.parse failures degradan a array
  // vacio para que el validator devuelva un error claro en vez de crashear.
  const categoriesRaw = formData.get("categories") as string | null;
  let categoriesParsed: unknown = [];
  try {
    if (categoriesRaw) categoriesParsed = JSON.parse(categoriesRaw);
  } catch {
    categoriesParsed = [];
  }

  // 4c-1: modo_precio decide si el listing lleva precio. En "cotizacion" y
  // "reservacion" el precio viaja como null y el zod rechaza que venga con
  // valor; en "precio" el zod exige que no sea null.
  const modoPrecioRaw = (formData.get("modo_precio") as string) || "precio";
  const precioRaw = formData.get("precio");

  const raw = {
    titulo: formData.get("titulo") as string,
    descripcion: formData.get("descripcion") ?? undefined,
    precio: modoPrecioRaw === "precio" && precioRaw !== null && precioRaw !== ""
      ? Number(precioRaw)
      : null,
    modo_precio: modoPrecioRaw,
    unidad_precio: formData.get("unidad_precio") || null,
    tipo: formData.get("tipo") as string,
    categories: categoriesParsed,
    ubicacion: (formData.get("ubicacion") as string) || undefined,
    tipo_entrega: (formData.get("tipo_entrega") as string) || "pickup",
    estado: estadoRaw === "" ? null : estadoRaw,
    color: colorRaw.trim() === "" ? null : colorRaw,
  };

  const result = createProductSchema.safeParse(raw);
  if (!result.success) {
    return { error: result.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // MP#08 #4 Fase 1C (D1C-A Camino X): ultima escritura del espejo categoria
  // TEXT. La columna sigue NOT NULL en el DDL (20260320000004) y no la
  // dropeamos hasta Fase 2, asi que CREATE la sigue enviando una vez (queda
  // "viva pero congelada" -- el UPDATE ya no la actualiza, ver L504+). La
  // primary canonical en runtime es el pivote product_categories vivo, no
  // este TEXT. primaryCategoria tambien alimenta el redirect (L348).
  const primaryCategoria = primarySlug(result.data.categories);
  if (!primaryCategoria) {
    return { error: "No se pudo determinar la categoría principal" };
  }

  // Las publicaciones nuevas requieren un punto y empiezan como aproximadas.
  // La etiqueta sale de la validada por el esquema (sin coordenadas) y pasa
  // por la misma comprobacion que al editar.
  const entradaUbicacion = leerEntradaUbicacion(formData);
  if (!entradaUbicacion.ok) return { error: entradaUbicacion.error };
  const ubicacionNueva = ubicacionAlCrear({ ...entradaUbicacion.valor, etiqueta: result.data.ubicacion ?? null });
  if (!ubicacionNueva.ok) return { error: ubicacionNueva.error };

  const allowAppointments = formData.get("allow_appointments") === "true";
  // Sin precio no hay nada que negociar: los modos cotizacion/reservacion
  // fuerzan precio_negociable a false aunque el form mande otra cosa.
  const precioNegociable =
    result.data.modo_precio === "precio" &&
    formData.get("precio_negociable") === "true";
  const appointmentStartTime = (formData.get("appointment_start_time") as string) || "09:00";
  const appointmentEndTime = (formData.get("appointment_end_time") as string) || "18:00";
  const appointmentDurationMinutes = formData.get("appointment_duration_minutes") ? Number(formData.get("appointment_duration_minutes")) : 60;
  const dias = diasPorGuardar(formData);
  if ("error" in dias) return dias;

  let galeriaImagenes: string[] = [];
  try {
    galeriaImagenes = parseProductGallery(formData.get("galeria_imagenes"));
    await validateProductGallery({ urls: galeriaImagenes, ownerId: user.id, baseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "" });
  } catch (err) {
    Sentry.captureException(err, {
      tags: { action: "createProduct", step: "validate_gallery" },
      contexts: { user: { id: user.id } },
    });
    return { error: "No pudimos validar las fotos o videos. Revisa los archivos e inténtalo de nuevo." };
  }
  const imagenPrincipal = galeriaImagenes[0] ?? null;
  const publicacionId = z.uuid().safeParse(formData.get("publicacion_id")).data;

  const unidadElegida = result.data.modo_precio === "precio" ? result.data.unidad_precio : null;
  const { data, error, faltanDias, faltaUnidad } = await guardarConDias(dias.columna, (columna) =>
    guardarConUnidad(unidadElegida ? { unidad_precio: unidadElegida } : {}, (unidad) => supabase
    .from("products_services")
    .insert({
      ...unidad,
      ...(publicacionId ? { id: publicacionId } : {}),
      creador_id: user.id,
      titulo: result.data.titulo,
      descripcion: result.data.descripcion,
      precio: result.data.precio ?? null,
      modo_precio: result.data.modo_precio,
      tipo: result.data.tipo,
      categoria: primaryCategoria,
      ubicacion: ubicacionNueva.valor.ubicacion,
      tipo_entrega: result.data.tipo_entrega,
      estatus: "disponible",
      // Physical condition only applies to productos; servicios stay null.
      ...(result.data.tipo === "producto" && result.data.estado
        ? { estado: result.data.estado }
        : {}),
      // Color free-text, only relevant for productos; servicios stay null.
      ...(result.data.tipo === "producto" && result.data.color
        ? { color: result.data.color }
        : {}),
      imagen_principal: imagenPrincipal,
      galeria_imagenes: galeriaImagenes.length > 0 ? galeriaImagenes : [],
      // null y no omitida: la columna tiene DEFAULT 5, un radio que nadie eligio.
      delivery_radius_km: null,
      precio_negociable: precioNegociable,
      allow_appointments: allowAppointments,
      appointment_start_time: allowAppointments ? appointmentStartTime : null,
      appointment_end_time: allowAppointments ? appointmentEndTime : null,
      appointment_duration_minutes: allowAppointments ? appointmentDurationMinutes : null,
      ...columna,
      // El punto publico exacto y la revision los deriva la base de estos dos.
      ubicacion_geo: ubicacionNueva.valor.ubicacion_geo,
      ubicacion_precision: ubicacionNueva.valor.ubicacion_precision,
    })
    .select("id, slug, categoria")
    .single()));

  if (error) {
    // El formulario repite el id en cada intento: si ya existe, el anterior se
    // guardo y solo se perdio la respuesta. Se le aplica lo que trae este, y
    // updateProductFull comprueba que la publicacion sea de quien publica.
    if (publicacionId && error.code === "23505" && error.message.includes("products_services_pkey")) {
      // El tipo no cambia despues de publicar: ni updateProductFull lo escribe ni
      // la base lo permite. Sin esto quedaba un producto en una categoria de servicios.
      const { data: guardada } = await supabase
        .from("products_services")
        .select("tipo, estatus, galeria_imagenes")
        .eq("id", publicacionId)
        .eq("creador_id", user.id)
        .maybeSingle();
      if (guardada && guardada.tipo !== result.data.tipo) {
        return {
          error: `Tu publicación ya salió como ${guardada.tipo} y el tipo no se puede cambiar. Si la querías de otro tipo, elimínala en tu perfil y vuelve a entrar a «Vender».`,
        };
      }
      // Un formulario recuperado no trae todo lo del primer envio: lo que falta no es que se haya quitado.
      if (formData.get("recuperado") === "1") {
        if (!guardada) return { error: "No pudimos revisar si ya se había publicado. Inténtalo de nuevo." };
        if (guardada.estatus === "eliminado") {
          return { error: "Esa publicación ya había salido y la eliminaste. Para publicarla otra vez, toca «Empezar de nuevo»." };
        }
        // Si volvio a poner fotos, quedan esas: las mismas suben con otra direccion y sumarlas las repetiria.
        if (galeriaImagenes.length === 0) formData.set("galeria_imagenes", JSON.stringify(guardada.galeria_imagenes ?? []));
        for (const campo of ["estado", "color"]) if (!formData.get(campo)) formData.delete(campo);
        if (formData.get("precio_negociable") !== "true") formData.delete("precio_negociable");
        // Nace con los siete dias encendidos: eso no dice que los haya elegido.
        if (dias.columna.appointment_days === null) formData.delete("appointment_days");
        if (formData.get("allow_appointments") !== "true") {
          for (const campo of ["allow_appointments", "appointment_start_time", "appointment_end_time", "appointment_duration_minutes"]) formData.delete(campo);
        }
      }
      return updateProductFull(publicacionId, formData);
    }
    // 22023 con detalle «foto» es fotos_del_almacen_propio: no deberia pasar, y sigue abajo para que avise.
    // 22023 es la cobertura de operacion: el trigger
    // exigir_cobertura_products_services rechaza una ubicacion fuera de la
    // zona donde VICINO opera. Se nombra aqui para que no caiga en el
    // `error.message` crudo de abajo, que es la misma leccion del 42501 de
    // modo_precio: un mensaje del motor no le dice nada a quien publica.
    if (error.code === "22023" && error.details !== "foto") {
      return {
        error:
          "Esa ubicación está fuera de la zona donde VICINO opera. Mueve el punto del mapa a una dirección dentro de la zona.",
      };
    }
    // Sin `details`: en un 23502/23514 Postgres pone ahi la fila entera
    // ("Failing row contains (...)"), con ubicacion_geo y el punto exacto.
    Sentry.captureException(error, {
      tags: { action: "createProduct" },
      contexts: { supabase: { code: error.code } },
    });
    return { error: (await avisoDeSuspension(supabase, user.id, error)) ?? "No se pudo publicar. Inténtalo de nuevo." };
  }

  // 5b dual-write to media_assets (best-effort; failures captured to Sentry
  // do not abort the create flow because galeria_imagenes is already saved
  // and render reads from it during coexistence).
  await syncMediaAssetsForProduct(supabase, {
    productId: data.id,
    ownerType: result.data.tipo === "servicio" ? "servicio" : "producto",
    galeria: galeriaImagenes,
    mode: "create",
  });

  // MP#08 #5c-2 dual-write to product_categories: N rows (1..3) with the
  // is_primary flag. categoria TEXT is already saved as a mirror of the
  // primary slug and is the canonical URL source during coexistence
  // (categoria TEXT drop is #4 future). Si no quedan, se dice al final.
  const faltanCategorias = await syncProductCategoriesForProduct(supabase, {
    productId: data.id,
    categories: result.data.categories,
    mode: "create",
  });

  // El alta de vendedor termina AQUI, al publicar.
  //
  // Publicar es lo unico que hace aparecer a alguien en el feed —el RPC filtra
  // por ubicacion_geo de cada publicacion— asi que es el paso que de verdad
  // cierra el alta, y por eso es el boton principal de la ultima pantalla del
  // asistente.
  //
  // Va ANTES del redirect a proposito: redirect() lanza una excepcion de Next,
  // asi que cualquier cosa despues de esa linea no se ejecuta nunca.
  //
  // Y su fallo no puede tumbar una publicacion que ya esta guardada: el
  // marcador es una comodidad, la publicacion es el trabajo.
  try {
    // Sin p_paso: el DEFAULT NULL de la funcion es exactamente "ya no hay
    // paso pendiente", que es lo que significa publicar.
    await supabase.rpc("avanzar_alta_vendedor", {});
  } catch (e) {
    console.warn("[alta] no se pudo cerrar el alta de vendedor:", e);
  }

  // La publicacion nueva tiene que aparecer en el perfil y en el inicio del
  // propio vendedor sin esperar los 30 s de la memoria de sesion: el
  // envoltorio de revalidatePath cambia la revision que observa el layout y
  // vacia esa memoria, ademas de purgar la cache del router.
  await revalidatePath("/perfil");
  await revalidatePath("/");

  await revalidatePath("/seller/listings");

  const sesionInteracciones = formData.get("sesion_interacciones");
  if (typeof sesionInteracciones === "string" && uuidDeInteraccion.test(sesionInteracciones)) {
    after(async () => {
      const signal = AbortSignal.timeout(4_000);
      const permiso = await supabase.rpc("puede_capturar_interacciones_panel").abortSignal(signal);
      if (permiso.error || permiso.data !== true) return;
      await supabase.rpc("registrar_interaccion_panel", {
        p_evento: "publicar:publicacion_creada",
        p_sesion_id: sesionInteracciones,
        p_evento_id: data.id,
        p_publicacion_id: data.id,
      }).abortSignal(signal);
    });
  }

  const sinTerminar = publicadaSinCategorias(faltanCategorias, formData)
    ?? publicadaSinDias(faltanDias, formData)
    ?? publicadaSinUnidad(faltaUnidad, formData);
  if (sinTerminar) return sinTerminar;

  // Sustituye el formulario completado; la ficha conserva un regreso explícito al perfil.
  // `nueva` abre ahí el aviso de recién publicada (AvisoRecienPublicada).
  return abrirFicha(`/${primaryCategoria}/${data.slug}?from=publication&nueva=1`, formData);
}

export async function updateProductFull(
  id: string,
  formData: FormData,
): Promise<AvisoAlGuardar | undefined> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return sinSesion(`/vender/${id}/editar`, formData);

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  // Trust legacy media only when it is already attached to this owner's row.
  const leerGuardada = () => supabase
    .from("products_services")
    .select(`tipo, categoria, updated_at, titulo, descripcion, precio, modo_precio, ubicacion, tipo_entrega, estado, color, precio_negociable,
      allow_appointments, appointment_start_time, appointment_end_time, appointment_duration_minutes, galeria_imagenes,
      product_categories(is_primary, categories(slug, nombre))`)
    .eq("id", id).eq("creador_id", user.id).neq("estatus", "eliminado").single();
  const { data: existingProduct, error: existingError } = await leerGuardada();
  if (existingError || !existingProduct) return { error: "No se encontró la publicación." };
  // La que tenía al abrir el formulario. Sin ella se guarda sin comparar: ya se le avisó, o el cambio puede ser suyo.
  const version = formData.get("version") || null;
  if (version !== null && version !== versionDePublicacion(existingProduct)) return CAMBIO;
  const existingGallery = (existingProduct.galeria_imagenes ?? []).filter((url): url is string => typeof url === "string");

  // Validate base fields via the partial schema. `tipo` is intentionally
  // omitted — it is immutable once a listing is published (changing it
  // would break appointments / sale_confirmations semantics).
  const raw: Record<string, unknown> = {};
  const titulo = formData.get("titulo");
  const descripcion = formData.get("descripcion");
  const precio = formData.get("precio");
  const categoriesRaw = formData.get("categories");
  const ubicacion = formData.get("ubicacion");
  const tipoEntrega = formData.get("tipo_entrega");
  const estadoField = formData.get("estado");
  const colorField = formData.get("color");
  if (typeof titulo === "string" && titulo.length > 0) raw.titulo = titulo;
  // Ausente conserva el valor; una cadena vacía lo borra expresamente.
  if (typeof descripcion === "string") raw.descripcion = descripcion;
  // 4c-1: el modo manda sobre el precio. En "cotizacion"/"reservacion" se
  // escribe null explicito (limpia el precio viejo si el seller cambio de
  // modo); solo en "precio" se toma el valor del input.
  const modoPrecioField = formData.get("modo_precio");
  const modoPrecio =
    typeof modoPrecioField === "string" && modoPrecioField.length > 0
      ? modoPrecioField
      : "precio";
  raw.modo_precio = modoPrecio;
  if (modoPrecio === "precio") {
    if (precio !== null && precio !== "") raw.precio = Number(precio);
  } else {
    raw.precio = null;
  }
  // Vacía, o sin precio, se quita. Un formulario que no la trae no la conoce: se queda la que haya.
  if (formData.has("unidad_precio")) raw.unidad_precio = (modoPrecio === "precio" && formData.get("unidad_precio")) || null;
  // MP#08 #5c-2: categories llega como JSON string. Solo se valida cuando
  // viene presente (tri-state coherente con el resto de updateProductFull:
  // ausente == no tocar, presente == reemplazar). El zod .partial() hereda
  // el shape array + min(1) + max(3) + refines; si el JSON es invalido o
  // viola los refines el validator regresa el error sin tocar la DB.
  if (typeof categoriesRaw === "string" && categoriesRaw.length > 0) {
    try {
      raw.categories = JSON.parse(categoriesRaw);
    } catch {
      raw.categories = [];
    }
  }
  if (typeof ubicacion === "string" && ubicacion.length > 0) raw.ubicacion = ubicacion;
  if (typeof tipoEntrega === "string" && tipoEntrega.length > 0) raw.tipo_entrega = tipoEntrega;
  // estado is only present in the form when tipoSeleccionado === "producto";
  // servicios never render the select. If the field arrives we validate it
  // and rely on the DB CHECK constraint as the last line of defense.
  if (typeof estadoField === "string") {
    raw.estado = estadoField === "" ? null : estadoField;
  }
  // color is also only rendered for productos in the form. Tri-state: if
  // the field is present we send the trimmed value (empty -> null via
  // validator). If absent (servicio path), do not touch the column.
  if (typeof colorField === "string") {
    raw.color = colorField.trim() === "" ? null : colorField;
  }

  const parsed = updateProductSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Las categorías históricas se pueden conservar; las nuevas deben ser
  // compatibles con el tipo guardado, que no puede cambiar al editar.
  if (parsed.data.categories !== undefined) {
    const pivot = existingProduct.product_categories;
    const anteriores = normalizeCardCategories(pivot).map((category) => category.slug);
    // El espejo TEXT solo puede acreditar una categoría si no hay pivote.
    if ((pivot == null || (Array.isArray(pivot) && pivot.length === 0)) && existingProduct.categoria) {
      anteriores.push(existingProduct.categoria);
    }
    for (const elegida of parsed.data.categories) {
      if (anteriores.includes(elegida.slug)) continue;
      const categoria = CATEGORIES.find((c) => c.slug === elegida.slug);
      if (!categoria) continue;
      const otrosServiciosVisible = !CATEGORIES.find((c) => c.slug === "otros-servicios")?.hidden_in_form;
      const tipoCategoria = categoria.slug === "otros" && otrosServiciosVisible ? "producto" : categoria.type;
      if (tipoCategoria !== "otro" && tipoCategoria !== existingProduct.tipo) {
        return { error: `"${categoria.name}" es una categoría de ${tipoCategoria}. Elige otra categoría.` };
      }
    }
  }

  // Extra fields outside the partial schema. Handled manually. La ubicacion
  // (punto, etiqueta, radio y precision) se decide entera en cambiosAlEditar.
  const lecturaUbicacion = leerEntradaUbicacion(formData);
  if (!lecturaUbicacion.ok) return { error: lecturaUbicacion.error };

  const allowAppointments = formData.has("allow_appointments")
    ? formData.get("allow_appointments") === "true"
    : null;
  const precioNegociable = formData.has("precio_negociable")
    ? formData.get("precio_negociable") === "true"
    : null;
  const apptStart = formData.get("appointment_start_time");
  const apptEnd = formData.get("appointment_end_time");
  const apptDurationRaw = formData.get("appointment_duration_minutes");
  const apptDuration = apptDurationRaw ? Number(apptDurationRaw) : null;
  const dias = diasPorGuardar(formData);
  if ("error" in dias) return dias;

  // ASIMETRIA INTENCIONAL: galeria_imagenes ALWAYS writes (empty array == remove
  // all photos; never confused with "leave alone"). Every other field follows
  // the skip-when-undefined rule above. imagen_principal is derived from
  // galeria[0] ?? null — same pattern as components/product/product-gallery.tsx:135.
  let galeriaImagenes: string[] = [];
  try {
    galeriaImagenes = parseProductGallery(formData.get("galeria_imagenes"));
    await validateProductGallery({ urls: galeriaImagenes, ownerId: user.id, existing: existingGallery, baseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "" });
  } catch (err) {
    Sentry.captureException(err, {
      tags: { action: "updateProductFull", step: "validate_gallery" },
      contexts: { product: { id }, user: { id: user.id } },
    });
    return { error: "No pudimos validar las fotos o videos. Revisa los archivos e inténtalo de nuevo." };
  }

  // Derive deletions from the row, never from client-supplied arbitrary URLs.
  const removedUrls = existingGallery.filter(url => !galeriaImagenes.includes(url));

  // Build UPDATE object — galeria_imagenes + imagen_principal ALWAYS in,
  // everything else only when explicitly provided (no-NULL-overwrite).
  const updateObj: CambiosDePublicacion = {
    galeria_imagenes: galeriaImagenes,
    imagen_principal: galeriaImagenes[0] ?? null,
  };

  // Reset gallery_sizes (custom layout saved via ProductGallery's mini-edit
  // "Editar diseño") when the gallery composition changes. Removing a photo
  // shifts the index of every subsequent surviving photo, so the saved sizes
  // array stops aligning with galeria_imagenes — the visible layout becomes
  // garbled. Nulling forces the gallery to fall back to defaultSizes
  // (ProductGallery.tsx:76-79). Consistent with C2: imagen_principal is also
  // recalculated when the gallery changes.
  //
  // We deliberately do NOT reset on pure additions (no removals): new photos
  // at the end inherit defaultSize via the `sizes[i] ?? defaultSize` fallback
  // in ProductGallery:145, while existing photos keep their custom layout.
  if (removedUrls.length > 0) {
    updateObj.gallery_sizes = null;
  }

  if (parsed.data.titulo !== undefined) updateObj.titulo = parsed.data.titulo;
  if (parsed.data.descripcion !== undefined) updateObj.descripcion = parsed.data.descripcion;
  if (parsed.data.precio !== undefined) updateObj.precio = parsed.data.precio;
  if (parsed.data.modo_precio !== undefined) updateObj.modo_precio = parsed.data.modo_precio;
  // MP#08 #4 Fase 1C: writer-stop del espejo TEXT. El UPDATE ya no escribe
  // categoria TEXT -- la columna queda congelada al valor del INSERT (Camino
  // X, D1C-A). Si el seller cambia la primary, products_services.categoria
  // queda stale a proposito; la primary canonical es el pivote actualizado
  // por syncProductCategoriesForProduct (L606+). La columna se DROPea en
  // Fase 2. Bloque updateObj.categoria removido aqui.
  if (parsed.data.tipo_entrega !== undefined) updateObj.tipo_entrega = parsed.data.tipo_entrega;
  if (parsed.data.estado !== undefined) {
    updateObj.estado = parsed.data.estado;
  }
  // color allows null on update (the seller can clear the field) so the
  // COLOR slot in SpecRow disappears. The form only sends `color` when the
  // input is rendered (productos); for servicios the field is absent and
  // parsed.data.color stays undefined here, leaving the DB value untouched.
  if (parsed.data.color !== undefined) {
    updateObj.color = parsed.data.color;
  }

  // Sin precio no hay nada que negociar: cotizacion/reservacion apagan el flag
  // aunque el form lo mande en true (o no lo mande).
  if (modoPrecio !== "precio") {
    updateObj.precio_negociable = false;
  } else if (precioNegociable !== null) {
    updateObj.precio_negociable = precioNegociable;
  }
  if (allowAppointments !== null) {
    updateObj.allow_appointments = allowAppointments;
    if (allowAppointments) {
      if (typeof apptStart === "string" && apptStart.length > 0) {
        updateObj.appointment_start_time = apptStart;
      }
      if (typeof apptEnd === "string" && apptEnd.length > 0) {
        updateObj.appointment_end_time = apptEnd;
      }
      if (apptDuration !== null && !Number.isNaN(apptDuration)) {
        updateObj.appointment_duration_minutes = apptDuration;
      }
    } else {
      // Turning appointments off: clear the slot fields explicitly.
      updateObj.appointment_start_time = null;
      updateObj.appointment_end_time = null;
      updateObj.appointment_duration_minutes = null;
    }
  }

  // GEO-PUB-EXACT: editar precio o fotos ("conservar") no escribe nada de la
  // ubicacion, ni dispara el trigger de cobertura. Un formulario anterior al
  // cambio no manda la accion: se compara con el punto guardado para saber si
  // movio el pin, y si lo movio queda aproximada.
  const entradaEdicion = { ...lecturaUbicacion.valor, etiqueta: parsed.data.ubicacion ?? null };
  let ubicacionGuardada: UbicacionGuardada | null = null;
  if (entradaEdicion.accion === null && entradaEdicion.punto && !entradaEdicion.quitarHeredado) {
    const { data: guardada } = await supabase.rpc("get_product_location", { p_product_id: id });
    const fila = Array.isArray(guardada) ? guardada[0] : guardada;
    ubicacionGuardada = fila ? { lat: fila.lat ?? null, lng: fila.lng ?? null } : null;
  }
  const cambiosUbicacion = cambiosAlEditar(entradaEdicion, ubicacionGuardada);
  if (!cambiosUbicacion.ok) return { error: cambiosUbicacion.error };
  Object.assign(updateObj, cambiosUbicacion.valor);

  // C1 ORDER OF OPERATIONS: subir fotos en el cliente ya ocurrio antes de
  // llamar este action. Aqui solo confirmamos el UPDATE. Si falla o devuelve
  // 0 filas, NO se borran las viejas del Storage — la fila sigue intacta y
  // las viejas URLs siguen vivas. Si confirma, recien ahi cleanup best-effort.
  // .eq creador_id es defense-in-depth con RLS. .neq estatus impide editar
  // soft-deleted. .select detecta el 0-row case (race con delete).
  const unidadElegida = parsed.data.unidad_precio;
  let leidaEl = version === null ? null : existingProduct.updated_at;
  const escribir = () => guardarConDias(dias.columna, (columna) =>
    guardarConUnidad(unidadElegida === undefined ? {} : { unidad_precio: unidadElegida }, (unidad) => {
      const escritura = supabase
        .from("products_services")
        .update({ ...updateObj, ...columna, ...unidad })
        .eq("id", id)
        .eq("creador_id", user.id)
        .neq("estatus", "eliminado");
      return (leidaEl === null ? escritura : escritura.eq("updated_at", leidaEl))
        .select("id, tipo, categoria, slug")
        .maybeSingle();
    }));
  let escrita = await escribir();
  // La fecha también la mueve una vista: antes de avisar se mira si de verdad cambió algo.
  for (let otra = 0; otra < 3 && version !== null && !escrita.error && !escrita.data; otra++) {
    const { data: ahora } = await leerGuardada();
    if (!ahora || versionDePublicacion(ahora) !== version) break;
    leidaEl = ahora.updated_at;
    escrita = await escribir();
  }
  const { data: updated, error: updateErr, faltanDias, faltaUnidad } = escrita;

  if (updateErr) {
    // Sentry SIEMPRE primero: el 42501 solia salir por un return anterior y
    // perdiamos el `details` de Postgres, que es donde el motor nombra la
    // columna o la policy que rechazo (el P0 del GRANT faltante se diagnostico
    // a ciegas por esto).
    Sentry.captureException(updateErr, {
      tags: { action: "updateProductFull" },
      contexts: { product: { id }, supabase: { code: updateErr.code } },
    });
    // Un 42501 no implica que el usuario no sea el dueno: ese caso cae en el
    // 0-row de abajo. Aqui es un problema de permisos del lado nuestro.
    if (updateErr.code === "42501") {
      const suspendida = await avisoDeSuspension(supabase, user.id, updateErr);
      return { error: suspendida ?? "No se pudo guardar por un problema de permisos. Ya lo estamos revisando." };
    }
    // Cobertura de operacion: el pin del mapa quedo fuera de la zona.
    if (updateErr.code === "22023" && updateErr.details !== "foto") {
      return {
        error:
          "Esa ubicación está fuera de la zona donde VICINO opera. Mueve el punto del mapa a una dirección dentro de la zona.",
      };
    }
    return { error: "No se pudo guardar. Intenta de nuevo." };
  }

  if (!updated) {
    if (version !== null) return CAMBIO;
    return { error: "Esta publicación ya no existe." };
  }

  // 5b sync media_assets to mirror the new gallery (DELETE all rows for
  // this product, INSERT the new batch). owner_type is derived from the
  // RETURNING `tipo` of the UPDATE (avoids a second SELECT). Best-effort
  // failure mode: galeria_imagenes is canonical for render during 5b.
  await syncMediaAssetsForProduct(supabase, {
    productId: id,
    ownerType: updated.tipo === "servicio" ? "servicio" : "producto",
    galeria: galeriaImagenes,
    mode: "update",
  });

  // MP#08 #5c-2 sync product_categories to mirror the new categories array.
  // Only runs if the form sent categories (tri-state preserve when absent).
  // If categories was absent, the pivot stays as-is (consistent with the
  // categoria TEXT mirror, which we also didn't touch above). Si no quedan,
  // se dice al final: lo demás ya se guardó.
  const faltanCategorias = parsed.data.categories === undefined ? null : await syncProductCategoriesForProduct(supabase, {
    productId: id,
    categories: parsed.data.categories,
    mode: "update",
  });

  if (removedUrls.length > 0) {
    await cleanupRemovedMedia(supabase, removedUrls);
  }

  await revalidatePath("/perfil");
  await revalidatePath("/");
  await revalidatePath("/seller/listings");
  const sinTerminar = publicadaSinCategorias(faltanCategorias, formData)
    ?? publicadaSinDias(faltanDias, formData)
    ?? publicadaSinUnidad(faltaUnidad, formData);
  if (sinTerminar) return sinTerminar;
  const categoria = primarySlug(parsed.data.categories ?? []) ?? updated.categoria;
  // Solo el alta manda `publicacion_id`: es el reintento de una publicación que sí se había guardado.
  const nueva = formData.has("publicacion_id") ? "&nueva=1" : "";
  return abrirFicha(`/${categoria}/${updated.slug}?from=publication${nueva}`, formData);
}

export async function deleteProduct(id: string) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const input = z.string().uuid().safeParse(id);
  if (!input.success) return { error: "No se pudo identificar la publicación." };

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  // Solo se comunica exito si existe una publicacion de este propietario.
  // La eliminacion logica permite reintentar una respuesta interrumpida.
  const { data: deleted, error } = await supabase
    .from("products_services")
    .update({ estatus: "eliminado" })
    .eq("id", input.data)
    .eq("creador_id", user.id)
    .select("id")
    .maybeSingle();

  if (error) {
    Sentry.captureException(error, { tags: { action: "deleteProduct" } });
    return { error: (await avisoDeSuspension(supabase, user.id, error)) ?? "No se pudo eliminar la publicación. Intenta de nuevo." };
  }

  if (!deleted) return { error: "Esa publicación no está disponible o no te pertenece." };

  await revalidatePath("/perfil");
  await revalidatePath("/");
  await revalidatePath("/seller/listings");
  redirect(RETORNO_PUBLICACION, RedirectType.replace);
}

/** Los que se ponen con un toque. Borrar va por deleteProduct. */
const ESTADOS_DE_UN_TOQUE = ["disponible", "pausado", "agotado"] as const;

export async function toggleProductStatus(id: string, newStatus: (typeof ESTADOS_DE_UN_TOQUE)[number]) {
  if (!ESTADOS_DE_UN_TOQUE.includes(newStatus)) return { error: "No se pudo cambiar la publicación. Intenta de nuevo." };

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  // Volver a MOSTRAR exige Modo Vendedor. Desactivarlo pausa las publicaciones
  // (update_profile_and_pause_products) y el aviso promete que no se vuelven a
  // ver hasta reactivarlo, pero el menu de la ficha las mostraba igual con el
  // modo apagado. La base tambien lo exige (policy de UPDATE, migracion
  // 20261108190000); esto da el motivo en palabras. Pausar o agotar no lo necesita.
  if (newStatus === "disponible") {
    const { data: perfil, error: errorPerfil } = await supabase
      .from("profiles")
      .select("es_vendedor")
      .eq("id", user.id)
      .maybeSingle();
    if (errorPerfil) {
      Sentry.captureException(errorPerfil, {
        tags: { action: "toggleProductStatus", step: "seller_mode" },
        contexts: { supabase: { code: errorPerfil.code } },
      });
      return { error: "No pudimos comprobar tu Modo Vendedor. Intenta de nuevo." };
    }
    if (perfil?.es_vendedor !== true) {
      return { error: "Activa Modo Vendedor para volver a mostrar tus publicaciones." };
    }
  }

  // .neq("estatus","eliminado") impide reanimar una publicacion borrada en
  // suave: sin el, pausar y despublicar una eliminada la devolvia al feed.
  // Y el .select() es lo que distingue "no se pudo" de "no habia nada que
  // cambiar": un UPDATE de 0 filas no es error en PostgREST, asi que sin esto
  // un id ajeno o ya eliminado devolvia exito.
  const { data: updated, error } = await supabase
    .from("products_services")
    .update({ estatus: newStatus })
    .eq("id", id)
    .eq("creador_id", user.id)
    .neq("estatus", "eliminado")
    .select("id")
    .maybeSingle();

  if (error) {
    const suspendida = await avisoDeSuspension(supabase, user.id, error);
    if (suspendida) return { error: suspendida };
    return { error: traducirError(error, "No se pudo cambiar la visibilidad. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "toggleProductStatus" } })) };
  }

  if (!updated) {
    return { error: "Esa publicación ya no está disponible." };
  }

  // Actualiza la cuadricula al volver desde la ficha. Ocultar no navega.
  await revalidatePath("/perfil");
  await revalidatePath("/");
  await revalidatePath("/seller/listings");

  return { success: true };
}
