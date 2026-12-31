"use client";

import { publicProfileName } from "@vicino/shared";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Settings, Star, Handshake, MapPin } from "lucide-react";
import { AvatarWithUpload } from "@/components/profile/avatar-with-upload";
import { ChipCategoria } from "@/components/profile/chip-categoria";
import { TrustProgressBadge } from "@/components/profile/trust-progress-badge";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { PaymentMethodsBadge } from "@/components/profile/payment-methods-badge";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { FollowButton } from "@/components/shared/follow-button";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";
import { leerConfianza } from "@/lib/perfil/confianza";
import { cn } from "@/lib/utils";
import { urlPerfilVendedor } from "@/lib/navigation/url-perfil-vendedor";

const BOTON_DE_LA_TIENDA =
  "h-[46px] inline-flex items-center justify-center rounded-full bg-[#FBFAF6] border border-[rgba(17,22,45,0.05)] text-[#11162D] font-semibold text-[15px] shadow-[0_4px_14px_rgba(23,25,34,0.09),0_1px_4px_rgba(23,25,34,0.04)] active:translate-y-[1px] active:shadow-[0_2px_6px_rgba(23,25,34,0.08)] transition-[transform,box-shadow] duration-120 px-4 text-center leading-none";

/** Lo que cabe sin plegar: unas cinco líneas de teléfono. */
const LETRAS_A_LA_VISTA = 220;
const RENGLONES_A_LA_VISTA = 5;

function TextoDelPerfil({ texto }: { texto: string }): ReactNode {
  const [abierto, setAbierto] = useState(false);
  const largo = texto.length > LETRAS_A_LA_VISTA || texto.split("\n").length > RENGLONES_A_LA_VISTA;
  return (
    <div>
      <p className={cn("whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere]", largo && !abierto && "line-clamp-5")}>{texto}</p>
      {largo && (
        <button type="button" onClick={() => setAbierto(!abierto)} aria-expanded={abierto}
          className="min-h-11 text-sm font-semibold text-brand-texto">
          {abierto ? "Ver menos" : "Ver más"}
        </button>
      )}
    </div>
  );
}

interface ProfileHeaderProps {
  profile: {
    id: string;
    nombre: string;
    email: string;
    foto: string | null;
    bio: string | null;
    user_id: string | null;
    username?: string | null;
    ubicacion: string | null;
    // Las columnas de aqui abajo admiten nulo en `profiles`. Casi todas tienen
    // DEFAULT, asi que en la practica nunca llegan nulas, pero el tipo no puede
    // afirmar lo que la base no garantiza. No hay que tocar el render: las que
    // se pintan ya se leian tras un guard (created_at, is_verified, es_vendedor)
    // o con respaldo (trust_level, trust_points, average_rating), y total_sales
    // y reviews_count no se pintan aqui. Lo unico que mentia era el tipo.
    es_vendedor: boolean | null;
    seller_type: string | null;
    nombre_negocio: string | null;
    descripcion_negocio?: string | null;
    categoria_negocio: string | null;
    metodos_pago_aceptados: string | null;
    trust_level: string | null;
    trust_points: number | null;
    total_sales: number | null;
    average_rating: number | null;
    reviews_count: number | null;
    is_verified: boolean | null;
    created_at: string | null;
    /** En revisión: la tienda solo le abre a su dueño. */
    is_hidden?: boolean | null;
    // Enlaces externos del negocio (migracion 20261108120000). Opcionales en
    // el tipo porque la cabecera no los pinta: los recibe ya armados en
    // `enlacesNegocio`, y las paginas que no los piden en su SELECT siguen
    // compilando.
    instagram_usuario?: string | null;
    whatsapp_numero?: string | null;
    google_maps_url?: string | null;
    google_resenas_url?: string | null;
  } | null;
  productCount: ReactNode;
  isPublic?: boolean;
  /**
   * Fila de botones a Instagram, WhatsApp, Google Maps y resenas de Google.
   * La arma la pagina y no la cabecera, porque solo la pagina sabe si quien
   * mira es el dueno y si ya le compro (de eso depende ofrecer la resena).
   */
  enlacesNegocio?: ReactNode;
  /** Id del usuario autenticado. Se usa para esconder el botón de reportar
   *  cuando el perfil mostrado es el del propio usuario. */
  currentUserId?: string | null;
  /** null: no se pudo saber, y no se ofrece «Seguir» a quien quizá ya la sigue. */
  isFollowing?: boolean | null;
  followersCount?: ReactNode;
  followingCount?: ReactNode;
}

export function ProfileHeader({ 
  profile, 
  productCount, 
  isPublic = false, 
  currentUserId = null, 
  isFollowing = false,
  followersCount = 0,
  followingCount = 0,
  enlacesNegocio = null,
}: ProfileHeaderProps) {

  const displayName = publicProfileName(profile);

  if (!profile) {
    return (
      <div className="py-8 text-center text-sm text-[color:var(--fg-muted)]">
        No se pudo cargar el perfil.
      </div>
    );
  }
  const { verificada } = leerConfianza(profile);
  // Lo que cuenta de su negocio y lo que cuenta de sí, una sola vez si escribió lo mismo.
  const deQueVa = [profile.es_vendedor && profile.seller_type === "business" ? profile.descripcion_negocio : null, profile.bio];
  const textos = [...new Set(deQueVa.map((texto) => texto?.trim()).filter((texto): texto is string => Boolean(texto)))];
  const conCalificacion = Number(profile.average_rating) > 0;
  // Con los cuatro datos, a 360 px los letreros solo caben sin espaciar la letra; a 320 px el último baja de renglón.
  const letrero = cn(
    "text-[9px] font-semibold uppercase text-muted-foreground leading-none",
    conCalificacion ? "sm:tracking-[0.5px]" : "tracking-[0.5px]",
  );
  const puedeModerar = Boolean(currentUserId && currentUserId !== profile.id);
  const compartirPerfil = profile.es_vendedor && !profile.is_hidden
    ? { titulo: displayName, url: urlPerfilVendedor(profile.id) }
    : undefined;

  return (
    <div className="space-y-5 mb-6">
      {/* Top row: photo + stats */}
      <div className="flex items-start gap-5">
        {/* Avatar with upload */}
        <div className="relative">
          <AvatarWithUpload
            userId={profile.id}
            currentAvatarUrl={profile.foto}
            displayName={displayName}
            isOwnProfile={!isPublic}
          />
        </div>

        {/* Stats & Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="min-w-0 flex-1">
              <h1 className="font-heading font-bold text-xl truncate">{displayName}</h1>
              {profile.username && (
                <p className="text-xs text-muted-foreground">@{profile.username}</p>
              )}
              {verificada && (
                <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-foreground">
                  <SelloVerificado nombre={null} />
                  Verificado
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <TrustProgressBadge
                profile={profile}
                displayName={displayName}
                createdAt={profile.created_at}
              />
              {profile.es_vendedor && (
                <PaymentMethodsBadge
                  metodosPagoAceptados={profile.metodos_pago_aceptados}
                  displayName={displayName}
                />
              )}
            </div>
          </div>

          {/* Stats — Fila Compacta */}
          <div className="w-full">


            {/* Fila de stats */}
            <div className={cn("flex w-full text-center py-1", conCalificacion && "flex-wrap gap-x-1.5 gap-y-2")}>

              {/* Productos */}
              <div className="flex-1 flex flex-col items-center gap-1">
                <p className="font-heading font-bold text-[13px] sm:text-[15px] leading-none text-foreground">
                  {productCount}
                </p>
                <p className={letrero}>
                  Productos
                </p>
              </div>

              {/* Seguidores — solo si es vendedor */}
              {profile.es_vendedor && (
                <div className="flex-1 flex flex-col items-center gap-1 border-l border-white/[0.07]">
                  <p className="font-heading font-bold text-[13px] sm:text-[15px] leading-none text-foreground">
                    {followersCount}
                  </p>
                  <p className={letrero}>
                    Seguidores
                  </p>
                </div>
              )}

              {/* Siguiendo */}
              <div className="flex-1 flex flex-col items-center gap-1 border-l border-white/[0.07]">
                <p className="font-heading font-bold text-[13px] sm:text-[15px] leading-none text-foreground">
                  {followingCount}
                </p>
                <p className={letrero}>
                  Siguiendo
                </p>
              </div>

              {/* Calificación — solo si tiene */}
              {conCalificacion && (
                <div className="flex-1 flex flex-col items-center gap-1 border-l border-white/[0.07]">
                  <p className="font-heading font-bold text-[13px] sm:text-[15px] leading-none text-foreground flex items-center gap-0.5">
                    <Star className="w-3 h-3 text-gold fill-gold" />
                    {Number(profile.average_rating).toFixed(1)}
                    <span className="sr-only"> de 5 en</span>
                  </p>
                  <p className={letrero}>
                    Reseñas
                  </p>
                </div>
              )}

            </div>


          </div>
        </div>
      </div>

      {textos.map((texto) => <TextoDelPerfil key={texto} texto={texto} />)}

      {/* Location */}
      {profile.ubicacion && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <MapPin className="w-3 h-3" />
          {profile.ubicacion}
        </div>
      )}

      {/* Contacto y redes del negocio (null cuando no hay ninguno configurado) */}
      {enlacesNegocio}




      {/* Seller info */}
      {/* La fila NO puede colgar de nombre_negocio, que es lo que hacia antes.
          Esa columna solo se escribe para el vendedor de tipo "business" (el
          RPC activar_modo_vendedor la mete en un CASE WHEN), mientras que
          categoria_negocio se escribe SIEMPRE, porque elegir categoria es el
          primer paso del alta y es obligatorio. Colgar la fila del nombre
          dejaba sin ver su categoria justo al vendedor casual, que es el tipo
          preseleccionado — y el alta le promete lo contrario por escrito:
          "Tu categoria se ve en tu perfil". Cada chip decide por su cuenta;
          los dos componentes devuelven null cuando no tienen dato. */}
      {profile.es_vendedor && profile.categoria_negocio && (
        <div className="flex flex-wrap items-center gap-2">
          <ChipCategoria categoria={profile.categoria_negocio} />
        </div>
      )}

      {/* Action buttons */}
      {isPublic ? (
        <div className="flex items-center gap-2.5 w-full">
          {currentUserId && currentUserId !== profile.id && profile.es_vendedor && isFollowing !== null && (
            <FollowButton
              storeId={profile.id}
              following={isFollowing}
              variant="profile"
            />
          )}
          {currentUserId === profile.id ? (
            <Link href="/perfil/editar" className={cn(BOTON_DE_LA_TIENDA, "flex-1")}>
              Editar perfil
            </Link>
          ) : (
            <Link
              {...enlaceAlChat({ vendedorId: profile.id })}
              data-interaccion="tienda_contactar"
              className={cn(BOTON_DE_LA_TIENDA, currentUserId && profile.es_vendedor ? "flex-[1.15]" : "flex-1")}
            >
              {currentUserId && profile.es_vendedor ? "Mensaje" : "Contactar"}
            </Link>
          )}
          {(puedeModerar || compartirPerfil) && (
            <ReportMenuButton
              targetType="user"
              targetId={profile.id}
              targetLabel={displayName}
              blockableUserId={profile.id}
              compartirPerfil={compartirPerfil}
              ocultarModeracion={!puedeModerar}
              ariaLabel="Más opciones"
              iconSize={18}
              className="!p-0 !h-[46px] !w-[46px] !rounded-full !bg-[#FBFAF6] border border-[rgba(17,22,45,0.05)] !text-[#11162D] hover:!bg-[#FBFAF6] hover:!text-[#11162D] shadow-[0_4px_14px_rgba(23,25,34,0.09),0_1px_4px_rgba(23,25,34,0.04)] active:translate-y-[1px] active:shadow-[0_2px_6px_rgba(23,25,34,0.08)] transition-[transform,box-shadow] duration-120 shrink-0 flex items-center justify-center"
            />
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Link
            href="/perfil/editar"
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[color:var(--fg)] px-4 py-2.5 text-sm font-semibold text-[color:var(--bg)] shadow-sm transition-all hover:opacity-90"
          >
            <Settings className="w-4 h-4" />
            Editar perfil
          </Link>
          {profile.es_vendedor && (
            <Link
              href="/seller"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[color:var(--sidebar-bg)] px-4 py-2.5 text-sm font-semibold text-[color:var(--fg)] transition-colors hover:opacity-90"
            >
              <Handshake className="w-4 h-4" />
              Mi tienda
            </Link>
          )}
          {compartirPerfil && (
            <ReportMenuButton
              targetType="user"
              targetId={profile.id}
              compartirPerfil={compartirPerfil}
              ocultarModeracion
              className="flex h-11 w-11 shrink-0 items-center justify-center bg-[color:var(--sidebar-bg)]"
            />
          )}
        </div>
      )}
    </div>
  );
}
