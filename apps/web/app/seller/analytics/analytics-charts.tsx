"use client";

import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

interface AnalyticsChartsProps {
  dailyData: Array<{ date: string; ventas: number }>;
  topProducts: Array<{ id: string; name: string; ventas: number }>;
}

/** «22 dic». El dia ya viene cortado en hora de Puebla: en UTC no se vuelve a mover. */
const diaCorto = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
const fechaCorta = (dia: unknown) => diaCorto.format(new Date(`${String(dia)}T00:00:00Z`));

export function AnalyticsCharts({
  dailyData,
  topProducts,
}: AnalyticsChartsProps) {
  // El eje de productos va por id: con dos titulos iguales, el recuadro de
  // recharts daria siempre la cifra del primero.
  const tituloDe = (id: unknown) => topProducts.find((producto) => producto.id === id)?.name ?? "";

  return (
    <div className="space-y-8">
      {/* Daily sales */}
      <div className="space-y-3">
        <h2 className="text-sm font-medium">Ventas por día (últimos 30 días)</h2>
        {dailyData.length > 0 ? (
          <div className="h-64 overflow-hidden">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dailyData}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 10 }}
                  tickFormatter={fechaCorta}
                />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{ fontSize: 12, backgroundColor: 'var(--sidebar-bg)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: '8px' }}
                  labelFormatter={fechaCorta}
                  cursor={{ fill: 'var(--bg-elev-2)', opacity: 0.4 }}
                />
                <Line
                  type="monotone"
                  dataKey="ventas"
                  stroke="var(--fg)"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground py-8 text-center">
            Sin ventas en los últimos 30 días
          </p>
        )}
      </div>

      {/* Top products */}
      <div className="space-y-3">
        <h2 className="text-sm font-medium">Productos más vendidos</h2>
        {topProducts.length > 0 ? (
          <div className="h-64 overflow-hidden">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topProducts} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis type="number" tick={{ fontSize: 10 }} allowDecimals={false} />
                <YAxis
                  type="category"
                  dataKey="id"
                  tick={{ fontSize: 10 }}
                  tickFormatter={tituloDe}
                  width={120}
                />
                <Tooltip 
                  contentStyle={{ fontSize: 12, backgroundColor: 'var(--sidebar-bg)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: '8px' }}
                  labelFormatter={tituloDe}
                  cursor={{ fill: 'var(--bg-elev-2)', opacity: 0.4 }}
                />
                <Bar dataKey="ventas" fill="var(--fg)" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground py-8 text-center">
            Sin datos de productos
          </p>
        )}
      </div>
    </div>
  );
}
