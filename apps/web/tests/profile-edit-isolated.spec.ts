import { expect, test, type Page } from "@playwright/test";
import { startProfilePreview } from "./helpers/profile-edit-preview";

test.describe("Editar perfil", () => {
  let server: Awaited<ReturnType<typeof startProfilePreview>>;

  test.afterEach(async () => { await server?.close(); });

  async function open(page: Page, path = "", options?: Parameters<typeof startProfilePreview>[0]) {
    server = await startProfilePreview(options);
    await page.goto(`${server.origin}/perfil/editar${path}`);
  }

  test("la vista previa acepta guardados JSON del mismo origen", async ({ page, request }) => {
    await open(page, "?seccion=datos-personales");
    const endpoint = `${server.origin}/qa/guardar`;
    const draft = { nombre: "Ana Revisada" };
    const rejected = await request.post(endpoint, {
      headers: { origin: "https://example.test" },
      data: draft,
    });
    expect(rejected.status()).toBe(403);

    const unsupported = await request.post(endpoint, {
      headers: { origin: server.origin, "content-type": "text/plain" },
      data: JSON.stringify(draft),
    });
    expect(unsupported.status()).toBe(415);
    await page.reload();
    await expect(page.getByRole("button", { name: /^Nombre / })).toContainText("Ana Estrada");

    await page.getByRole("button", { name: /^Nombre / }).click();
    await page.getByLabel("Nombre", { exact: true }).fill(draft.nombre);
    await page.getByRole("button", { name: "Guardar nombre" }).click();
    await expect(page.getByRole("button", { name: /^Nombre / })).toContainText(draft.nombre);
  });

  test("navega, guarda un campo y conserva el ID histórico y el borrador de otro campo", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Contacto y redes sociales" })).toBeVisible();
    await page.getByRole("button", { name: "Cambiar tema" }).click();
    await expect(page.locator("html")).toHaveClass("dark");
    await page.getByRole("button", { name: "Datos personales" }).click();
    await page.getByRole("button", { name: /Biografía/ }).click();
    await page.getByLabel("Biografía", { exact: true }).fill("Borrador de biografía.");
    await page.getByRole("button", { name: "Volver a la sección" }).click();
    await page.getByRole("button", { name: /^Nombre / }).click();
    await expect(page.getByLabel("Nombre", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Nombre", { exact: true })).toHaveCSS("outline-style", "none");
    await expect(page.getByRole("button", { name: "Guardar nombre" })).toHaveText("Listo");
    await page.getByLabel("Nombre", { exact: true }).fill("Ana Jiménez");
    await page.getByRole("button", { name: "Guardar nombre" }).click();
    await expect(page.getByRole("heading", { name: "Datos personales" })).toBeVisible();
    await expect(page.getByRole("button", { name: /ID de usuario/ })).toContainText("@Ana_Estrada");
    await expect(page.getByRole("button", { name: /Biografía/ })).toContainText("Borrador de biografía.");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByRole("status")).toContainText("Biografía");
    await page.reload();
    await expect(page.getByRole("button", { name: /^Nombre / })).toContainText("Ana Jiménez");
    await expect(page.getByRole("button", { name: /Biografía/ })).toContainText("Borrador de biografía.");
    expect(await page.locator("body").evaluate((element) => element.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("dos pestañas conservan los cambios independientes de un mismo perfil", async ({ page }) => {
    await open(page, "?seccion=datos-personales");
    const second = await page.context().newPage();
    try {
      await second.goto(`${server.origin}/perfil/editar?seccion=datos-personales`);
      await page.getByRole("button", { name: /^Nombre / }).click();
      await page.getByLabel("Nombre", { exact: true }).fill("Ana QA Dos Pestañas");
      await second.getByRole("button", { name: /Biografía/ }).click();
      await second.getByLabel("Biografía", { exact: true }).fill("Biografía desde otra pestaña.");

      await page.getByRole("button", { name: "Guardar nombre" }).click();
      await expect(page.getByRole("button", { name: /^Nombre / })).toContainText("Ana QA Dos Pestañas");
      await second.getByRole("button", { name: "Guardar biografía" }).click();
      await expect(second.getByRole("button", { name: /Biografía/ })).toContainText("Biografía desde otra pestaña.");

      await Promise.all([page.reload(), second.reload()]);
      for (const tab of [page, second]) {
        await expect(tab.getByRole("button", { name: /^Nombre / })).toContainText("Ana QA Dos Pestañas");
        await expect(tab.getByRole("button", { name: /Biografía/ })).toContainText("Biografía desde otra pestaña.");
      }
    } finally {
      await second.close();
    }
  });

  test("una sesión vencida conserva el nombre y permite reintentar sin duplicar el envío", async ({ page }) => {
    await open(page, "?seccion=datos-personales");
    await page.getByRole("button", { name: /^Nombre / }).click();
    const input = page.getByLabel("Nombre", { exact: true });
    const save = page.getByRole("button", { name: "Guardar nombre" });
    await input.fill("Ana Revisada");
    server.setAuthenticated(false);
    await save.click();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Tu sesión se cerró");
    await expect(alert.getByRole("button", { name: "Entrar" })).toBeVisible();
    await expect(input).toHaveValue("Ana Revisada");
    const other = await page.context().newPage();
    try {
      server.setAuthenticated(true);
      await other.goto(`${server.origin}/perfil/editar?seccion=datos-personales`);
      const name = other.getByRole("button", { name: /^Nombre / });
      await expect(name).toContainText("Ana Estrada");
      let requests = 0;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      await page.route("**/qa/guardar", async (route) => {
        requests++;
        await pending;
        await route.continue();
      });
      try {
        await save.dblclick();
        await expect.poll(() => requests).toBe(1);
      } finally {
        release();
      }
      await expect(page.getByRole("button", { name: /^Nombre / })).toContainText("Ana Revisada");
      await other.reload();
      await expect(name).toContainText("Ana Revisada");
      expect(requests).toBe(1);
    } finally {
      await other.close();
    }
  });

  test("reemplazar o abandonar una foto local sólo publica la que se guarda", async ({ page }) => {
    await open(page, "?seccion=datos-personales");
    const preview = page.getByRole("img", { name: "Avatar" });
    const save = page.getByRole("button", { name: "Guardar cambios" });

    async function selectPhoto(color: string) {
      const image = await page.evaluate((fill) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 128;
        const context = canvas.getContext("2d")!;
        context.fillStyle = fill;
        context.fillRect(0, 0, 128, 128);
        return canvas.toDataURL("image/png").split(",")[1]!;
      }, color);
      await page.locator('input[type="file"]').setInputFiles({
        name: "foto.png", mimeType: "image/png", buffer: Buffer.from(image, "base64"),
      });
      await page.getByRole("button", { name: "Recortar y usar" }).click();
      await expect(preview).toHaveAttribute("src", /^blob:/);
      await expect(save).toBeEnabled();
    }

    await selectPhoto("#a12121");
    const first = await preview.getAttribute("src");
    await selectPhoto("#15803d");
    expect(await preview.getAttribute("src")).not.toBe(first);
    expect(server.avatarUploads.size).toBe(0);

    await page.getByRole("button", { name: "Volver a Editar perfil" }).click();
    await page.getByRole("button", { name: "Volver al perfil" }).click();
    const confirmLeave = page.getByRole("dialog");
    await expect(confirmLeave).toContainText("¿Salir sin guardar?");
    await confirmLeave.getByRole("button", { name: "Seguir editando" }).click();
    await expect(confirmLeave).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Editar perfil" })).toBeVisible();
    await page.getByRole("button", { name: "Volver al perfil" }).click();
    await confirmLeave.getByRole("button", { name: "Salir sin guardar" }).click();
    await page.getByRole("button", { name: "Datos personales" }).click();
    await expect(preview).toHaveCount(0);
    expect(server.avatarUploads.size).toBe(0);

    await selectPhoto("#166534");
    await save.click();
    await expect(preview).toHaveAttribute("src", /^\/qa\/avatar\//);
    expect(server.avatarUploads.size).toBe(1);
    await page.reload();
    await expect(preview).toHaveAttribute("src", /^\/qa\/avatar\//);
  });

  test("bloquea caracteres del ID al teclear y conserva el borrador ante error de red", async ({ page }) => {
    await open(page, "?seccion=datos-personales&campo=username");
    const username = page.getByLabel("ID de usuario", { exact: true });
    await username.fill("NUEVO_ID");
    await expect(username).toHaveValue("nuevo_id");
    await expect(page.getByRole("status").filter({ hasText: "mayúsculas" })).toBeVisible();
    await username.press("End");
    await username.press(".");
    await expect(username).toHaveValue("nuevo_id");
    await expect(page.getByRole("status").filter({ hasText: "no admite puntos" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "está disponible" })).toBeVisible();
    await username.evaluate((input) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", "Ana López");
      (input as HTMLInputElement).select();
      input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    });
    await expect(username).toHaveValue("ana lópez");
    await expect(page.getByRole("alert")).toContainText("espacios");
    await username.fill("nuevo_id");
    await page.route("**/qa/guardar", (route) => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Guardar id de usuario" }).click();
    await expect(page.getByRole("alert")).toContainText("Conservamos tus cambios");
    await expect(username).toHaveValue("nuevo_id");
    await page.getByRole("button", { name: "Guardar id de usuario" }).click();
    await expect(page.getByRole("button", { name: /ID de usuario/ })).toContainText("@nuevo_id");
  });

  test("guarda otro contacto aunque el enlace de Facebook requiera corrección", async ({ page }) => {
    await open(page, "?seccion=contacto&campo=facebook_ruta");
    const facebook = page.getByLabel("Facebook", { exact: true });
    const badLink = "https://www.facebook.com/share/UNKNOWN123/";
    await facebook.fill(badLink);
    await page.getByRole("button", { name: "Volver a la sección" }).click();
    await page.getByRole("button", { name: /Instagram/ }).click();
    await page.getByLabel("Instagram", { exact: true }).fill("@Casa.Nueva");
    await page.getByRole("button", { name: "Volver a la sección" }).click();
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(facebook).toHaveValue(badLink);
    await expect(page.getByRole("alert")).toContainText("copia la dirección");
    await expect(page.getByRole("status")).toContainText("Instagram");
    await expect(facebook).toBeFocused();
    await facebook.fill("https://www.facebook.com/share/DemoProfile2026/?mibextid=demo");
    await page.getByRole("button", { name: "Guardar facebook" }).click();
    await expect(page.getByRole("button", { name: /Facebook/ })).toContainText("profile.php?id=12345678901234");
    await expect(page.getByRole("button", { name: /Instagram/ })).toContainText("casa.nueva");
    await expect(page.getByRole("switch", { name: /Messenger/ })).not.toBeChecked();
  });

  test("sin confirmación ofrece el alta oficial y deja editar los datos personales", async ({ page }) => {
    await open(page, "?prompt=seller-mode", { seller: false });
    await expect(page.getByRole("link", { name: "Activar Modo Vendedor" })).toHaveAttribute("href", "/empezar-a-vender");
    await expect(page.getByRole("switch", { name: "Modo Vendedor" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Guardar cambios" })).toHaveCount(0);
    await page.getByRole("button", { name: "Volver a Editar perfil" }).click();
    await page.getByRole("button", { name: "Datos personales" }).click();
    await expect(page.getByRole("heading", { name: "Datos personales" })).toBeVisible();
  });

  test("cambiar a Casual conserva los datos de la tienda al volver a Negocio", async ({ page }) => {
    await open(page, "?seccion=negocio");
    const storeName = page.getByRole("button", { name: /Nombre de la tienda/ });
    const storeDescription = page.getByRole("button", { name: /Descripción de la tienda/ });
    const casual = page.getByRole("button", { name: "Casual", exact: true });
    const business = page.getByRole("button", { name: "Negocio", exact: true });
    const save = page.getByRole("button", { name: "Guardar cambios" });

    await expect(storeName).toContainText("Casa Ana");
    await expect(storeDescription).toContainText("Productos hechos en casa.");
    await casual.click();
    await expect(storeName).toHaveCount(0);
    await expect(storeDescription).toHaveCount(0);
    await save.click();
    await expect(page.getByRole("status")).toContainText(/guardado/i);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.reload();
    await expect(casual).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("switch", { name: "Modo Vendedor" })).toBeChecked();
    await business.click();
    await expect(storeName).toContainText("Casa Ana");
    await expect(storeDescription).toContainText("Productos hechos en casa.");
    await save.click();
    await expect(page.getByRole("status")).toContainText(/guardado/i);
    await page.reload();
    await expect(business).toHaveAttribute("aria-pressed", "true");
    await expect(storeName).toContainText("Casa Ana");
    await expect(storeDescription).toContainText("Productos hechos en casa.");
  });

  test("con confirmación puede reactivar el modo y confirmar la desactivación", async ({ page }) => {
    await open(page, "?prompt=seller-mode", { seller: false, confirmedVisibility: true });
    await expect(page.getByRole("heading", { name: "Modo Vendedor y negocio" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Ya casi eres vendedor");
    const seller = page.getByRole("switch", { name: /Modo Vendedor/ });
    await expect(seller).toBeChecked();
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByRole("status")).toContainText(/guardado/i);
    await seller.focus();
    await seller.press("Space");
    await expect(seller).not.toBeChecked();
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("pausarán");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(dialog).toContainText("pausarán");
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await dialog.getByRole("button", { name: "Desactivar Modo Vendedor" }).click();
    await expect(page.getByRole("status").filter({ hasText: /guardado/i })).toBeVisible();
    await page.getByRole("button", { name: "Volver a Editar perfil" }).click();
    await expect(page.getByRole("button", { name: "Contacto y redes sociales" })).toHaveCount(0);
  });
});
