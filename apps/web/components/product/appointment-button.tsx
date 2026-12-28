"use client";

import { useState } from "react";
import { Calendar } from "lucide-react";
import type { DiasDeAtencion } from "@/lib/citas/dias-de-atencion";
import { AppointmentScheduler } from "./appointment-scheduler";

interface AppointmentButtonProps {
  product: {
    id: string;
    titulo: string;
    creador_id: string;
    appointment_start_time: string;
    appointment_end_time: string;
    appointment_duration_minutes: number;
    appointment_days?: DiasDeAtencion;
  };
}

export function AppointmentButton({ product }: AppointmentButtonProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex items-center justify-center gap-2 w-full rounded-full py-3.5 bg-primary text-primary-foreground font-semibold text-sm uppercase tracking-wide hover:bg-primary/90 active:scale-[0.98] transition-all duration-200"
      >
        <Calendar className="h-4 w-4" />
        Agendar cita
      </button>
      <AppointmentScheduler product={product} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
