/**
 * Las citas en un navegador de verdad: pedir una, que quede confirmada, verla en «Mis citas» y cancelarla.
 *
 * Son los componentes de la app: el botón «Agendar cita» con su hoja, la lista de citas y el botón de cancelar. La base
 * es una lista en la propia página que responde lo que respondería la de verdad: no repite un horario, da los ratos
 * apartados sin decir de quién son y pierde la respuesta cuando la prueba se lo pide. No hay servidor, cuentas ni red.
 *
 * Una cita nace confirmada (es el valor de siempre de su columna): lo que se confirma es la hora, en la hoja.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

interface Cita {
  id: string;
  product_id: string;
  buyer_id: string;
  seller_id: string;
  appointment_date: string;
  appointment_start: string;
  appointment_end: string;
  notes: string | null;
  status: string;
}

type Ensayo = Window & {
  ensayo: {
    citas: Cita[];
    /** Los avisos que se mandaron al chat. */
    avisos: Array<{ sellerId: string; productId: string; fecha: string; hora: string }>;
    /** Citas que se pidió cancelar. */
    cancelaciones: string[];
    /** Qué sale mal: no se leen los ratos apartados, se pierde la respuesta al guardar o no hay ninguna lectura. */
    falla: { alLeerApartados: boolean; alGuardar: boolean; alLeerCitas: boolean; alCancelar: string | null };
    /** Con la cancelación detenida, la suelta. */
    detenerCancelacion: boolean;
    soltar(): void;
    apartar(fecha: string, hora: string, termina: string): void;
  };
};

const SUSTITUTOS: Record<string, string> = {
  "@/lib/observability/reportar": `
    export const reportarError = () => {};
    export const reportarMensaje = () => {};`,
  "@/app/(marketplace)/chat/actions": `
    export const avisarCitaEnChat = async (aviso) => { window.ensayo.avisos.push(aviso); return {}; };`,
  // La acción revisa quién la pide y si ya empezó; aquí importa lo que hace la pantalla con cada respuesta.
  "@/app/(marketplace)/citas/[id]/actions": `
    export async function cancelAppointment(id) {
      const { ensayo } = window;
      ensayo.cancelaciones.push(id);
      if (ensayo.detenerCancelacion) await new Promise((soltar) => { ensayo.soltar = soltar; });
      if (ensayo.falla.alCancelar) return { ok: false, message: ensayo.falla.alCancelar };
      ensayo.citas = ensayo.citas.map((cita) => (cita.id === id ? { ...cita, status: "cancelled" } : cita));
      ensayo.alCambiar();
      return { ok: true };
    }`,
  "@/lib/supabase/client": `
    const SIN_RED = { data: null, error: { code: "", message: "TypeError: Failed to fetch" } };
    const masDias = (fecha, dias) => new Date(Date.parse(fecha) + dias * 86400000).toISOString().slice(0, 10);

    function citas() {
      const iguales = [];
      let nueva = null;
      const buscar = async () => {
        if (window.ensayo.falla.alLeerCitas) return SIN_RED;
        return { data: window.ensayo.citas.filter((cita) => iguales.every(([campo, valor]) => cita[campo] === valor)), error: null };
      };
      const guardar = async () => {
        const { ensayo } = window;
        const chocan = (cita) => cita.status === "confirmed"
          && ["product_id", "appointment_date", "appointment_start"].every((campo) => cita[campo] === nueva[campo]);
        if (ensayo.citas.some(chocan)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
        ensayo.citas = [...ensayo.citas, { ...nueva, id: "cita-" + (ensayo.citas.length + 1), status: "confirmed" }];
        ensayo.alCambiar();
        return ensayo.falla.alGuardar ? SIN_RED : { data: { appointment_end: nueva.appointment_end }, error: null };
      };
      const consulta = {
        insert(fila) { nueva = fila; return consulta; },
        select: () => consulta,
        eq(campo, valor) { iguales.push([campo, valor]); return consulta; },
        limit: buscar,
        single: guardar,
      };
      return consulta;
    }

    export const createClient = () => ({
      auth: { getUser: async () => ({ data: { user: { id: "compradora" } }, error: null }) },
      rpc: async (_nombre, { p_product_id, p_date }) => {
        const { ensayo } = window;
        if (ensayo.falla.alLeerApartados) return SIN_RED;
        const dias = [masDias(p_date, -1), p_date, masDias(p_date, 1)];
        return {
          data: ensayo.citas
            .filter((cita) => cita.product_id === p_product_id && cita.status === "confirmed" && dias.includes(cita.appointment_date))
            .map(({ appointment_date, appointment_start, appointment_end }) => ({ appointment_date, appointment_start, appointment_end })),
          error: null,
        };
      },
      from: (tabla) => {
        if (tabla === "appointments") return citas();
        const servicio = { select: () => servicio, eq: () => servicio, maybeSingle: async () => ({ data: window.ensayo.servicio, error: null }) };
        return servicio;
      },
    });`,
};

const ENTRADA = `
  import { useEffect, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Toaster } from "sonner";
  import { AppointmentButton } from "./components/product/appointment-button";
  import { CancelAppointmentButton } from "./components/appointments/cancel-appointment-button";
  import { CitasList } from "./components/appointments/citas-list";

  const SERVICIO = {
    id: "corte", titulo: "Corte de cabello", creador_id: "vendedor",
    appointment_start_time: "09:00:00", appointment_end_time: "13:00:00", appointment_duration_minutes: 60, appointment_days: null,
  };
  const ensayo = window.ensayo = {
    servicio: SERVICIO, citas: [], avisos: [], cancelaciones: [],
    falla: { alLeerApartados: false, alGuardar: false, alLeerCitas: false, alCancelar: null },
    detenerCancelacion: false, soltar() {}, alCambiar() {},
    apartar(fecha, hora, termina) {
      ensayo.citas = [...ensayo.citas, {
        id: "ajena-" + ensayo.citas.length, product_id: SERVICIO.id, buyer_id: "otra", seller_id: SERVICIO.creador_id,
        appointment_date: fecha, appointment_start: hora, appointment_end: termina, notes: null, status: "confirmed",
      }];
    },
  };

  /** Lo que en la app son la ficha, «Mis citas» y el detalle de cada una, que se vuelven a leer cuando algo cambia. */
  function Pantalla() {
    const [mias, setMias] = useState([]);
    useEffect(() => {
      ensayo.alCambiar = () => setMias(ensayo.citas.filter((cita) => cita.buyer_id === "compradora").map((cita) => ({
        ...cita,
        products_services: { titulo: SERVICIO.titulo },
        buyer: { id: "compradora", nombre: "Ana", foto: null },
        seller: { id: "vendedor", nombre: "Beto", foto: null },
      })));
    }, []);
    return (
      <main className="space-y-4 p-4">
        <AppointmentButton product={SERVICIO} />
        <CitasList appointments={mias} currentUserId="compradora" />
        {mias.filter((cita) => cita.status === "confirmed").map((cita) => <CancelAppointmentButton key={cita.id} appointmentId={cita.id} />)}
        <Toaster richColors position="bottom-center" />
      </main>
    );
  }
  createRoot(document.getElementById("root")).render(<Pantalla />);
`;

/** Lunes 21 de diciembre de 2026, 10:00 en Puebla. */
const AHORA = new Date("2026-12-21T16:00:00Z");
const MANANA = "2026-12-22";
const DE_9_A_10 = "9:00 AM - 10:00 AM";
const DE_10_A_11 = "10:00 AM - 11:00 AM";
const DE_11_A_12 = "11:00 AM - 12:00 PM";
const DE_12_A_1 = "12:00 PM - 1:00 PM";

test.describe.configure({ timeout: 60_000 });
test.use({ locale: "es-MX", timezoneId: "America/Mexico_City" });

let pagina: PaginaAislada;
let pedidos: string[] = [];
let fallosDePagina: string[] = [];

test.beforeAll(async () => {
  // Empaquetar en frío, con la máquina ocupada, tarda más que cualquier prueba.
  test.setTimeout(120_000);
  pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS);
});

test.beforeEach(async ({ page }) => {
  fallosDePagina = [];
  page.on("pageerror", (fallo) => fallosDePagina.push(fallo.message));
  // Solo el día y la hora: los plazos corren como siempre.
  await page.clock.setFixedTime(AHORA);
  pedidos = await abrirPaginaAislada(page, pagina);
  await expect(page.getByRole("button", { name: "Agendar cita" })).toBeVisible();
});

test.afterEach(() => {
  expect(fallosDePagina, "ningún error sin atrapar en la página").toEqual([]);
  expect(pedidos, "la página no le pide nada a la red").toEqual([]);
});

type Falla = Ensayo["ensayo"]["falla"];
const fallar = (page: Page, cambios: Partial<Falla>) =>
  page.evaluate((nuevos) => { Object.assign((window as unknown as Ensayo).ensayo.falla, nuevos); }, cambios);
const apartar = (page: Page, hora: string, termina: string) =>
  page.evaluate(([dia, empieza, acaba]) => (window as unknown as Ensayo).ensayo.apartar(dia, empieza, acaba), [MANANA, hora, termina] as const);
const misCitas = (page: Page) =>
  page.evaluate(() => (window as unknown as Ensayo).ensayo.citas.filter((cita) => cita.buyer_id === "compradora"));

/** Abre la hoja y elige el día de mañana. */
async function abrirHoja(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Agendar cita" }).click();
  const hoja = page.getByRole("dialog", { name: "Agendar cita" });
  await hoja.getByRole("button", { name: "22", exact: true }).click();
  return hoja;
}

const elegir = (hoja: Locator, turno: string) => hoja.getByRole("button", { name: turno, exact: true }).click();
const confirmar = (hoja: Locator) => hoja.getByRole("button", { name: "Confirmar y Agendar", exact: true });

async function pedirCitaDeLas9(page: Page): Promise<void> {
  const hoja = await abrirHoja(page);
  await elegir(hoja, DE_9_A_10);
  await confirmar(hoja).click();
  await expect(hoja.getByRole("status")).toContainText("¡Cita agendada!");
  // Se cierra sola a los dos segundos de verse.
  await expect(hoja).toBeHidden();
}

test("pedir una cita: se elige un horario libre, queda confirmada y sale en «Próximas»", async ({ page }) => {
  await apartar(page, "10:00:00", "11:00:00");
  const hoja = await abrirHoja(page);

  // El que apartó otra persona se ve ocupado, no se puede tocar y no dice de quién es.
  await expect(hoja.getByRole("button", { name: "Ocupado", exact: true })).toBeDisabled();
  await expect(hoja.getByRole("button", { name: DE_10_A_11, exact: true })).toHaveCount(0);
  await expect(confirmar(hoja), "sin elegir una hora no hay nada que confirmar").toBeDisabled();

  await elegir(hoja, DE_9_A_10);
  await hoja.getByPlaceholder("Notas para el prestador del servicio...").fill("Llego en bici");
  await confirmar(hoja).click();

  await expect(hoja.getByRole("status")).toContainText(/¡Cita agendada!\s*martes 22 a las 9:00 AM/);
  await expect(hoja).toBeHidden();

  expect(await misCitas(page)).toEqual([
    {
      id: "cita-2", product_id: "corte", buyer_id: "compradora", seller_id: "vendedor",
      appointment_date: MANANA, appointment_start: "09:00", appointment_end: "10:00", notes: "Llego en bici", status: "confirmed",
    },
  ]);
  const enLaLista = page.getByRole("listitem").filter({ hasText: "Corte de cabello" });
  await expect(enLaLista).toHaveCount(1);
  await expect(enLaLista).toContainText("Mañana · 9:00 AM");
  await expect(enLaLista).toContainText("Beto");
  expect(await page.evaluate(() => (window as unknown as Ensayo).ensayo.avisos), "se avisa una vez en el chat").toEqual([
    expect.objectContaining({ sellerId: "vendedor", productId: "corte", fecha: MANANA, hora: "09:00" }),
  ]);
});

test("de hoy solo se ofrecen las horas que faltan", async ({ page }) => {
  await page.getByRole("button", { name: "Agendar cita" }).click();
  const hoja = page.getByRole("dialog", { name: "Agendar cita" });

  await expect(hoja.getByRole("button", { name: DE_11_A_12, exact: true })).toBeEnabled();
  await expect(hoja.getByRole("button", { name: DE_12_A_1, exact: true })).toBeEnabled();
  await expect(hoja.getByRole("button", { name: DE_9_A_10, exact: true })).toHaveCount(0);
  await expect(hoja.getByRole("button", { name: DE_10_A_11, exact: true })).toHaveCount(0);
});

test("si otra persona aparta ese horario primero, se dice, sale ocupado y se puede elegir otro", async ({ page }) => {
  const hoja = await abrirHoja(page);
  await elegir(hoja, DE_11_A_12);
  await apartar(page, "11:00", "12:00");
  await confirmar(hoja).click();

  await expect(hoja.getByRole("alert")).toHaveText("Ese horario acaba de ocuparse. Elige otro.");
  await expect(hoja.getByRole("button", { name: DE_11_A_12, exact: true })).toHaveCount(0);
  await expect(hoja.getByRole("button", { name: "Ocupado", exact: true })).toBeDisabled();
  expect(await misCitas(page)).toEqual([]);

  await elegir(hoja, DE_12_A_1);
  await expect(hoja.getByRole("alert")).toHaveCount(0);
  await confirmar(hoja).click();
  await expect(hoja.getByRole("status")).toContainText("martes 22 a las 12:00 PM");
  expect(await misCitas(page)).toHaveLength(1);
});

test("si se guarda y se pierde la respuesta, repetir con el mismo horario no deja dos citas", async ({ page }) => {
  await fallar(page, { alGuardar: true, alLeerCitas: true });
  const hoja = await abrirHoja(page);
  await elegir(hoja, DE_9_A_10);
  await confirmar(hoja).click();

  await expect(hoja.getByRole("alert")).toHaveText(
    "No pudimos confirmar tu cita. Revisa tu conexión y vuelve a intentarlo con el mismo horario.",
  );
  await expect(confirmar(hoja), "la hora sigue elegida").toBeEnabled();

  await fallar(page, { alGuardar: false, alLeerCitas: false });
  await confirmar(hoja).click();
  await expect(hoja.getByRole("status")).toContainText("¡Cita agendada!");
  expect(await misCitas(page)).toHaveLength(1);
});

test("si no se pueden leer los horarios ocupados, no se ofrece ninguno hasta reintentar", async ({ page }) => {
  await fallar(page, { alLeerApartados: true });
  const hoja = await abrirHoja(page);

  await expect(hoja.getByRole("alert")).toHaveText("No pudimos revisar los horarios ocupados.");
  await expect(hoja.getByRole("button", { name: DE_9_A_10, exact: true })).toHaveCount(0);

  await fallar(page, { alLeerApartados: false });
  await hoja.getByRole("button", { name: "Reintentar" }).click();
  await expect(hoja.getByRole("button", { name: DE_9_A_10, exact: true })).toBeEnabled();
  await expect(hoja.getByRole("alert")).toHaveCount(0);
});

test("cancelar una cita: se pregunta antes, se ve al momento, pasa a «Canceladas» y su horario queda libre", async ({ page }) => {
  await pedirCitaDeLas9(page);

  await page.getByRole("button", { name: "Cancelar cita" }).click();
  await expect(page.getByText("¿Seguro que quieres cancelar?")).toBeVisible();
  await page.getByRole("button", { name: "No, mantener" }).click();
  await expect(page.getByText("¿Seguro que quieres cancelar?")).toHaveCount(0);
  expect((await misCitas(page))[0]?.status, "decir que no la deja como estaba").toBe("confirmed");

  await page.evaluate(() => { (window as unknown as Ensayo).ensayo.detenerCancelacion = true; });
  await page.getByRole("button", { name: "Cancelar cita" }).click();
  await page.getByRole("button", { name: "Sí, cancelar" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Cita cancelada · actualizando..." })).toBeVisible();
  await page.evaluate(() => (window as unknown as Ensayo).ensayo.soltar());

  await expect(page.getByText("Sin citas próximas")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancelar cita" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Canceladas/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Corte de cabello" })).toContainText("Mañana · 9:00 AM · Cancelada");
  expect(await page.evaluate(() => (window as unknown as Ensayo).ensayo.cancelaciones)).toEqual(["cita-1"]);

  const hoja = await abrirHoja(page);
  await expect(hoja.getByRole("button", { name: DE_9_A_10, exact: true })).toBeEnabled();
});

test("si no se puede cancelar, la cita sigue en pie, se dice y se puede volver a intentar", async ({ page }) => {
  await pedirCitaDeLas9(page);
  await fallar(page, { alCancelar: "No se pudo cancelar la cita. Intenta de nuevo." });

  await page.getByRole("button", { name: "Cancelar cita" }).click();
  await page.getByRole("button", { name: "Sí, cancelar" }).click();
  await expect(page.getByText("No se pudo cancelar la cita. Intenta de nuevo.")).toBeVisible();
  await expect(page.getByText("Cita cancelada · actualizando...")).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "Corte de cabello" })).toContainText("Mañana · 9:00 AM");
  expect((await misCitas(page))[0]?.status).toBe("confirmed");

  await fallar(page, { alCancelar: null });
  await page.getByRole("button", { name: "Sí, cancelar" }).click();
  await expect(page.getByText("Sin citas próximas")).toBeVisible();
  expect((await misCitas(page))[0]?.status).toBe("cancelled");
});
