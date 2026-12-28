"use client";

import { publicProfileName } from "@vicino/shared";

import { useEffect, useState } from "react";
import { Calendar, Clock, ChevronRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { citaPasada } from "@/lib/citas/pasada";
import { publicacionesDeCitas } from "@/lib/citas/publicaciones";
import { diaAnterior, partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { reportarError } from "@/lib/observability/reportar";
import Link from "next/link";

interface Appointment {
  id: string;
  appointment_date: string;
  appointment_start: string;
  otherName: string;
  productTitle: string;
  isPast: boolean;
}

const DIAS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

export function WeeklyAppointmentsWidget() {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [fallo, setFallo] = useState(false);

  useEffect(() => {
    (async () => {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setLoading(false); return; }

      const now = new Date();
      const ahora = partesEnPuebla(now.toISOString());
      const weekLater = partesEnPuebla(new Date(now.getTime() + 7 * 86400000).toISOString()).fecha;

      const { data, error } = await supabase
        .from("appointments")
        .select("id, appointment_date, appointment_start, appointment_end, buyer_id, seller_id, products_services(titulo), buyer:profiles!buyer_id(nombre, es_vendedor, seller_type, nombre_negocio), seller:profiles!seller_id(nombre, es_vendedor, seller_type, nombre_negocio)")
        .or(`buyer_id.eq.${user.id},seller_id.eq.${user.id}`)
        // Desde ayer: la de 23:30 a 00:30 sigue en curso pasada la medianoche.
        .gte("appointment_date", diaAnterior(ahora.fecha))
        .lte("appointment_date", weekLater)
        .eq("status", "confirmed")
        .order("appointment_date", { ascending: true })
        .order("appointment_start", { ascending: true });

      if (error) {
        reportarError(error, { tags: { action: "citas_de_la_semana" } });
        setFallo(true);
      }
      if (data) {
        // El tope va despues de quitar las de ayer que ya terminaron: van primero y lo llenarian.
        const citas = data.filter((a) => a.appointment_date >= ahora.fecha || !citaPasada(a, ahora)).slice(0, 8);
        const ocultas = await publicacionesDeCitas(supabase, citas);
        setAppointments(citas.map((a) => {
          const prod = Array.isArray(a.products_services) ? a.products_services[0] : a.products_services;
          const isBuyer = a.buyer_id === user.id;
          const other = isBuyer
            ? (Array.isArray(a.seller) ? a.seller[0] : a.seller)
            : (Array.isArray(a.buyer) ? a.buyer[0] : a.buyer);
          return {
            id: a.id,
            appointment_date: a.appointment_date,
            appointment_start: a.appointment_start,
            otherName: publicProfileName(other),
            productTitle: (prod ?? ocultas.get(a.id))?.titulo ?? "Servicio",
            isPast: citaPasada(a, ahora),
          };
        }));
      }
      setLoading(false);
    })();
  }, []);

  if (loading || (appointments.length === 0 && !fallo)) return null;

  return (
    <aside className="hidden xl:block w-72 sticky top-20 self-start">
      <div className="bg-card rounded-2xl border border-border p-4">
        <div className="flex items-center gap-2 mb-3">
          <Calendar className="w-4 h-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold text-foreground">Citas esta semana</h3>
        </div>
        {fallo ? (
          <p className="text-xs text-muted-foreground">No pudimos cargar tus citas.</p>
        ) : (
          <ul className="space-y-2">
            {appointments.map((a) => {
              const d = new Date(`${a.appointment_date}T12:00:00`);
              const dia = DIAS[d.getDay()] ?? "";
              const dayNum = d.getDate();
              const [h, m] = a.appointment_start.split(":");
              const hr = parseInt(h ?? "0");
              const ampm = hr >= 12 ? "PM" : "AM";
              const h12 = hr % 12 === 0 ? 12 : hr % 12;
              return (
                <li key={a.id} className="rounded-xl p-2 -mx-1 hover:bg-muted transition-colors">
                  <p className="text-xs font-medium text-foreground">
                    {dia} {dayNum} | {h12}:{m} {ampm}
                    {a.isPast && <span className="text-muted-foreground ml-1">(Pasada)</span>}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">
                    {a.otherName} · {a.productTitle}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <Link
          href="/citas"
          className="flex items-center justify-center gap-1 mt-3 pt-3 border-t border-border text-xs font-medium text-brand-texto hover:underline transition-colors"
        >
          Ver todas mis citas
          <ChevronRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </aside>
  );
}
