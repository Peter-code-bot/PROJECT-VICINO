import * as Sentry from "@sentry/nextjs";
import { sanearBreadcrumb, sanearEvento } from "./lib/observability/saneo-ubicacion";

Sentry.init({
  dsn: process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.VERCEL_ENV ?? "development",
  // Release: el SHA del commit desplegado. Lo inyecta next.config.ts. Sin esto
  // ningun evento de produccion es atribuible a un despliegue, y "que se rompio
  // hoy" no se puede contestar.
  release: process.env.NEXT_PUBLIC_RELEASE,
  // Al 0.05 solo se veia 1 de cada 20 navegaciones, insuficiente para
  // sacar una linea base. onRouterTransitionStart ya esta exportado en
  // instrumentation-client, asi que cada navegacion del App Router emite
  // una transaccion `navigation` cuya duracion ES el hueco entre el toque
  // y la pantalla nueva: la metrica exacta del problema. Subirlo no cambia
  // el comportamiento de la app, solo cuanto se mide. Bajar a ~0.2 cuando
  // haya volumen real: el plan gratis da 5M spans/mes.
  tracesSampleRate: 1.0,
  // Los mismos ganchos que el servidor (sentry.server.config.ts): una ruta que
  // corra en el runtime edge recibe la misma URL con query (coordenadas, la
  // busqueda de /admin/users?q=...), las cabeceras x-vercel-ip-* y las
  // cookies. Hoy ninguna ruta declara runtime "edge" y el proxy de Next 16
  // corre en Node, pero si una lo hiciera mandaria todo eso tal cual.
  // saneo-ubicacion.ts no usa nada de Node, asi que funciona en los dos.
  beforeBreadcrumb: sanearBreadcrumb,
  beforeSend: sanearEvento,
  beforeSendTransaction: sanearEvento,
});
