import Link from "next/link";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { createClient } from "@/lib/supabase/server";
import { ProfileForm } from "../profile-form";

export const metadata = { title: "Editar perfil" };

export default async function EditarPerfilPage({
  searchParams,
}: {
  searchParams: Promise<{ prompt?: string; seccion?: string; campo?: string }>;
}) {
  const { prompt, seccion, campo } = await searchParams;
  const vieneAVender = prompt === "seller-mode";
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/perfil/editar");

  const { data: profileData, error } = await supabase
    .from("profiles")
    .select(
      "nombre, foto, bio, ubicacion, es_vendedor, seller_type, nombre_negocio, descripcion_negocio, metodos_pago_aceptados, trust_level, is_verified, user_id, username, instagram_usuario, whatsapp_numero, google_maps_url, google_resenas_url, facebook_ruta, facebook_messenger, tiktok_usuario, youtube_ruta, x_usuario, linkedin_ruta, threads_usuario, pinterest_usuario, telegram_usuario"
    )
    .eq("id", user.id)
    .single();

  // Sin el perfil el formulario saldría vacío, y guardarlo así borra bio, foto
  // y enlaces y pausa las publicaciones.
  if (error || !profileData) {
    Sentry.captureException(error ?? new Error("Perfil ausente en Editar perfil"), {
      tags: { action: "editar_perfil_cargar" },
      contexts: { supabase: { code: error?.code } },
    });
    return (
      <div className="max-w-2xl mx-auto px-4 py-6 pb-8 space-y-4">
        <BotonRegresar href="/perfil" aria-label="Volver al perfil" variante="solido" />
        <h1 className="text-xl font-heading font-bold">No pudimos cargar tu perfil</h1>
        <p className="text-sm text-muted-foreground">Tus datos se conservaron. Inténtalo de nuevo para editarlos.</p>
        <Link href="/perfil/editar" prefetch={false} className="flex min-h-12 items-center justify-center rounded-xl bg-primary px-4 py-3 font-medium text-primary-foreground">
          Reintentar
        </Link>
      </div>
    );
  }

  // Mismo caso que en /perfil: es_vendedor y trust_level son NULLABLE en la
  // base pese a tener DEFAULT. Sin un si explicito no se asume vendedor, y
  // "nuevo" es el nivel con el que SellerBadge ya arrancaba cuando le llegaba
  // vacio.
  const profile = {
    ...profileData,
    email: user.email ?? "",
    es_vendedor: profileData.es_vendedor ?? false,
    trust_level: profileData.trust_level ?? "nuevo",
  };

  // Phase 9: count active (disponible) products so the form can warn the user
  // before turning seller mode off — those products will be auto-paused. Una en
  // revision no es activa: hoy no sale en las busquedas.
  const [{ count: activeProductCount, error: errorActivas }, confirmacion] = await Promise.all([
    supabase.from("products_services")
      .select("id", { count: "exact", head: true })
      .eq("creador_id", user.id)
      .eq("estatus", "disponible")
      .eq("is_hidden", false),
    profile ? supabase.rpc("tiene_confirmacion_visibilidad_vendedor") : null,
  ]);

  // Sin el numero no se dice que sean cero: el formulario lo avisa sin contarlas.
  if (errorActivas) {
    Sentry.captureException(errorActivas, { tags: { action: "editar_perfil_activas" } });
  }

  if (confirmacion?.error) {
    console.error("[EditarPerfilPage] No se pudo consultar la confirmación de visibilidad", confirmacion.error.code);
  }

  return (
    <div className="mx-auto max-w-lg px-4 py-6 pb-8">
      <ProfileForm
        // Lo abierto vive en el formulario: si la dirección pide otra cosa, empieza de nuevo.
        key={[prompt, seccion, campo].join(" ")}
        userId={user.id}
        profile={profile}
        activeProductCount={activeProductCount}
        vieneAVender={vieneAVender}
        tieneConfirmacionVisibilidad={confirmacion?.data === true}
      />
    </div>
  );
}
