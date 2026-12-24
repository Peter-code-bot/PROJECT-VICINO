/**
 * El guion de /conectar/[red] (lib/redes/paginas-del-viaje.ts): toma el boleto del
 * fragmento, lo borra de la barra y lo cambia por la tienda en /api/redes/boleto. En
 * WhatsApp, a partir de ahí sigue whatsapp.js.
 *
 * El boleto y lo que contesta el servidor viven en variables y no se guardan ni se
 * escriben en la consola. El servidor los manda como datos: aquí nada se vuelve HTML.
 *
 * Va suelto y sin compilar: tiene que leerlo tal cual un Safari 15.4.
 */
(function () {
  "use strict";
  const SIN_RED = "Revisa tu internet e inténtalo de nuevo.";

  const encontrado = /(?:^#|&)boleto=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash);
  const boleto = encontrado ? encontrado[1] : null;
  // Antes que nada, para que no quede en el historial ni en una captura.
  history.replaceState(null, "", location.pathname);

  const red = document.getElementById("abriendo").dataset.red;

  function mostrar(cual) {
    document.querySelectorAll("section").forEach(function (seccion) {
      seccion.hidden = seccion.id !== cual;
    });
    document.querySelector("#" + cual + " h1").focus();
  }

  function escribir(dato, texto) {
    document.querySelectorAll('[data-dato="' + dato + '"]').forEach(function (lugar) {
      lugar.textContent = texto;
    });
  }

  /**
   * Le manda algo al servidor. `bien` recibe lo que contestó; si no se pudo, sale la
   * sección `siNo` con el motivo, que es la que deja reintentar.
   */
  async function mandar(ruta, cuerpo, { espera, bien, siNo }) {
    try {
      const { estado, datos } = await pedir(ruta, cuerpo, espera);
      if (estado >= 400 && estado < 500 && estado !== 429) mostrar("vencida");
      else if (estado !== 200 || !datos) noSePudo(siNo, datos && datos.error);
      else bien(datos);
    } catch {
      noSePudo(siNo);
    }
  }

  function mostrarTienda(datos) {
    escribir("tienda", datos.tienda);
    escribir("usuario", "@" + datos.usuario);
    escribir("desde", datos.desde);
    const seguir = document.getElementById("seguir");
    if (datos.destino) seguir.href = datos.destino;
    seguir.hidden = !datos.destino;
    document.getElementById("sin-meta").hidden = Boolean(datos.destino);
    mostrar("tienda");
    // WhatsApp no va a una dirección: whatsapp.js abre su ventana, y esconde «sin-meta» en cuanto
    // la recibe. Si no cargó, se queda a la vista.
    if (datos.ventana) document.dispatchEvent(new CustomEvent("ventana", { detail: { ventana: datos.ventana, mostrar, escribir, mandar } }));
  }

  function noSePudo(seccion, motivo) {
    escribir("motivo", typeof motivo === "string" ? motivo : SIN_RED);
    mostrar(seccion);
  }

  async function pedir(ruta, cuerpo, espera) {
    const corte = new AbortController();
    const reloj = setTimeout(function () { corte.abort(); }, espera);
    try {
      const respuesta = await fetch(ruta, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
        cache: "no-store",
        signal: corte.signal,
      });
      const datos = await respuesta.json().catch(function () { return null; });
      return { estado: respuesta.status, datos: datos };
    } finally {
      clearTimeout(reloj);
    }
  }

  function abrir() {
    mostrar("abriendo");
    mandar("/api/redes/boleto", { boleto: boleto }, {
      espera: 20000,
      siNo: "sin-respuesta",
      // El boleto dice de qué red es, no la dirección.
      bien: function (datos) { if (datos.red === red) mostrarTienda(datos); else mostrar("vencida"); },
    });
  }

  document.getElementById("reintentar").addEventListener("click", abrir);
  if (boleto) abrir();
  else mostrar("vencida");
})();
