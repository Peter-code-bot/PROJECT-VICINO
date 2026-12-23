import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { User, UserX, Shield, Bell, Stamp, CreditCard, Link2, HelpCircle } from "lucide-react";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { LogoutSection } from "./logout-section";
import { DeleteAccountSection } from "./delete-account-section";
import { SalirDeTodasSection } from "@/components/cuentas/salir-de-todas-section";
import { CuentasGuardadasSection } from "@/components/cuentas/cuentas-guardadas-section";

interface ConfiguracionPageProps {
  /** `eliminar`: la cuenta cuya baja quedo a medias al salir a identificarse. */
  searchParams: Promise<{ eliminar?: string | string[] }>;
}

export default async function ConfiguracionPage({ searchParams }: ConfiguracionPageProps) {
  const { eliminar } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/configuracion");

  // Cobros con tarjeta: solo con la bandera y para vendedores del piloto. Con la
  // bandera apagada ni se consulta (la tabla puede no existir todavia). Un
  // error al leer esconde la entrada: la pantalla vuelve a comprobarlo.
  let cobrosConTarjeta = false;
  if (pagosHabilitado()) {
    const { data: cuentaPagos } = await supabase
      .from("pagos_cuentas_vendedor")
      .select("habilitado_piloto")
      .eq("user_id", user.id)
      .maybeSingle();
    cobrosConTarjeta = cuentaPagos?.habilitado_piloto === true;
  }

  // Mis redes: con la bandera y para quien vende. Igual que arriba, apagada no se
  // consulta y un error al leer solo esconde la entrada.
  let misRedes = false;
  if (CONECTAR_REDES_ACTIVO) {
    const { data: perfil } = await supabase.from("profiles").select("es_vendedor").eq("id", user.id).maybeSingle();
    misRedes = perfil?.es_vendedor === true;
  }

  return (
    <div className="mx-auto max-w-lg space-y-6 px-4 py-8 animate-fade-in-up">
      <div>
        <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--fg)]">
          Tu cuenta
        </div>
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">
          Configuración
        </h1>
      </div>

      <section className="space-y-2">
        <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-[color:var(--fg-dim)]">
          Cuenta
        </h2>
        <div className="overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
          <Link
            href="/configuracion/notificaciones"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <Bell className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Notificaciones</span>
          </Link>
          <Link
            href="/perfil/editar"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <User className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Editar perfil</span>
          </Link>
          <Link
            href="/tarjetas"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <Stamp className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Mis tarjetas de lealtad</span>
          </Link>
          {cobrosConTarjeta && (
            <Link
              href="/vender/pagos"
              className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
            >
              <CreditCard className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
              <span className="flex-1">Cobros con tarjeta</span>
            </Link>
          )}
          {misRedes && (
            <Link
              href="/vender/redes"
              className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
            >
              <Link2 className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
              <span className="flex-1">Mis redes</span>
            </Link>
          )}
          <Link
            href="/configuracion/bloqueados"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <UserX className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Personas bloqueadas</span>
          </Link>
          <Link
            href="/centro-de-ayuda"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors shadow-[inset_0_-1px_0_0_var(--border)] hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <HelpCircle className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Centro de ayuda</span>
          </Link>
          <Link
            href="/privacidad"
            className="flex items-center gap-3 px-4 py-3 text-sm text-[color:var(--fg)] transition-colors hover:bg-[color:var(--bg-elev-2)]/60"
          >
            <Shield className="h-4 w-4 shrink-0 text-[color:var(--fg)]" />
            <span className="flex-1">Política de privacidad</span>
          </Link>
        </div>
      </section>

      <CuentasGuardadasSection userId={user.id} />

      {/* Cerrar sesion y eliminar cuenta, juntas en el mismo grupo que
          "Cuenta" (pedido de Pedro, 27-sep): antes eran dos botones sueltos.
          Cada confirmacion se abre dentro del grupo. */}
      <section className="space-y-2">
        <h2 id="sesion-configuracion-titulo" tabIndex={-1} className="px-1 text-xs font-semibold uppercase tracking-wider text-[color:var(--fg-dim)]">
          Sesión
        </h2>
        <div className="overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
          <LogoutSection agrupado userId={user.id} />
          {/* Solo con mas de una cuenta guardada en el telefono (cambio de cuenta). */}
          <SalirDeTodasSection agrupado userId={user.id} />
          <DeleteAccountSection
            key={user.id}
            agrupado
            userId={user.id}
            correo={user.email ?? null}
            pendiente={typeof eliminar === "string" ? eliminar : undefined}
          />
        </div>
      </section>
    </div>
  );
}
