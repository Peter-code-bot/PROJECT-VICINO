/**
 * El anillo del perfil y su ventana hablan de niveles; la identidad aprobada se explica aparte.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, Fragment, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TRUST_LEVELS } from "@vicino/shared";
import { cargarReal } from "@/lib/pruebas/cargar-real";

const MORADO = /#7A4FCC/i;
const textoDeHtml = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
type Cuenta = { is_verified?: boolean | null; trust_level: string | null; trust_points: number | null };

/** La ventana de verdad, con un diálogo que se pinta en su sitio en vez de en un portal. */
const Pasa = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
const Caja = ({ children, className }: { children?: ReactNode; className?: string }) => createElement("div", { className }, children);

async function pintar(cuenta: Cuenta, abierta: boolean): Promise<string> {
  const { TrustProgressBadge } = await cargarReal<{ TrustProgressBadge: ComponentType<{ profile: Cuenta; displayName: string }> }>(
    "components/profile/trust-progress-badge.tsx",
    {
      stubs: {
        "@/components/ui/dialog": {
          Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) => (open || abierta ? createElement(Fragment, null, children) : null),
          DialogContent: Caja, DialogHeader: Pasa, DialogTitle: Caja,
        },
      },
    },
  );
  return renderToStaticMarkup(createElement(TrustProgressBadge, { profile: cuenta, displayName: "Ana" }));
}
const anillo = (cuenta: Cuenta) => pintar(cuenta, false);
const ventana = async (cuenta: Cuenta) => textoDeHtml(await pintar(cuenta, true));

test("la ventana lista los niveles que se ganan, y «Verificado» no es uno de ellos", async () => {
  const texto = await ventana({ trust_level: "nuevo", trust_points: 0 });
  const [niveles, aparte] = texto.split("Aparte de los niveles");
  assert.ok(aparte, "la identidad va en su propio apartado");
  let desde = 0;
  for (const { label } of Object.values(TRUST_LEVELS)) {
    const donde = niveles!.indexOf(label, desde);
    assert.ok(donde >= desde, `falta «${label}», o no va en su orden`);
    desde = donde;
  }
  assert.doesNotMatch(niveles!, /verificad|identidad/i);
  assert.match(niveles!, /Activo Ya completó ventas en VICINO/);
  assert.match(aparte, /Verificado/);
});

test("la ventana dice si esta cuenta tiene la identidad aprobada", async () => {
  const si = await ventana({ is_verified: true, trust_level: "verificado", trust_points: 30 });
  const no = await ventana({ is_verified: false, trust_level: "verificado", trust_points: 60 });
  assert.match(si, /Verificado Identidad aprobada/);
  assert.doesNotMatch(no, /Identidad aprobada/);
});

test("el nivel actual es el que se ganó: aprobar la identidad no lo cambia", async () => {
  assert.match(await ventana({ is_verified: true, trust_level: "verificado", trust_points: 30 }), /Nuevo Nivel actual/);
  assert.match(await ventana({ is_verified: true, trust_level: "verificado", trust_points: 30 }), /Faltan 20 pts para Activo/);
  assert.match(await ventana({ is_verified: false, trust_level: "verificado", trust_points: 60 }), /Activo Nivel actual/);
  assert.match(await ventana({ is_verified: true, trust_level: "elite", trust_points: 1200 }), /Élite Nivel actual/);
});

test("la ventana cabe en un teléfono: si no alcanza el alto, se desliza", async () => {
  const html = await pintar({ trust_level: "nuevo", trust_points: 0 }, true);
  assert.match(html, /class="[^"]*max-h-[^"]*overflow-y-auto/);
});

test("en el centro del anillo va el nivel, nunca el sello morado", async () => {
  for (const trust_level of [...Object.keys(TRUST_LEVELS), null, "new"]) {
    for (const is_verified of [true, false]) {
      assert.doesNotMatch(await anillo({ is_verified, trust_level, trust_points: 60 }), MORADO, String(trust_level));
    }
  }
  assert.match(await anillo({ trust_level: "verificado", trust_points: 60 }), /lucide-zap/);
  assert.match(await anillo({ is_verified: true, trust_level: "verificado", trust_points: 30 }), /lucide-shield/);
});
