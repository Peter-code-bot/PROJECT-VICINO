"use client";

import { CATEGORIES, formatRelativeTime } from "@vicino/shared";
import { Heart, MessageCircle, LayoutGrid, Plus, ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import AuthLink from "@/components/auth/auth-link";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { type RequestCardPreviewData } from "@/components/solicitudes/request-card";
import { RequestRows } from "@/components/solicitudes/request-rows";
import { CommunityCarousel } from "@/components/comunidades/community-carousel";
import { SubTabs, type SubTabComunidades } from "@/components/comunidades/sub-tabs";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { loginPara } from "@/lib/auth/acceso-invitado";
import type { HomeGuestPreview, GuestPostPreview } from "@/lib/home-guest-contract";
import { GuestAuthCta } from "./guest-auth-cta";

function NationalPreviewIntro({ title }: { title: string }) {
  return <div className="px-4 pb-3">
    <h2 className="font-heading text-lg font-bold text-fg">{title}</h2>
  </div>;
}

export function GuestRequestsFeed({ preview }: {
  preview: Extract<HomeGuestPreview, { kind: "solicitudes" }> | null;
}) {
  const { pedirSesion } = useMuroSesion();
  const context = "/?feed=solicitudes";
  const requests: RequestCardPreviewData[] = (preview?.requests ?? []).map(request => ({
    id: request.id, title: request.titulo, description: request.descripcion,
    budget_estimated: request.presupuesto_max, created_at: request.created_at,
    categories: request.categoria ? [{ slug: request.categoria, nombre: CATEGORIES.find(category => category.slug === request.categoria)?.name ?? request.categoria }] : [],
  }));
  return <div data-guest-preview="solicitudes" className="mx-auto w-full max-w-lg pb-28">
    <NationalPreviewIntro title="Solicitudes" />
    <GuestAuthCta destino={context} />
    <p className="px-4 pb-3 text-sm leading-relaxed text-fg-muted">Publica lo que necesitas y recibe ofertas de personas cercanas.</p>
    <div className="flex items-center justify-between gap-3 px-4 pb-3">
      <AuthLink href={loginPara(context)} aria-label="Filtrar solicitudes" className="product-card-custom inline-flex min-h-12 items-center gap-2 rounded-xl px-3.5 text-sm font-medium text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
        <LayoutGrid className="h-4 w-4 text-brand-texto" aria-hidden="true" />Categorías<ChevronDown className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
      </AuthLink>
      <AuthLink href={loginPara(context)} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
        <Plus className="h-4 w-4" aria-hidden="true" />Publicar solicitud
      </AuthLink>
    </div>
    <div className="space-y-3 px-4">
      {!preview || preview.failure ? <CatalogQueryState failure={preview?.failure ?? { kind: "failure" }} section="las solicitudes" />
        : requests.length === 0 ? <p role="status" className="py-10 text-center text-sm text-fg-muted">Ahora no hay solicitudes abiertas. Publica la tuya y quienes venden cerca podrán mandarte su oferta.</p>
          : <RequestRows requests={requests} onViewMore={() => { pedirSesion("Inicia sesión para ver más solicitudes", context); }} />}
    </div>
  </div>;
}

function GuestPostCard({ post }: { post: GuestPostPreview }) {
  const { pedirSesion } = useMuroSesion();
  const href = `/comunidades/${post.community_id}/publicacion/${post.id}`;
  return <article className="rounded-2xl bg-[color:var(--sidebar-bg)] p-4 shadow-[0_3px_9px_rgba(26,26,46,.13)]">
    <AuthLink href={`/comunidades/${post.community_id}`} className="inline-flex min-h-12 min-w-12 items-center text-sm font-semibold text-brand-texto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
      {post.community_nombre}
    </AuthLink>
    <AuthLink href={href} className="block min-h-12 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-fg line-clamp-6">{post.contenido}</p>
    </AuthLink>
    <div className="mt-3 flex flex-wrap items-center gap-1 text-sm text-fg-muted">
      <button type="button" aria-label="Me gusta" onClick={() => { pedirSesion("Inicia sesión para reaccionar", href); }} className="inline-flex min-h-12 min-w-12 items-center gap-1.5 rounded-lg px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
        <Heart className="size-[22px]" aria-hidden="true" />{post.likes_count > 0 ? post.likes_count : ""}
      </button>
      <button type="button" aria-label="Comentar" onClick={() => { pedirSesion("Inicia sesión para comentar", href); }} className="inline-flex min-h-12 min-w-12 items-center gap-1.5 rounded-lg px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
        <MessageCircle className="size-5" aria-hidden="true" />{post.comentarios_count > 0 ? post.comentarios_count : ""}
      </button>
      <time suppressHydrationWarning dateTime={post.created_at} title={formatRelativeTime(post.created_at)} className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-fg-muted">
        {formatRelativeTime(post.created_at).replace(/^hace (\d+) minutos?$/, "hace $1 min").replace(/^hace (\d+) horas?$/, "hace $1 h").replace(/^hace (\d+) días?$/, "hace $1 d")}
      </time>
    </div>
  </article>;
}

export function GuestCommunitiesFeed({ preview, activeTab }: {
  preview: Extract<HomeGuestPreview, { kind: "comunidades" }> | null;
  activeTab: SubTabComunidades;
}) {
  const { pedirSesion } = useMuroSesion();
  const router = useRouter();
  const context = activeTab === "descubrir" ? "/?feed=comunidades&tab=descubrir" : "/?feed=comunidades";
  function changeTab(tab: SubTabComunidades) {
    if (tab === "mias") { pedirSesion("Inicia sesión para ver tus comunidades", "/?feed=comunidades&tab=mias"); return; }
    const url = new URL(window.location.href);
    if (tab === "muro") url.searchParams.delete("tab");
    else url.searchParams.set("tab", tab);
    router.replace(url.pathname + url.search, { scroll: false });
  }
  const communities = preview?.communities ?? [];
  const posts = preview?.posts ?? [];
  const failure = activeTab === "descubrir" ? preview?.communityFailure : preview?.postFailure;
  return <div data-guest-preview="comunidades" className="mx-auto w-full max-w-lg pb-28">
    <NationalPreviewIntro title="Comunidades" />
    <GuestAuthCta destino={context} />
    <div className="pb-3"><SubTabs active={activeTab === "descubrir" ? "descubrir" : "muro"} onChange={changeTab} largeTargets /></div>
    <div className="space-y-3 px-4">
      {!preview || failure ? <CatalogQueryState failure={failure ?? { kind: "failure" }} section={activeTab === "descubrir" ? "las comunidades" : "las publicaciones"} />
        : activeTab === "descubrir" ? communities.length === 0
          ? <p role="status" className="py-10 text-center text-sm text-fg-muted">Aún no hay comunidades públicas. Funda una e invita a tu gente.</p>
          : <CommunityCarousel items={communities.map(community => ({ ...community, es_privada: false }))} />
        : posts.length === 0
          ? <p role="status" className="py-10 text-center text-sm text-fg-muted">Aún no hay publicaciones de comunidades públicas. Funda la tuya y escribe la primera.</p>
          : posts.map(post => <GuestPostCard key={post.id} post={post} />)}
      <div className="flex justify-center pt-3">
        <button type="button" onClick={() => { pedirSesion("Inicia sesión para fundar una comunidad", context); }} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-brand px-5 text-sm font-semibold text-white hover:bg-brand-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!">
          <Plus className="h-4 w-4" aria-hidden="true" />Fundar comunidad
        </button>
      </div>
    </div>
  </div>;
}
