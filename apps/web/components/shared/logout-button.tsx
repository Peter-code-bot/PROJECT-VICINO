"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useLogout } from "@/hooks/use-logout";
import { LogOut } from "lucide-react";
import { cn } from "@/lib/utils";

interface LogoutButtonProps {
  userId: string;
  variant?: "default" | "sidebar" | "mobile";
  className?: string;
}

export function LogoutButton({ userId, variant = "default", className }: LogoutButtonProps) {
  const [loading, setLoading] = useState(false);
  const logout = useLogout(userId);

  async function handleLogout() {
    setLoading(true);
    const result = await logout();
    if (result.error) {
      toast.error(result.error);
      setLoading(false);
    }
  }

  if (variant === "sidebar") {
    return (
      <button
        onClick={handleLogout}
        disabled={loading}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-[color:var(--danger)] transition-colors hover:bg-[rgba(255,59,48,0.08)]",
          className
        )}
      >
        <LogOut className="h-4 w-4" />
        {loading ? "Cerrando..." : "Cerrar sesión"}
      </button>
    );
  }

  if (variant === "mobile") {
    return (
      <button
        onClick={handleLogout}
        disabled={loading}
        className={cn(
          "flex min-w-[56px] flex-col items-center gap-0.5 px-1 py-2 text-[color:var(--danger)]",
          className
        )}
      >
        <LogOut className="h-5 w-5" />
        <span className="text-[10px] font-medium">{loading ? "..." : "Salir"}</span>
      </button>
    );
  }

  return (
    <button
      onClick={handleLogout}
      disabled={loading}
      className={cn(
        "flex w-full items-center justify-center gap-2 rounded-xl bg-[color:var(--card)] px-4 py-3 text-sm font-medium text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)] transition-colors hover:bg-[rgba(255,59,48,0.06)] disabled:opacity-50",
        className
      )}
    >
      <LogOut className="h-4 w-4" />
      {loading ? "Cerrando sesión..." : "Cerrar sesión"}
    </button>
  );
}
