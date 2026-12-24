/**
 * El único guion de conectar.vicinomarket.com. Corre en /conectar/[red]
 * (lib/redes/paginas-del-viaje.ts): toma el boleto del fragmento, lo borra de la
 * barra y lo cambia por la tienda en /api/redes/boleto.
 *
 * El boleto y lo que contesta el servidor viven en variables y no se guardan ni se
 * escriben en la consola. El servidor los manda como datos: aquí nada se vuelve HTML.
 *
 * Va suelto y sin compilar: tiene que leerlo tal cual un Safari 15.4.
 */
(function () {
  "use strict";
  const ESPERA_MS = 20000;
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

  function mostrarTienda(datos) {
    escribir("tienda", datos.tienda);
    escribir("usuario", "@" + datos.usuario);
    escribir("desde", datos.desde);
    const seguir = document.getElementById("seguir");
    if (datos.destino) seguir.href = datos.destino;
    seguir.hidden = !datos.destino;
    document.getElementById("sin-meta").hidden = Boolean(datos.destino);
    mostrar("tienda");
  }

  function sinRespuesta(motivo) {
    escribir("motivo", typeof motivo === "string" ? motivo : SIN_RED);
    mostrar("sin-respuesta");
  }

  async function pedir() {
    const corte = new AbortController();
    const reloj = setTimeout(function () { corte.abort(); }, ESPERA_MS);
    try {
      const respuesta = await fetch("/api/redes/boleto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ boleto: boleto }),
        cache: "no-store",
        signal: corte.signal,
      });
      const datos = await respuesta.json().catch(function () { return null; });
      return { estado: respuesta.status, datos: datos };
    } finally {
      clearTimeout(reloj);
    }
  }

  async function abrir() {
    mostrar("abriendo");
    try {
      const { estado, datos } = await pedir();
      if (estado >= 400 && estado < 500 && estado !== 429) mostrar("vencida");
      else if (estado !== 200 || !datos) sinRespuesta(datos && datos.error);
      // El boleto dice de qué red es, no la dirección.
      else if (datos.red !== red) mostrar("vencida");
      else mostrarTienda(datos);
    } catch {
      sinRespuesta();
    }
  }

  document.getElementById("reintentar").addEventListener("click", abrir);
  if (boleto) abrir();
  else mostrar("vencida");
})();
