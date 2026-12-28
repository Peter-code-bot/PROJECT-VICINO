"use client";

import { startTransition, useRef, useState } from "react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { conTope } from "@/lib/auth/con-tope";
import { sinLanzar } from "@/lib/sin-lanzar";
import { createCoupon } from "../actions";

export function CouponForm() {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false);

  async function handleSubmit(formData: FormData) {
    // Apagar el botón no basta: por `action` React no lo pinta hasta que la acción termina.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setError("");
    setLoading(true);
    const result = await sinLanzar(
      conTope(createCoupon(formData)),
      "No sabemos si el cupón se creó. Búscalo en tu lista antes de repetirlo.",
    );
    if (result?.error) {
      setError(result.error);
      setLoading(false);
      submittingRef.current = false;
    }
  }

  return (
    <form
      // `action` recoge lo que se envíe antes de que cargue la página, pero al terminar
      // React vacía los campos aunque haya error: `onReset` lo impide. Ya cargada se envía
      // a mano, como en vender/product-form.tsx.
      action={handleSubmit}
      onReset={(event) => event.preventDefault()}
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        // Antes de la transición: lo que cambia dentro no se ve hasta que la acción termina.
        setError("");
        setLoading(true);
        startTransition(async () => { await handleSubmit(formData); });
      }}
      className="space-y-4"
    >
      {error && (
        <div role="alert" className="rounded-md bg-danger/10 p-3 text-sm text-danger">
          {error}
        </div>
      )}
      <BotonActualizar mensaje={error} />

      <div className="space-y-2">
        <label htmlFor="codigo" className="text-sm font-medium">
          Código del cupón
        </label>
        <input
          id="codigo"
          name="codigo"
          type="text"
          required
          minLength={3}
          maxLength={20}
          placeholder="DESCUENTO10"
          className="w-full rounded-md border bg-background px-3 py-2 text-sm uppercase outline-none focus:ring-2 focus:ring-primary"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor="tipo_descuento" className="text-sm font-medium">
            Tipo
          </label>
          <select
            id="tipo_descuento"
            name="tipo_descuento"
            required
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="porcentaje">Porcentaje (%)</option>
            <option value="monto_fijo">Monto fijo ($)</option>
          </select>
        </div>

        <div className="space-y-2">
          <label htmlFor="valor" className="text-sm font-medium">
            Valor
          </label>
          <input
            id="valor"
            name="valor"
            type="number"
            required
            min={1}
            step="0.01"
            placeholder="15"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor="fecha_expiracion" className="text-sm font-medium">
            Fecha de expiración{" "}
            <span className="text-muted-foreground font-normal">(opcional)</span>
          </label>
          <input
            id="fecha_expiracion"
            name="fecha_expiracion"
            type="date"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="usos_maximos" className="text-sm font-medium">
            Usos máximos{" "}
            <span className="text-muted-foreground font-normal">(opcional)</span>
          </label>
          <input
            id="usos_maximos"
            name="usos_maximos"
            type="number"
            min={1}
            placeholder="Sin límite"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
      >
        {loading ? "Creando..." : "Crear cupón"}
      </button>
    </form>
  );
}
