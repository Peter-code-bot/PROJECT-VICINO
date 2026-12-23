import { test, expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "@playwright/test";

/**
 * Bandeja unificada del chat multicuenta (openspec/changes/chat-multicuentas,
 * tarea 17). Solo el proyecto `mobile` (375x812).
 *
 * La suite corre DOS veces, con dos arranques de `pnpm dev`, porque
 * NEXT_PUBLIC_* se fija al arrancar el servidor:
 *   NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA=1 pnpm exec playwright test tests/bandeja-unificada.spec.ts --project=mobile
 *   NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA=0 pnpm exec playwright test tests/bandeja-unificada.spec.ts --project=mobile
 * Cada caso se salta segun el valor del interruptor y segun que cuentas
 * existan. Detener el servidor de la primera corrida antes de la segunda:
 * reuseExistingServer serviria el interruptor equivocado en silencio.
 *
 * Cuentas: A es la de siempre (VICINO_TEST_EMAIL, storageState del seed), B la
 * segunda (VICINO_TEST_EMAIL_2) y C una tercera (VICINO_TEST_EMAIL_3 /
 * VICINO_TEST_PASSWORD_3), que quizas no exista: sus casos se saltan.
 *
 * Lectura y escritura: abrir un chat con el interruptor encendido lo marca
 * leido, y eso es escribir en la base. Por eso los casos que abren un chat
 * reales solo corren con VICINO_E2E_ESCRITURA=1 (el OK explicito de Pedro para
 * escribir en la base a la que apunte .env.local). Los casos de lectura nunca
 * tocan una fila de la bandeja.
 *
 * Los inicios de sesion estan limitados (5 cada 15 min por IP y correo): un solo
 * contexto por corrida, que todos los casos comparten (serial). Entradas por
 * corrida: interruptor apagado 2 (seed de A + B); interruptor encendido sin
 * escritura 2; con escritura y tercera cuenta 3 (seed + B + C). Dos corridas
 * seguidas, la encendida con escritura y la apagada, suman 5: caben en la
 * ventana.
 */

const FLAG_ENCENDIDO = process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA === "1";
const EMAIL_B = process.env.VICINO_TEST_EMAIL_2;
const PASSWORD_B = process.env.VICINO_TEST_PASSWORD_2;
const EMAIL_C = process.env.VICINO_TEST_EMAIL_3;
const PASSWORD_C = process.env.VICINO_TEST_PASSWORD_3;
const HAY_B = Boolean(EMAIL_B && PASSWORD_B);
const HAY_C = Boolean(EMAIL_C && PASSWORD_C);
const PUEDE_ESCRIBIR = process.env.VICINO_E2E_ESCRITURA === "1";

const RAZON_SIN_B = "Hace falta VICINO_TEST_EMAIL_2 y VICINO_TEST_PASSWORD_2 en apps/web/.env.local";
const RAZON_SIN_C = "Hace falta VICINO_TEST_EMAIL_3 y VICINO_TEST_PASSWORD_3 (la tercera cuenta no existe todavia)";
const RAZON_SIN_ESCRITURA = "Abrir un chat lo marca leido (escribe). Hace falta VICINO_E2E_ESCRITURA=1";

/** La espera del cascaron tras un cambio real antes de caer en «Reintentar» (R41). */
const ESPERA_DEL_REFRESCO_MS = 6_000;

/** Un UUID que ninguna cuenta del telefono tiene como chat. */
const CHAT_INEXISTENTE = "00000000-0000-4000-8000-000000000017";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function abrirHojaCuentas(page: Page) {
  await page.getByRole("button", { name: "Menú de cuenta" }).click();
  await page.getByRole("button", { name: /^Cuentas:/ }).click();
  const hoja = page.getByRole("dialog", { name: "Cuentas" });
  await expect(hoja).toBeVisible();
  return hoja;
}

async function nombreEnPerfil(page: Page): Promise<string> {
  await page.goto("/perfil");
  await expect(page).toHaveURL(/\/perfil/);
  const nombre = (await page.getByRole("heading", { level: 1 }).first().textContent())?.trim() ?? "";
  // /perfil cae en «Usuario» sin nombre, pero la bandeja y las hojas muestran
  // @usuario o el correo (nombreVisible): los dos textos no coincidirian.
  if (nombre === "" || nombre === "Usuario") {
    throw new Error("Esa cuenta de prueba necesita un nombre en su perfil: sin el, /perfil dice «Usuario» y la bandeja otra cosa.");
  }
  return nombre;
}

/** Mete a `email` a la boveda con el recorrido de cuentas.spec.ts; queda activa. */
async function agregarCuenta(page: Page, email: string, password: string): Promise<void> {
  const hoja = await abrirHojaCuentas(page);
  await hoja.getByRole("button", { name: "Agregar cuenta" }).click();
  await expect(page).toHaveURL(/\/login\?.*agregar=1/);
  await page.locator("input#email").fill(email);
  await page.locator("input#password").fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/perfil/, { timeout: 30_000 });
}

async function cambiarA(page: Page, nombre: string): Promise<void> {
  const hoja = await abrirHojaCuentas(page);
  await hoja.getByRole("button", { name: `Cambiar a ${nombre}`, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(nombre, { timeout: 30_000 });
}

async function contexto(browser: Browser, uso: unknown): Promise<BrowserContext> {
  return browser.newContext({ ...(uso as BrowserContextOptions) });
}

/** Cuentas de los filtros, con su conteo: el aria-label es «<nombre>, N no leídos». */
async function filtrosConConteo(page: Page): Promise<Array<{ nombre: string; noLeidos: number }>> {
  const grupo = page.getByRole("group", { name: "Filtrar por cuenta" });
  await expect(grupo).toBeVisible({ timeout: 30_000 });
  const etiquetas = await grupo.getByRole("button").evaluateAll((botones) => botones.map((boton) => boton.getAttribute("aria-label") ?? ""));
  return etiquetas.map((etiqueta) => {
    const [, nombre = "", n = "0"] = /^(.*), (\d+) no leídos?$/.exec(etiqueta) ?? [];
    return { nombre, noLeidos: Number(n) };
  });
}

function subDeBearer(cabecera: string | undefined): string | null {
  const token = cabecera?.replace(/^Bearer /i, "");
  const carga = token?.split(".")[1];
  if (!carga) return null;
  try {
    const sub = (JSON.parse(Buffer.from(carga, "base64url").toString("utf8")) as { sub?: unknown }).sub;
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}

test.describe("bandeja unificada (movil, A y B en la boveda)", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!HAY_B, RAZON_SIN_B);

  let ctx: BrowserContext;
  let page: Page;
  let nombreA = "";
  let nombreB = "";

  test.beforeAll(async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Solo el proyecto mobile (375x812)");
    test.setTimeout(180_000);
    ctx = await contexto(browser, testInfo.project.use);
    page = await ctx.newPage();
    nombreA = await nombreEnPerfil(page);
    await agregarCuenta(page, EMAIL_B!, PASSWORD_B!);
    nombreB = await nombreEnPerfil(page);
    await cambiarA(page, nombreA);
    expect(nombreB).not.toEqual(nombreA);

    // Una sola vez, al principio: el servidor de desarrollo tiene que haber
    // arrancado con el interruptor que esta corrida cree tener.
    await page.goto("/chat");
    await expect(page.getByRole("heading", { name: /mensajes|chat/i }).first()).toBeVisible({ timeout: 30_000 });
    const filtros = page.getByRole("group", { name: "Filtrar por cuenta" });
    const aviso = `El servidor no arranco con NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA=${FLAG_ENCENDIDO ? "1" : "distinto de 1"}: ese valor se fija al arrancar. Detener el servidor de la corrida anterior (reuseExistingServer lo reutiliza en silencio) y volver a correr.`;
    if (FLAG_ENCENDIDO) {
      await expect(filtros, aviso).toBeVisible({ timeout: 30_000 });
    } else {
      await page.waitForTimeout(3_000);
      await expect(filtros, aviso).toHaveCount(0);
    }
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test.describe("interruptor apagado", () => {
    test.skip(FLAG_ENCENDIDO, "Se corre con NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA distinto de 1");

    test("/chat sigue igual que hoy: sin filtros por cuenta y sin «Para <cuenta> · »", async () => {
      await page.goto("/chat");
      await expect(page.getByRole("heading", { name: /mensajes|chat/i }).first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(3_000);
      await expect(page.getByRole("group", { name: "Filtrar por cuenta" })).toHaveCount(0);
      await expect(page.getByText(`Para ${nombreB} · `)).toHaveCount(0);
    });

    test("un chat que ninguna cuenta tiene abre la lista y dice por que", async () => {
      // Un UUID inventado: nada se pinta, asi que nada se marca leido.
      await page.goto(`/chat/${CHAT_INEXISTENTE}`);
      await expect(page.getByText("Esa conversación ya no está disponible.")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Respondes como/)).toHaveCount(0);
    });

    test("con B en la boveda solo se abre el Realtime de la cuenta activa y ninguna peticion lleva un segundo token", async () => {
      const sockets: string[] = [];
      const subs = new Set<string>();
      const alSocket = (socket: { url(): string }) => sockets.push(socket.url());
      const alPedir = (peticion: { url(): string; headers(): Record<string, string> }) => {
        if (!peticion.url().includes(".supabase.co")) return;
        const sub = subDeBearer(peticion.headers()["authorization"]);
        if (sub) subs.add(sub);
      };
      page.on("websocket", alSocket);
      page.on("request", alPedir);
      try {
        await page.goto("/chat");
        await page.waitForTimeout(8_000);
      } finally {
        page.off("websocket", alSocket);
        page.off("request", alPedir);
      }
      const deRealtime = sockets.filter((url) => url.includes("/realtime/v1/websocket"));
      expect(deRealtime.length, "sockets de Realtime").toBeLessThanOrEqual(1);
      expect(subs.size, "cuentas distintas con token en las peticiones").toBeLessThanOrEqual(1);
    });
  });

  test.describe("interruptor encendido, solo lectura", () => {
    test.skip(!FLAG_ENCENDIDO, "Se corre con NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA=1");

    test("muestra «Todas», A y B, y las filas de B empiezan con «Para <B> · »", async () => {
      await page.goto("/chat");
      const filtros = await filtrosConConteo(page);
      expect(filtros.map((filtro) => filtro.nombre)).toEqual(["Todas", nombreA, nombreB]);
      const filasDeB = page.getByText(`Para ${nombreB} · `);
      test.skip((await filasDeB.count()) === 0, "B no tiene chats propios: no hay fila que comprobar");
      await expect(filasDeB.first()).toBeVisible();
    });

    test("el globo de Chat es la suma de los no leidos de los filtros", async () => {
      await page.goto("/chat");
      await filtrosConConteo(page);
      const globo = page.locator('a[href="/chat"] span[aria-label$="mensajes sin leer"]');
      // Los conteos de los filtros llegan por separado y pueden moverse: la suma
      // se lee de nuevo en cada intento, y el globo tiene que alcanzarla.
      const sumaDeLosFiltros = async (): Promise<number> =>
        (await filtrosConConteo(page)).filter((filtro) => filtro.nombre !== "Todas").reduce((total, filtro) => total + filtro.noLeidos, 0);
      const etiquetaDelGlobo = async (): Promise<string | null> => ((await globo.count()) === 0 ? null : await globo.first().getAttribute("aria-label"));
      await expect
        .poll(
          async () => {
            const suma = await sumaDeLosFiltros();
            const etiqueta = await etiquetaDelGlobo();
            return suma === 0 ? etiqueta === null : etiqueta === `${suma} mensajes sin leer`;
          },
          { timeout: 30_000, message: "el globo de Chat no alcanza la suma de los filtros" },
        )
        .toBe(true);
    });

    test("la hoja «Cuentas» muestra los no leidos de B y abrirla no escribe nada", async () => {
      await page.goto("/chat");
      const filtros = await filtrosConConteo(page);
      const deB = filtros.find((filtro) => filtro.nombre === nombreB)?.noLeidos ?? 0;
      const hoja = await abrirHojaCuentas(page);
      await expect(hoja.getByRole("button", { name: `Cambiar a ${nombreB}`, exact: true })).toBeVisible();
      if (deB > 0) {
        await expect(hoja.locator('[aria-label$="no leídos"], [aria-label="1 no leído"]')).toHaveCount(1, { timeout: 30_000 });
      } else {
        await expect(hoja.locator('[aria-label$="no leídos"], [aria-label="1 no leído"]')).toHaveCount(0);
      }
      await page.keyboard.press("Escape");
    });

    test("medidas a 375x812: filtros 36 px con 44 px de toque, mini avatar 20 px, avatar 56 px y fila 88 px", async () => {
      await page.goto("/chat");
      const grupo = page.getByRole("group", { name: "Filtrar por cuenta" });
      await expect(grupo).toBeVisible({ timeout: 30_000 });
      const chip = await grupo.getByRole("button").first().boundingBox();
      const toque = await grupo.getByRole("button").first().evaluate((boton) => {
        const despues = getComputedStyle(boton, "::after");
        return { alto: parseFloat(despues.height), arriba: parseFloat(despues.top) };
      });
      expect(chip?.height).toBeCloseTo(36, 0);
      expect(toque.alto).toBeGreaterThanOrEqual(43.5);

      const fila = page.locator('a[href^="/chat/"]').first();
      test.skip((await fila.count()) === 0, "La bandeja no tiene filas que medir");
      const cajaFila = await fila.boundingBox();
      const avatar = await fila.locator("div.relative.shrink-0").first().boundingBox();
      // EtiquetaCuenta (components/chat/etiqueta-cuenta.tsx): un span aria-hidden
      // absoluto junto al avatar, cuyo hijo es el UserAvatar de 20 px.
      const mini = await fila.locator('div.relative.shrink-0 > span[aria-hidden="true"] > *').first().boundingBox();
      test.info().annotations.push({
        type: "medidas",
        description: JSON.stringify({ chip: chip?.height, toqueAfter: toque, fila: cajaFila?.height, avatar: avatar?.height, mini: mini?.height }),
      });
      expect(cajaFila?.height).toBeCloseTo(88, 0);
      expect(avatar?.height).toBeCloseTo(56, 0);
      expect(mini?.height).toBeCloseTo(20, 0);
    });

    test("cuanto dura la lista de hoy antes de la bandeja unificada", async () => {
      // Una pagina propia: un addInitScript se queda instalado para toda
      // navegacion posterior de la pagina donde se puso, y los casos que siguen
      // usan `page`.
      const medida = await ctx.newPage();
      try {
        await medida.addInitScript(() => {
          const marcas = { fila: 0, filtros: 0 };
          (window as unknown as { __marcas: typeof marcas }).__marcas = marcas;
          new MutationObserver(() => {
            if (!marcas.fila && document.querySelector('a[href^="/chat/"]')) marcas.fila = performance.now();
            if (!marcas.filtros && document.querySelector('[aria-label="Filtrar por cuenta"]')) marcas.filtros = performance.now();
          }).observe(document, { childList: true, subtree: true });
        });
        await medida.goto("/chat");
        await expect(medida.getByRole("group", { name: "Filtrar por cuenta" })).toBeVisible({ timeout: 30_000 });
        const marcas = await medida.evaluate(() => (window as unknown as { __marcas: { fila: number; filtros: number } }).__marcas);
        test.info().annotations.push({
          type: "intercambio",
          description: marcas.fila ? `${Math.round(marcas.filtros - marcas.fila)} ms entre la primera fila de hoy y los filtros` : "no hubo fila de hoy antes de los filtros",
        });
      } finally {
        await medida.close();
      }
    });
  });

  // Con la tercera cuenta y el OK de escritura. Mismo contexto que arriba: C se
  // agrega a la boveda con UNA entrada mas (seed + B + C = 3 por corrida), y
  // los casos que abren chats corren en serie. El de quitar a B va al final
  // porque B sale de la boveda.
  test.describe("tercera cuenta (C): contestar, ocultar y cambiar como B", () => {
    test.skip(!FLAG_ENCENDIDO, "Se corre con NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA=1");
    test.skip(!HAY_C, RAZON_SIN_C);
    test.skip(!PUEDE_ESCRIBIR, RAZON_SIN_ESCRITURA);

    let nombreC = "";
    let urlDelChat = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      await page.goto("/perfil");
      await agregarCuenta(page, EMAIL_C!, PASSWORD_C!);
      nombreC = await nombreEnPerfil(page);
    });

    const filasDeB = () => page.locator("div.group").filter({ hasText: `Para ${nombreB} · ` });
    const filasDeBConNoLeidos = () => filasDeB().filter({ has: page.locator(".sr-only", { hasText: /no leídos?/ }) });

    /** Cada caso parte con C activa, haya corrido o se haya saltado el anterior (el de venta deja a B). */
    async function activarC(): Promise<void> {
      if ((await nombreEnPerfil(page)) !== nombreC) await cambiarA(page, nombreC);
    }

    async function abrirChatDeB(fila = filasDeB().first()): Promise<void> {
      await page.goto("/chat");
      await expect(fila).toBeVisible({ timeout: 30_000 });
      await fila.getByRole("link").first().click();
      await expect(page.getByText(`Respondes como ${nombreB}`)).toBeVisible({ timeout: 30_000 });
      urlDelChat = page.url();
    }

    test("contestar como B: el mensaje aparece y sigue tras recargar", async () => {
      await activarC();
      await abrirChatDeB();
      const texto = `Prueba E2E ${Date.now()}`;
      await page.getByPlaceholder(`Escribe como ${nombreB}…`).fill(texto);
      await page.getByRole("button", { name: "Enviar mensaje" }).click();
      await expect(page.getByText(texto)).toBeVisible({ timeout: 30_000 });
      await page.reload();
      await expect(page.getByText(texto)).toBeVisible({ timeout: 30_000 });
    });

    test("mandar una foto como B", async () => {
      await activarC();
      await page.goto(urlDelChat);
      // Una foto del hilo es el boton de MessagePhotos (message-photos.tsx): «Ver
      // la foto completa» si ya esta firmada, «Foto no disponible» si aun no.
      const fotos = page.getByRole("button", { name: /^(Ver la foto completa|Foto no disponible)$/ });
      await expect(page.getByRole("button", { name: "Enviar mensaje" })).toBeVisible({ timeout: 30_000 });
      const antes = await fotos.count();
      await page.locator('input[type="file"]').first().setInputFiles({ name: "e2e.png", mimeType: "image/png", buffer: PNG_1X1 });
      await page.getByRole("button", { name: "Enviar mensaje" }).click();
      await expect.poll(() => fotos.count(), { timeout: 30_000, message: "la foto no se sumo al hilo" }).toBe(antes + 1);
    });

    test("el conteo de B baja al abrir un chat suyo con no leidos", async () => {
      await activarC();
      await page.goto("/chat");
      const antes = (await filtrosConConteo(page)).find((filtro) => filtro.nombre === nombreB)?.noLeidos ?? 0;
      test.skip(antes === 0, "B no tiene no leidos que bajar");
      await abrirChatDeB(filasDeBConNoLeidos().first());
      await page.goto("/chat");
      await expect
        .poll(async () => (await filtrosConConteo(page)).find((filtro) => filtro.nombre === nombreB)?.noLeidos ?? 0, { timeout: 30_000 })
        .toBeLessThan(antes);
    });

    test("tocar el boton de venta pide cambiar y aterriza en el mismo chat como B, sin caer en el aviso de 6 s", async () => {
      await activarC();
      await page.goto(urlDelChat);
      // Solo el del encabezado: la tarjeta de una operacion (chat-operation-card.tsx)
      // tambien tiene un «Confirmar venta» y chocaria en modo estricto.
      const venta = page.locator("div.vidrio-plano").getByRole("button", { name: "Confirmar venta" });
      test.skip((await venta.count()) === 0, "Este chat no ofrece vender");
      await venta.click();
      const hoja = page.getByRole("dialog", { name: `Cambia a ${nombreB} para hacer esto` });
      await expect(hoja).toBeVisible();
      const inicio = Date.now();
      await hoja.getByRole("button", { name: `Cambiar a ${nombreB}`, exact: true }).click();
      // La URL ya es /chat/<id> y la ventana ya tiene «Enviar mensaje»: el cambio
      // termina cuando B es la activa, o sea sin «Respondes como» y con la caja
      // de texto de la cuenta activa.
      await expect(hoja).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText(`Respondes como ${nombreB}`)).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByPlaceholder("Escribe un mensaje...")).toBeVisible({ timeout: 30_000 });
      test.info().annotations.push({ type: "refresco", description: `${Date.now() - inicio} ms hasta el chat como B` });
      // R41: pasado ESPERA_DEL_REFRESCO_MS (6 s) con margen, ni «Reintentar» ni el aviso.
      await page.waitForTimeout(ESPERA_DEL_REFRESCO_MS + 1_000);
      await expect(page.getByText("Esa cuenta ya no está en este dispositivo.")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Reintentar" })).toHaveCount(0);
    });

    test("ocultar un chat como B", async () => {
      await activarC();
      await page.goto("/chat");
      await filtrosConConteo(page);
      const fila = filasDeB().first();
      await expect(fila).toBeVisible({ timeout: 30_000 });
      const antes = await filasDeB().count();
      await fila.getByRole("button", { name: "Opciones del chat" }).click();
      await page.getByText("Eliminar chat").click();
      await page.getByText("¿Estás seguro?").click();
      await expect(filasDeB()).toHaveCount(antes - 1, { timeout: 30_000 });
    });

    test("quitar B con su chat abierto avisa «Esa cuenta ya no está en este dispositivo.»", async () => {
      await activarC();
      await page.goto("/chat");
      await filtrosConConteo(page);
      test.skip((await filasDeB().count()) === 0, "B se quedo sin chats propios");
      await abrirChatDeB();

      // La hoja «Cuentas» no ofrece Quitar: se quita desde Configuracion, en otra pestana.
      const otra = await ctx.newPage();
      await otra.goto("/configuracion#cuentas-guardadas");
      const gestion = otra.getByRole("region", { name: "Cuentas guardadas en este dispositivo" });
      await gestion.getByRole("button", { name: `Quitar ${nombreB} de este dispositivo`, exact: true }).click();
      await otra
        .getByRole("dialog", { name: `¿Quitar ${nombreB}?`, exact: true })
        .getByRole("button", { name: `Confirmar quitar ${nombreB}`, exact: true })
        .click();
      await expect(gestion.getByRole("button", { name: `Quitar ${nombreB} de este dispositivo`, exact: true })).toHaveCount(0, { timeout: 30_000 });
      await otra.close();

      await expect(page.getByText("Esa cuenta ya no está en este dispositivo.")).toBeVisible({ timeout: 30_000 });
    });
  });
});


