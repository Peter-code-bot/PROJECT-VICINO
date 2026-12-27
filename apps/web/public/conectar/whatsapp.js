/**
 * Lo que sigue en /conectar/whatsapp (lib/redes/pagina-de-whatsapp.ts) cuando viaje.js ya
 * cambió el boleto y lo borró de la barra: su ventana la abre el script de Facebook, y el
 * código no regresa a ninguna dirección, se lo da a esta página.
 *
 * De la ventana solo se manda ese código. Sus avisos sirven para explicar por qué no lo
 * hubo: los ids que traen no se leen, porque qué cuentas compartió se lo dice Meta al
 * servidor.
 *
 * Igual que viaje.js: nada se guarda ni sale en la consola, y va suelto y sin compilar,
 * para que lo lea tal cual un Safari 15.4.
 */
(function () {
  "use strict";
  const SCRIPT_DE_FACEBOOK = "https://connect.facebook.net/en_US/sdk.js";
  const ESPERA_DEL_SCRIPT_MS = 15000;
  // Meta no dice si su aviso llega antes o después de contestar que no hay código.
  const ESPERA_DEL_AVISO_MS = 1500;
  // Un poco más de lo que dura la ruta. El código vive cinco minutos: alcanza para otra.
  const ESPERA_DEL_SERVIDOR_MS = 65000;
  // En la ventana se van varios minutos. Abrirla cuando al viaje le queda menos que esto es hacer todo
  // el trámite, con sus cambios en el teléfono, para que ya no conecte nada.
  const LO_QUE_TARDA_MS = 5 * 60000;
  // Lo que dura un viaje. Solo cuenta si el servidor no dijo cuánto le queda.
  const VIAJE_MS = 15 * 60000;
  // Con menos de esto para abrirla ni se empieza: se le vencería mientras lee.
  const MUY_POCO_MS = 60000;
  // El dominio completo: comparar solo cómo termina deja pasar «otrofacebook.com».
  const DE_FACEBOOK = /^https:\/\/(?:[a-z0-9][a-z0-9-]*\.)*facebook\.com$/;

  const seguir = document.getElementById("seguir");
  const otraVez = document.getElementById("otra-vez");
  const avisos = Array.from(document.querySelectorAll("[data-paso], [data-errores]"));

  const paso = (nombre) => avisos.find((aviso) => aviso.dataset.paso === nombre);
  const delError = (numero) => avisos.find((aviso) => (aviso.dataset.errores || "").split(" ").includes(numero)) || paso("otro");

  function decir(cual) {
    avisos.forEach(function (aviso) { aviso.hidden = aviso !== cual; });
  }

  function leer(texto) {
    try {
      const aviso = JSON.parse(texto);
      return aviso && aviso.type === "WA_EMBEDDED_SIGNUP" ? aviso : null;
    } catch {
      return null;
    }
  }

  function empezar({ ventana, mostrar, escribir, mandar }) {
    const desde = Date.now();
    // Hasta cuándo se puede abrir la ventana. El viaje empezó en VICINO, antes que esta página.
    const plazo = (typeof ventana.segundos === "number" ? ventana.segundos * 1000 : VIAJE_MS) - LO_QUE_TARDA_MS;
    let listo = false;
    let reloj;
    // «Reintentar» se esconde con el foco puesto: después va al botón que salga.
    let devolverFoco = false;
    let vencio = plazo < MUY_POCO_MS;
    let codigo = null;
    // De la última ventana: si sigue abierta, si ya contestó que no hay código, y lo que avisó.
    let abierta = false;
    let sinCodigo = false;
    let porQueNo = null;
    let fallo = false;

    // También mira la hora: con la página en segundo plano, el reloj de abajo se atrasa.
    function seVencio() {
      vencio = vencio || Date.now() - desde >= plazo;
      if (!vencio || codigo) return false;
      mostrar("vencida");
      return true;
    }

    function noCargo() {
      clearTimeout(reloj);
      if (listo) return;
      decir(paso("sin-script"));
      otraVez.hidden = false;
      if (devolverFoco) otraVez.focus();
    }

    function cargar() {
      decir(paso("preparando"));
      otraVez.hidden = true;
      reloj = setTimeout(noCargo, ESPERA_DEL_SCRIPT_MS);
      // El de Facebook no hace nada si ya hay un FB, aunque se haya quedado a medias.
      window.FB = undefined;
      const script = document.createElement("script");
      script.src = SCRIPT_DE_FACEBOOK;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.onerror = noCargo;
      document.head.appendChild(script);
    }

    function mandarCodigo() {
      mostrar("terminando");
      mandar("/api/redes/whatsapp/codigo", { estado: ventana.estado, codigo: codigo }, {
        espera: ESPERA_DEL_SERVIDOR_MS,
        siNo: "sin-terminar",
        bien: function (datos) { location.replace("/conectar/listo?v=" + datos.clave); },
      });
    }

    function alVolver(respuesta) {
      if (codigo) return;
      const suyo = respuesta && respuesta.authResponse && respuesta.authResponse.code;
      if (typeof suyo === "string" && suyo) {
        codigo = suyo;
        mandarCodigo();
        return;
      }
      abierta = false;
      sinCodigo = true;
      setTimeout(function () {
        if (!sinCodigo || codigo) return;
        // Un error dice qué hacer en el teléfono: vencerse no lo tapa. El siguiente toque sí lo dice.
        if (fallo || !seVencio()) decir(porQueNo || paso("sin-aviso"));
      }, ESPERA_DEL_AVISO_MS);
    }

    function alAvisar({ origin, data: texto }) {
      const aviso = DE_FACEBOOK.test(origin) ? leer(texto) : null;
      if (!aviso || codigo) return;
      if (aviso.event === "ERROR") {
        const numero = /^\d{1,10}$/.exec(String(aviso.data && aviso.data.error_code));
        escribir("numero", numero ? numero[0] : "");
        porQueNo = numero ? delError(numero[0]) : paso("error");
        fallo = true;
      } else if (aviso.event === "CANCEL") {
        // Cerrar la ventana después de un error no lo tapa.
        porQueNo = porQueNo || paso("cancelada");
      } else if (aviso.event === "FINISH" || aviso.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
        porQueNo = paso("sin-finish");
        fallo = false;
        // Llegó al final: el código puede venir en camino.
        if (!sinCodigo) return;
      } else return;
      decir(porQueNo);
    }

    // Ya queda muy poco: se dice aquí, antes de que empiece nada. Todavía no se vence, pero ya no alcanza.
    if (vencio) escribir("fin", "Ya no alcanza el tiempo");
    if (seVencio()) return;

    // Su script deja un FB de relleno y llama a esto cuando ya sirve.
    window.fbAsyncInit = function () {
      if (listo) return;
      window.FB.init({ appId: ventana.app, version: ventana.version });
      // Hasta aquí: si no arranca, el reloj deja reintentar.
      listo = true;
      decir(paso("lista"));
      otraVez.hidden = true;
      seguir.hidden = false;
      if (devolverFoco) seguir.focus();
    };
    window.addEventListener("message", alAvisar);
    otraVez.addEventListener("click", function () {
      if (seVencio()) return;
      devolverFoco = true;
      cargar();
    });
    document.getElementById("mandar-otra-vez").addEventListener("click", mandarCodigo);
    seguir.addEventListener("click", function () {
      if (seVencio()) return;
      abierta = true;
      sinCodigo = false;
      porQueNo = null;
      fallo = false;
      decir(paso("abierta"));
      // Tal como lo pide la versión 5, que conserva la app del teléfono sin decirle nada más.
      window.FB.login(alVolver, {
        config_id: ventana.configuracion,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, version: "v5" },
      });
    });
    // viaje.js lo deja a la vista por si este guion no carga.
    document.getElementById("sin-meta").hidden = true;
    setTimeout(function () {
      vencio = true;
      // Con la ventana abierta no se le quita: todavía puede terminar.
      if (!abierta) seVencio();
    }, plazo);
    cargar();
  }

  document.addEventListener("ventana", function (evento) { empezar(evento.detail); }, { once: true });
})();
