"use client";

import dynamic from "next/dynamic";
import { SkeletonPanel } from "@/components/shared/loading-skeletons";
import { bajarPestana } from "@/components/home/pestana-diferida";

/**
 * recharts pesa 379.377 B sin comprimir (112.827 B gzip) y es el 43 % de los
 * bytes de esta ruta. Con el import estatico viajaba en el chunk de la pagina,
 * asi que el vendedor no veia NADA —ni los numeros, que ya vienen resueltos del
 * servidor— hasta que terminaba de bajarse la libreria de graficas.
 *
 * Cargandolo asi, las cifras y las tablas se pintan de inmediato y la grafica
 * aterriza despues, sobre su esqueleto. Es el unico sitio del repo que importa
 * recharts, comprobado con grep, asi que el chunk sale limpio.
 *
 * Va en su archivo porque la pagina es de servidor, y lo que se dice cuando la
 * descarga falla (con su «Reintentar») es del navegador.
 */
const bajarGraficas = bajarPestana(() => import("./analytics-charts").then((m) => m.AnalyticsCharts), {
  aviso: "No pudimos cargar tus gráficas. Revisa tu conexión e intenta de nuevo.",
  action: "estadisticas",
});

export const GraficasDiferidas = dynamic(bajarGraficas, {
  loading: () => <SkeletonPanel etiqueta="Cargando las graficas" />,
});
