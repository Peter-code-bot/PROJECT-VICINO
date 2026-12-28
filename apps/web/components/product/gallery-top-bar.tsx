"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Button, Glass } from "glisse";
import {
  ChevronLeft,
  MoreHorizontal,
  PackageX,
  Pencil,
  Eye,
  EyeOff,
  Flag,
  QrCode,
  Share2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { PublicationOptionsSheet, type PublicationOption } from "@/components/shared/publication-options-sheet";
import { FavoriteButton } from "@/components/shared/favorite-button";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { ReportModal } from "@/components/moderation/report-modal";
import { toggleProductStatus } from "@/app/(marketplace)/vender/actions";
import { useVolverOSalir } from "@/lib/navigation/volver-o-salir";
import { AVISO_AGOTADA } from "@/lib/publicaciones/agotada";
import { avisarError } from "@/lib/avisar-error";
import { DeleteListingDialog } from "./delete-listing-dialog";
import { sinLanzar } from "@/lib/sin-lanzar";

type HojaDeEnlace = typeof import("./enlace-y-qr").EnlaceYQr;

/** Lo que tarda en decir «Abriendo»: con buena red la hoja llega antes y el aviso no parpadea. */
const ESPERA_ANTES_DE_AVISAR_MS = 300;

interface GalleryTopBarProps {
  productId: string;
  productTitle: string;
  isFavorite: boolean;
  isOwner: boolean;
  estatus: string;
  tipo: string | null;
  /** false mientras está en revisión: a quien recibiera el enlace le diría que no existe. */
  sePuedeCompartir?: boolean;
}

/** Como lo buscan la app iOS (CromoNativo.swift) y este componente. */
const ETIQUETA_OPCIONES = "Mas opciones";

/**
 * Controles sobre la foto de la ficha (spec Liquid Glass de Javier,
 * 22-nov-2026): regreso redondo de 44 px a la izquierda y, a la derecha, una
 * capsula [favorito | mas opciones] de 92 x 44, los dos de vidrio de glisse.
 * Se quedan FIJOS bajo el header al hacer scroll (cuelgan de la franja fija
 * de la ficha, ver product-detail-mobile.tsx), como los nativos de iOS.
 *
 * Contrato con la app iOS (CromoNativo.swift), que oculta esta fila y dibuja
 * la suya: el regreso es `[data-cromo-galeria] button.regresar-flotante`, el
 * favorito `button[aria-pressed]` y las opciones `button[aria-label="Mas
 * opciones"]`, los tres dentro del padre del regreso. El «⋯» nativo abre el
 * menu despachando un pointerdown sintetico: ver abrirDesdeLaAppIOS.
 */
export function GalleryTopBar({
  productId,
  productTitle,
  isFavorite,
  isOwner,
  estatus,
  tipo,
  sePuedeCompartir = true,
}: GalleryTopBarProps) {
  const router = useRouter();
  const volverOSalir = useVolverOSalir();
  const searchParams = useSearchParams();
  const [reportOpen, setReportOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Solo la usa quien vende, y solo si la abre: su codigo se baja al tocarla, no con la ficha.
  const [EnlaceYQr, setEnlaceYQr] = useState<HojaDeEnlace | null>(null);
  const [enlaceAbierto, setEnlaceAbierto] = useState(false);
  const bajandoEnlace = useRef(false);
  const [statusPending, startStatusTransition] = useTransition();
  const togglingStatus = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  // El dialogo de borrar devuelve el foco al disparador del menu al cerrar.
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const { pedirSesion } = useMuroSesion();

  useEffect(() => {
    menuTriggerRef.current =
      menuRef.current?.querySelector<HTMLButtonElement>(`button[aria-label="${ETIQUETA_OPCIONES}"]`) ?? null;
  });

  const seVe = estatus === "disponible";

  function cambiarEstado(nuevo: "disponible" | "pausado" | "agotado") {
    if (togglingStatus.current || statusPending) return;
    togglingStatus.current = true;
    startStatusTransition(async () => {
      try {
        const res = await sinLanzar(toggleProductStatus(productId, nuevo));
        if (res && "error" in res && res.error) {
          avisarError(res.error);
          return;
        }
        if (nuevo === "agotado") toast.success(AVISO_AGOTADA, { duration: 8000 });
        router.refresh();
      } finally {
        togglingStatus.current = false;
      }
    });
  }

  async function handleShare() {
    if (typeof window === "undefined") return;
    const shareUrl = new URL(window.location.pathname, window.location.origin).href;
    if (typeof navigator !== "undefined" && "share" in navigator) {
      try {
        await navigator.share({ title: productTitle, url: shareUrl });
        return;
      } catch (error) {
        // Cerro la hoja: no queria compartir, asi que no se copia nada.
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success("Enlace copiado");
    } catch {
      toast.error("No se pudo copiar el enlace");
    }
  }

  /** Con next/dynamic, si el archivo no llegaba se caia la ficha entera: aqui se dice, y se puede volver a tocar. */
  async function abrirEnlaceYQr() {
    if (bajandoEnlace.current) return;
    if (EnlaceYQr) return setEnlaceAbierto(true);
    bajandoEnlace.current = true;
    let aviso: string | number | undefined;
    const espera = setTimeout(() => { aviso = toast.loading("Abriendo enlace y QR…"); }, ESPERA_ANTES_DE_AVISAR_MS);
    try {
      const hoja = await import("./enlace-y-qr");
      setEnlaceYQr(() => hoja.EnlaceYQr);
      setEnlaceAbierto(true);
      if (aviso !== undefined) toast.dismiss(aviso);
    } catch {
      toast.error("No se pudo abrir. Revisa tu conexión e inténtalo de nuevo.", { id: aviso });
    } finally {
      clearTimeout(espera);
      bajandoEnlace.current = false;
    }
  }

  function volver() {
    if (isOwner && searchParams.get("from") === "publication") {
      router.replace("/perfil?tab=products");
    } else {
      volverOSalir();
    }
  }

  /**
   * La app iOS abre el menu con un pointerdown SINTETICO sobre el boton web
   * oculto (asi abria el menu de Radix). La hoja abre con click: se
   * traduce. Solo para eventos sinteticos: el dedo real ya hace click.
   */
  function abrirDesdeLaAppIOS(event: PointerEvent<HTMLDivElement>) {
    if (event.nativeEvent.isTrusted) return;
    const boton = (event.target as HTMLElement).closest<HTMLButtonElement>(
      `button[aria-label="${ETIQUETA_OPCIONES}"]`,
    );
    boton?.click();
  }

  const opciones: PublicationOption[] = isOwner
    ? [
        {
          label: "Editar publicación",
          icon: <Pencil aria-hidden="true" />,
          onSelect: () => router.push(`/vender/${productId}/editar`),
        },
        {
          label: seVe ? "Ocultar publicación" : "Mostrar publicación",
          icon: seVe ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />,
          disabled: statusPending,
          onSelect: () => cambiarEstado(seVe ? "pausado" : "disponible"),
        },
        ...(seVe && tipo === "producto" ? [{
          label: "Marcar agotada",
          icon: <PackageX aria-hidden="true" />,
          disabled: statusPending,
          onSelect: () => cambiarEstado("agotado"),
        }] : []),
        ...(sePuedeCompartir ? [{
          label: "Compartir",
          icon: <Share2 aria-hidden="true" />,
          onSelect: () => void handleShare(),
        }, {
          label: "Enlace y QR",
          icon: <QrCode aria-hidden="true" />,
          onSelect: () => void abrirEnlaceYQr(),
          afterClose: true,
        }] : []),
        {
          label: "Eliminar publicación",
          icon: <Trash2 aria-hidden="true" />,
          destructive: true,
          disabled: statusPending,
          onSelect: () => setDeleteOpen(true),
          afterClose: true,
        },
      ]
    : [
        ...(sePuedeCompartir ? [{
          label: "Compartir",
          icon: <Share2 aria-hidden="true" />,
          onSelect: () => void handleShare(),
        }] : []),
        {
          label: "Reportar publicación",
          afterClose: true,
          icon: <Flag aria-hidden="true" />,
          onSelect: () => {
            // El aviso llega ANTES de escribir, no despues: sin sesion, el
            // modal dejaba elegir motivo y redactar, y al enviar moria en un
            // 401 sin salida a login.
            if (!pedirSesion("Inicia sesión para reportar contenido")) return;
            setReportOpen(true);
          },
        },
      ];

  return (
    <>
      <div
        // data-cromo-galeria: la app iOS busca AQUI el regreso, el favorito y
        // las opciones para sustituirlos por vidrio nativo (CromoNativo.swift).
        data-cromo-galeria=""
        className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between px-4"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)" }}
      >
        <Button
          icon={<ChevronLeft aria-hidden="true" strokeWidth={2.4} />}
          aria-label="Volver"
          onClick={volver}
          // regresar-flotante: contrato con la app iOS (ver arriba); el
          // material lo pone glisse (globals.css, LIQUID GLASS).
          className="regresar-flotante boton-vidrio-44 pointer-events-auto"
        />

        <Glass className="capsula-vidrio pointer-events-auto flex h-11 w-[92px] items-center justify-between rounded-full px-0.5">
          <FavoriteButton
            productId={productId}
            initialFavorite={isFavorite}
            variant="vidrio"
          />
          <div ref={menuRef} className="flex" onPointerDownCapture={abrirDesdeLaAppIOS}>
            <PublicationOptionsSheet
              trigger={(
                <button type="button" aria-label={ETIQUETA_OPCIONES} className="grid size-11 place-items-center rounded-full bg-transparent text-fg active:bg-[color:var(--lg-selection)]">
                  <MoreHorizontal size={20} aria-hidden="true" />
                </button>
              )}
              options={opciones}
            />
          </div>
        </Glass>
      </div>

      {isOwner && <DeleteListingDialog productId={productId} open={deleteOpen} onOpenChange={setDeleteOpen} triggerRef={menuTriggerRef} />}

      {/* Las dos hojas se pintan en body: esta barra cuelga de la franja fija de la ficha (sticky z-30), que encierra
          la capa de lo que lleva dentro, y los botones de abajo (sticky-cta) les quedaban encima. */}
      {isOwner && EnlaceYQr && createPortal(
        <EnlaceYQr open={enlaceAbierto} onClose={() => setEnlaceAbierto(false)} estatus={estatus} />,
        document.body,
      )}

      {!isOwner && reportOpen && createPortal(
        <ReportModal
          open
          onClose={() => setReportOpen(false)}
          targetType="listing"
          targetId={productId}
          targetLabel={productTitle}
        />,
        document.body,
      )}
    </>
  );
}
