import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { Suspense } from "react";
import { CampaignAttribution } from "@/components/auth/campaign-attribution";
import { Inter, Outfit } from "next/font/google";
import { ThemeProvider } from "next-themes";
import { ThemeColorSync } from "@/components/shared/theme-color-sync";
import { CapacitorInit } from "@/components/capacitor-init";
import { CapacitorSentryInit } from "@/components/capacitor-sentry-init";
import { PushNotificationInit } from "@/components/push-notification-init";
import { OAuthUrlListener } from "@/components/auth/oauth-url-listener";
import { EspejoDeTokens } from "@/components/cuentas/espejo-de-tokens";
import { OfflineDetector } from "@/components/offline-detector";
import { PresenciaPanelCapture } from "@/components/metricas/presencia-panel-capture";
import { InteraccionesSesionCapture } from "@/components/metricas/interacciones-sesion-capture";
import { RegistroServiceWorker } from "@/components/registro-service-worker";
import { RuedaEnNumeros } from "@/components/rueda-en-numeros";
import { AvisoSobreVentana } from "@/components/aviso-sobre-ventana";
import { Toaster } from "sonner";
import { origenSupabasePreconnect } from "@/lib/supabase/origen-preconnect";
import "@/lib/net/acciones-en-todas";
// La hoja de glisse va en el HTML del servidor: glisse tambien la inyecta en
// tiempo de ejecucion, pero eso llega despues de hidratar, y hasta entonces
// la barra inferior y el header se pintaban sin estilos (sus etiquetas,
// triplicadas a proposito para la lente, se veian las tres). Va ANTES de
// globals.css para que los ajustes de VICINO ganen los empates.
import "glisse/styles.css";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  display: "swap",
});

/**
 * Dominio canonico. Sale de la variable de entorno para que un preview no
 * se declare canonico de si mismo, con vicinomarket.com como respaldo.
 */
const SITIO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

export const metadata: Metadata = {
  // Sin metadataBase, Next resuelve las rutas relativas de openGraph contra
  // el host que sirve. Y hay DOS: startup-marketplace-web.vercel.app responde
  // 200 con la app completa (comprobado el 26-ago-2026; la documentacion de
  // este repo llevaba meses afirmando que era un 308, y no lo es).
  metadataBase: new URL(SITIO),
  // Canonical que se apunta a si mismo: cada ruta declara su propia URL bajo
  // el dominio canonico, se sirva desde donde se sirva. Es lo que le dice a
  // los buscadores cual de los dos hosts cuenta.
  alternates: { canonical: "./" },
  title: {
    default: "VICINO — Tu mercado de confianza",
    template: "%s — VICINO",
  },
  description:
    "VICINO — Compra y vende con confianza. Marketplace para PyMEs, emprendedores y profesionales en México.",
  icons: {
    icon: [
      { url: "/icons/icon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-96.png", sizes: "96x96", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  openGraph: {
    title: "VICINO — Compra y vende con confianza",
    description:
      "Marketplace para PyMEs, emprendedores y profesionales en México.",
    siteName: "VICINO",
    locale: "es_MX",
    type: "website",
    images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "VICINO" }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/og-image.jpg"],
  },
  manifest: "/manifest.json",
  // El iPhone convierte en enlaces los numeros que parecen telefonos, antes de que React
  // cargue: el texto deja de coincidir con el del servidor y la pantalla se repinta entera.
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFF8F0" },
    // Los dos valores son los de --bg en globals.css (:33 y :83). El oscuro
    // decia #0A0F0E y el fondo oscuro real es #050907: una costura visible
    // entre la barra del navegador y la pagina.
    //
    // Estas dos entradas siguen al SISTEMA y solo sirven para el instante
    // anterior a que corra theme-init.js. A partir de ahi manda el meta sin
    // `media` que inyecta ese script, y que ThemeColorSync mantiene al dia
    // cuando la persona cambia de tema.
    { media: "(prefers-color-scheme: dark)", color: "#050907" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const origenSupabase = origenSupabasePreconnect();
  return (
    <html
      lang="es"
      // Next quita el desplazamiento suave (globals.css) al cambiar de página: sin esto, la nueva abre deslizándose.
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${outfit.variable} h-full`}
      suppressHydrationWarning
    >
      <head>
        {/* A3 sub-fase 3.5: preconnect a Supabase para que el handshake TLS
            empiece antes de que el cliente supabase-js dispare su primera
            request (auth getUser, storage signed URL, REST). crossOrigin
            anonymous es OBLIGATORIO: el TLS connection pool segmenta por el
            atributo crossorigin, y supabase-js manda requests CORS desde el
            browser, asi que sin crossOrigin la conexion preconectada NO se
            reusa. El origen sale de NEXT_PUBLIC_SUPABASE_URL (preconnect no
            soporta wildcards): cada entorno preconecta a su propio proyecto.
            Sin URL valida no se pinta el link. */}
        {origenSupabase && (
          <link
            rel="preconnect"
            href={origenSupabase}
            crossOrigin="anonymous"
          />
        )}
        <Script src="/theme-init.js" strategy="beforeInteractive" />
      </head>
      <body className="min-h-full flex flex-col font-sans antialiased bg-background text-foreground">
        <ThemeProvider
          // "class" es el tema de la app (Tailwind y CromoNativo.swift leen
          // .dark en <html>); "data-theme" es el que sigue glisse para pintar
          // su vidrio claro u oscuro. Sin el, glisse seguia al SISTEMA: con el
          // telefono en oscuro y VICINO en claro, el vidrio salia oscuro.
          attribute={["class", "data-theme"]}
          defaultTheme="light"
          enableSystem={true}
          storageKey="vicino-theme"
          disableTransitionOnChange
        >
          <ThemeColorSync />
          <CapacitorInit />
          <CapacitorSentryInit />
          <PushNotificationInit />
          <OAuthUrlListener />
          {process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true" && (
            <Suspense fallback={null}><CampaignAttribution /></Suspense>
          )}
          <EspejoDeTokens />
          <OfflineDetector />
          {process.env.VICINO_ADMIN_PRESENCE_ENABLED !== "false" && <PresenciaPanelCapture />}
          {process.env.NEXT_PUBLIC_VICINO_INTERACCIONES_SESION_ENABLED !== "false" && (
            <Suspense fallback={null}><InteraccionesSesionCapture /></Suspense>
          )}
          <RegistroServiceWorker />
          <RuedaEnNumeros />
          <AvisoSobreVentana />
          {children}
          <Toaster richColors position="bottom-center" />
        </ThemeProvider>
      </body>
    </html>
  );
}
