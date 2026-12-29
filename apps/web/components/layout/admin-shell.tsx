import Link from "next/link";
import { Glass } from "glisse";
import { Home, KeyRound } from "lucide-react";
import { AdminSidebar } from "./admin-sidebar";

export function AdminShell({
  children,
  esAdmin = false,
}: {
  children: React.ReactNode;
  esAdmin?: boolean;
}) {
  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-1 flex-col px-4 pb-(--bottom-nav-h) pt-[max(1.5rem,env(safe-area-inset-top))] sm:px-6 md:py-8">
      <div className="mb-6 flex items-center gap-3 md:mb-8">
        <Link href="/" aria-label="Volver al inicio" className="shrink-0 rounded-full">
          <Glass className="regresar vidrio-plano grid size-11 place-items-center rounded-full">
            <Home className="size-5" aria-hidden="true" />
          </Glass>
        </Link>
        <span className="font-[Georgia,serif] text-2xl italic leading-tight text-fg sm:text-3xl">
          {esAdmin ? "Panel de admin" : "Panel de moderación"}
        </span>
        {esAdmin ? (
          <Link href="/admin/segundo-factor" prefetch={false} className="ml-auto shrink-0 rounded-full">
            <Glass className="regresar vidrio-plano flex h-11 min-w-11 items-center justify-center gap-2 rounded-full text-sm font-medium sm:px-4">
              <KeyRound className="size-5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Segundo factor</span>
            </Glass>
          </Link>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-6 md:flex-row lg:gap-10">
        <aside className="shrink-0 md:w-52 lg:w-60">
          <AdminSidebar esAdmin={esAdmin} />
        </aside>
        <main className="admin-contenido flex min-w-0 flex-1 flex-col md:rounded-3xl md:border md:border-border/40 md:bg-card md:p-6 md:shadow-sm lg:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
