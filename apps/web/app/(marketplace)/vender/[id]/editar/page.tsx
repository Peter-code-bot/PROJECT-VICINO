import { notFound, redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { PostgrestError } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { ProductForm, type CategorySelection } from "../../product-form";
import { versionDePublicacion } from "../../version-de-publicacion";
import { decimalesRejillaAproximada, esPrecisionUbicacion, type PrecisionUbicacion } from "@/lib/geo/ubicacion-publica";
import { citasPorVenir } from "@/lib/citas/citas-por-venir";
import { leerDiasDeAtencion } from "@/lib/citas/leer-dias-de-atencion";
import { leerUnidadDePrecio } from "@/lib/precio/leer-unidades";

export const metadata = { title: "Editar publicación" };

interface Props {
  params: Promise<{ id: string }>;
}

export default async function EditarPublicacionPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/vender/${id}/editar`);

  // Defense in depth: explicit creador_id filter PLUS the RLS SELECT policy.
  // .neq("eliminado") ensures soft-deleted products cannot be edited even by
  // their owner — the listings page filters them out too.
  const { data: product, error } = await supabase
    .from("products_services")
    .select(
      `id, titulo, descripcion, precio, modo_precio, tipo, categoria, ubicacion,
       tipo_entrega, estado, color, precio_negociable, allow_appointments,
       appointment_start_time, appointment_end_time, appointment_duration_minutes,
       imagen_principal, galeria_imagenes`,
    )
    .eq("id", id)
    .eq("creador_id", user.id)
    .neq("estatus", "eliminado")
    .maybeSingle();

  // Un fallo no se pinta como dato que falta: el formulario se abriria sin el
  // y, al guardar, lo borraria. 22P02 es un id que no es uuid: no existe.
  if (error && error.code !== "22P02") throw new PostgrestError(error);
  if (!product) notFound();

  // En paralelo con lo demas. Si fallan, el formulario abre igual y lo dice.
  const agenda = product.tipo === "servicio" ? Promise.all([
    leerDiasDeAtencion(supabase, id),
    citasPorVenir(supabase, id, { empieza: product.appointment_start_time, termina: product.appointment_end_time }),
  ]) : undefined;

  // Las coordenadas van por RPC y no en el SELECT de arriba: ubicacion_geo es
  // de tipo geography y PostgREST la devuelve en binario hexadecimal, que
  // habria que interpretar en TypeScript. En todo el repo no hay hoy ni un
  // lector de esa columna desde el cliente, asi que no hay patron probado que
  // copiar. get_product_location la devuelve ya en lat/lng, y comprueba
  // propiedad por dentro.
  //
  // Sin esto, el vendedor abria "Editar publicacion" y veia un buscador vacio
  // y ningun mapa, como si nunca hubiera puesto ubicacion. El dato no se
  // perdia (vender/actions.ts solo toca ubicacion_geo si llegan coordenadas),
  // pero para mover el marcador tenia que buscar su direccion desde cero.
  //
  // GEO-PUB-EXACT: ubicacion_de_mi_publicacion trae ademas la precision
  // guardada y la revision (el formulario abre en el modo guardado y cambia
  // a aproximada si el vendedor mueve un punto exacto). Si la funcion aun no existe
  // (migracion pendiente), se cae a get_product_location y la publicacion se
  // trata como aproximada, que es lo que es.
  //
  // La unidad del precio tampoco va en el SELECT: si la base todavia no tiene
  // la columna, no se podria editar nada.
  const [ubicacion, unidadPrecio] = await Promise.all([leerMiUbicacion(supabase, id), leerUnidadDePrecio(supabase, id)]);

  // MP#08 #5c-2: leemos las categorias del pivote (joineamos categories.slug)
  // para pre-poblar el form multi-select. Tras el backfill de 5c-1 cada
  // producto tiene exactamente 1 fila con is_primary=true, asi que el form
  // abre con esa categoria pre-seleccionada y el seller puede agregar 0-2
  // secundarias. El ORDER BY trae la primary al inicio (D9 retrocompat).
  const { data: pivotRows } = await supabase
    .from("product_categories")
    .select("is_primary, categories!inner(slug)")
    .throwOnError()
    .eq("product_id", product.id)
    .order("is_primary", { ascending: false });

  let initialCategories: CategorySelection[] = (pivotRows ?? [])
    .map((r) => {
      // Aqui habia un `as unknown as { slug: string } | { slug: string }[]`.
      // Ya no hace falta: con el generic Database puesto, el cliente infiere
      // solo `{ slug: string }` para el embed `categories!inner(slug)`. El
      // doble cast era justo lo que impedia ver esa inferencia; el ternario de
      // abajo se queda como defensa en runtime, pero ya no lo sostiene un cast.
      const cat = r.categories;
      const slug = Array.isArray(cat) ? cat[0]?.slug : cat?.slug;
      return slug ? { slug, is_primary: Boolean(r.is_primary) } : null;
    })
    .filter((c): c is CategorySelection => c !== null);

  // D9 fallback: caso borde improbable post-29ccefe en que el pivote este
  // vacio para un producto existente. Usamos categoria TEXT como semilla
  // marcandola primary, y reportamos a Sentry para visibilidad.
  if (initialCategories.length === 0) {
    Sentry.captureMessage(
      `editar fallback: product ${product.id} sin filas en product_categories, usando categoria TEXT como seed`,
      {
        level: "warning",
        tags: { action: "editarProductPage", step: "pivot_fallback" },
        contexts: {
          product: { id: product.id, categoria: product.categoria },
        },
      },
    );
    initialCategories = [{ slug: product.categoria, is_primary: true }];
  }

  const [diasDeAtencion, citas] = (await agenda) ?? [];

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 md:py-10">
      <ProductForm
        userId={user.id}
        mode="edit"
        citasPorVenir={citas}
        decimalesAproximada={decimalesRejillaAproximada(process.env.VICINO_MAPA_RPC)}
        initialValues={{
          id: product.id,
          titulo: product.titulo,
          descripcion: product.descripcion,
          precio: product.precio == null ? null : Number(product.precio),
          modo_precio: product.modo_precio ?? "precio",
          unidad_precio: unidadPrecio,
          tipo: product.tipo,
          categories: initialCategories,
          ubicacion: product.ubicacion,
          ubicacion_lat: ubicacion?.lat ?? null,
          ubicacion_lng: ubicacion?.lng ?? null,
          ubicacion_precision: ubicacion?.precision ?? "aproximada",
          // tipo_entrega admite NULL en la tabla (filas anteriores al DEFAULT).
          // El respaldo es 'punto_encuentro' porque es exactamente lo que ya
          // usan los dos vecinos: el DEFAULT de la columna desde
          // 20260411000003 y el defaultValue del propio <select> del form. Si
          // aqui llegara null, el select abriria en su primera opcion y una
          // edicion inocente reescribiria la entrega sin que nadie la tocara.
          tipo_entrega: product.tipo_entrega ?? "punto_encuentro",
          estado: product.estado ?? null,
          color: product.color ?? null,
          precio_negociable: product.precio_negociable ?? false,
          allow_appointments: product.allow_appointments ?? false,
          appointment_start_time: product.appointment_start_time,
          appointment_end_time: product.appointment_end_time,
          appointment_duration_minutes: product.appointment_duration_minutes,
          appointment_days: diasDeAtencion,
          imagen_principal: product.imagen_principal,
          galeria_imagenes: product.galeria_imagenes ?? [],
          version: versionDePublicacion({ ...product, product_categories: pivotRows }),
        }}
      />
    </div>
  );
}

type ClienteServidor = Awaited<ReturnType<typeof createClient>>;

/** Punto, precision y revision del dueno; null si no tiene ubicacion. Si falla, lanza. */
async function leerMiUbicacion(supabase: ClienteServidor, id: string): Promise<{
  lat: number | null; lng: number | null; precision: PrecisionUbicacion; revision: number;
} | null> {
  const { data, error } = await supabase.rpc("ubicacion_de_mi_publicacion", { p_product_id: id });
  if (!error) {
    const fila = data as { lat?: unknown; lng?: unknown; precision?: unknown; revision?: unknown } | null;
    if (!fila) return null;
    return {
      lat: typeof fila.lat === "number" ? fila.lat : null,
      lng: typeof fila.lng === "number" ? fila.lng : null,
      precision: esPrecisionUbicacion(fila.precision) ? fila.precision : "aproximada",
      revision: typeof fila.revision === "number" ? fila.revision : 0,
    };
  }
  if (error.code !== "PGRST202") throw new PostgrestError(error);
  const { data: coords } = await supabase.rpc("get_product_location", { p_product_id: id }).throwOnError();
  const legado = Array.isArray(coords) ? coords[0] : null;
  return legado ? { lat: legado.lat ?? null, lng: legado.lng ?? null, precision: "aproximada", revision: 0 } : null;
}
