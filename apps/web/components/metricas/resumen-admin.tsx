import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { formatPrice } from "@vicino/shared";
import { InfoMetrica } from "./info-metrica";
import { PresenciaPanel } from "./presencia-panel";
import type { PresenciaPanel as Presencia } from "@/lib/admin/actividad-panel";

const formato = new Intl.NumberFormat("es-MX");
const cifra = (valor: number | null) => valor === null ? "—" : formato.format(valor);
const tarjeta = "grid content-start gap-1 rounded-2xl border border-border/55 bg-muted/30 px-3 pb-3 pt-1 sm:px-4";

export function ResumenAdmin({ presencia, cuentas, vendedores, notaComunidad, ayer, ventasMes }: {
  presencia: Presencia;
  cuentas: number | null;
  vendedores: number | null;
  notaComunidad?: string;
  ayer: number | null;
  ventasMes: number | null;
}) {
  return (
    <section className="space-y-2" aria-labelledby="resumen-admin">
      <h1 id="resumen-admin" className="text-xl font-heading font-semibold">Resumen</h1>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className={tarjeta}>
          <PresenciaPanel inicial={presencia} />
        </div>
        <div className={tarjeta}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Cuentas registradas</h2>
            <InfoMetrica titulo="Cuentas registradas">
              Total de perfiles registrados. Modo Vendedor cuenta los perfiles que lo tienen habilitado. {notaComunidad ?? "El conteo aplica las exclusiones de cuentas de prueba configuradas para Comunidad."}
            </InfoMetrica>
          </div>
          <Link href="/admin/users" prefetch={false} className="flex min-w-0 items-baseline justify-between gap-2 rounded-md">
            <span className="sr-only">Ver cuentas registradas</span>
            <span className="text-[2.625rem] font-heading font-semibold leading-none tracking-tight tabular-nums">{cifra(cuentas)}</span>
            <span className="inline-flex items-center gap-0.5 text-right text-xs text-muted-foreground">
              {vendedores === null ? "Modo Vendedor sin datos" : `${cifra(vendedores)} con Modo Vendedor`}
              <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
            </span>
          </Link>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:gap-3">
        <div className="rounded-xl border border-border/55 bg-card px-3 py-2">
          <dt className="text-xs text-muted-foreground">Activos ayer</dt>
          <dd className="text-2xl font-heading font-semibold tabular-nums">{cifra(ayer)}</dd>
        </div>
        <div className="rounded-xl border border-border/55 bg-card px-3 py-2">
          <dt className="text-xs text-muted-foreground">Ventas del mes</dt>
          <dd className="text-2xl font-heading font-semibold tabular-nums">{cifra(ventasMes)}</dd>
        </div>
      </dl>
    </section>
  );
}

export function PorAtender({ verificaciones, disputas, reportes }: {
  verificaciones: number | null; disputas: number | null; reportes: number | null;
}) {
  const tareas = [
    { titulo: "Verificaciones pendientes", cantidad: verificaciones, ruta: "/admin/verifications" },
    { titulo: "Disputas abiertas", cantidad: disputas, ruta: "/admin/disputes" },
    { titulo: "Reportes por revisar", cantidad: reportes, ruta: "/admin/moderation" },
  ];

  return (
    <section className="space-y-2" aria-labelledby="por-atender">
      <h2 id="por-atender" className="text-xl font-heading font-semibold">Por atender</h2>
      <ul className="divide-y divide-border/55 rounded-2xl border border-border/55 bg-card" aria-label="Cola administrativa">
        {tareas.map(({ titulo, cantidad, ruta }) => (
          <li key={ruta}>
            <Link href={ruta} prefetch={false} className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 rounded-xl px-3 py-1.5 text-sm hover:bg-muted/45">
              <span>{titulo}</span>
              <b className="min-w-7 rounded-full bg-muted px-2 py-1 text-center text-xs tabular-nums">{cifra(cantidad)}</b>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function InventarioVentas({ publicaciones, ventas, volumen }: {
  publicaciones: number | null; ventas: number | null; volumen: number | null;
}) {
  return (
    <section className="space-y-2" aria-labelledby="inventario-ventas">
      <h2 id="inventario-ventas" className="text-xl font-heading font-semibold">Inventario y ventas</h2>
      <p className="text-xs text-muted-foreground">Sin contar las cuentas internas ni las publicaciones ocultas. «Ventas del mes» sigue el mismo criterio.</p>
      <dl className="divide-y divide-border/55 rounded-2xl border border-border/55 bg-card">
        <div className="flex min-h-14 items-center justify-between gap-2 p-3">
          <dt className="text-sm font-semibold">Publicaciones disponibles<span className="block text-xs font-normal text-muted-foreground">Productos y servicios</span></dt>
          <dd className="text-2xl font-heading font-semibold tabular-nums">{cifra(publicaciones)}</dd>
        </div>
        <div className="flex min-h-14 items-center justify-between gap-2 p-3">
          <dt className="text-sm font-semibold">Ventas históricas<span className="block text-xs font-normal text-muted-foreground">{volumen === null ? "Volumen no disponible" : `${formatPrice(volumen)} MXN`}</span></dt>
          <dd className="text-2xl font-heading font-semibold tabular-nums">{cifra(ventas)}</dd>
        </div>
      </dl>
    </section>
  );
}
