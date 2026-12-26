"use client";

import { useEffect, useRef, useState } from "react";
import { IrAlPunto } from "@/components/shared/ir-al-punto";

/**
 * El lugar de cada pantalla. Con red lenta, si se toca un enlace cuando su esqueleto todavía viene en camino, Next quita
 * la pantalla anterior y lo deja vacío hasta que llega la nueva. Aquí se nota y se dice, en vez de quedarse en blanco.
 */
export function HuecoDePantalla({ children }: { children: React.ReactNode }): React.JSX.Element {
  const lugar = useRef<HTMLDivElement>(null);
  const [vacio, setVacio] = useState(false);

  useEffect(() => {
    const nodo = lugar.current;
    if (!nodo) return;
    const mirar = (): void => setVacio(nodo.childElementCount === 0);
    mirar();
    const vigia = new MutationObserver(mirar);
    vigia.observe(nodo, { childList: true });
    return () => vigia.disconnect();
  }, []);

  return (
    <>
      <div ref={lugar} className="contents">{children}</div>
      {vacio && (
        <>
          <p role="status" className="esqueleto-demorado px-4 py-10 text-center text-sm text-fg-muted">Abriendo…</p>
          <IrAlPunto />
        </>
      )}
    </>
  );
}
