import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AdminSidebar } from "@/components/layout/admin-sidebar";
import Link from "next/link";
import { Glass } from "glisse";
import { Home } from "lucide-react";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/admin");

  const { data: adminRole } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id)
    .eq("role", "admin")
    .maybeSingle();

  if (!adminRole) redirect("/");

  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-1 flex-col px-4 pb-(--bottom-nav-h) pt-[max(1.5rem,env(safe-area-inset-top))] sm:px-6 md:py-8">
      <div className="mb-6 flex items-center gap-3 md:mb-8">
        <Link href="/" aria-label="Volver al inicio" className="shrink-0 rounded-full">
          <Glass className="regresar vidrio-plano grid size-11 place-items-center rounded-full">
            <Home className="size-5" aria-hidden="true" />
          </Glass>
        </Link>
        <span className="font-[Georgia,serif] text-2xl italic leading-tight text-fg sm:text-3xl">Panel de admin</span>
      </div>

      <div className="flex flex-1 flex-col gap-6 md:flex-row lg:gap-10">
        <aside className="shrink-0 md:w-52 lg:w-60">
          <AdminSidebar />
        </aside>
        <main className="flex min-w-0 flex-1 flex-col md:rounded-3xl md:border md:border-border/40 md:bg-card md:p-6 md:shadow-sm lg:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
