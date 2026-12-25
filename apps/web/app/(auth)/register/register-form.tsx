"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { guardarCorreoAuth, limpiarCorreoAuth, useCorreoAuth, hrefAuth } from "@/lib/auth/contexto-temporal";
import { useRouter, useSearchParams } from "next/navigation";
import { anotarLlegada } from "@/lib/auth/llegada";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { vieneAVender } from "@/lib/auth/viene-a-vender";
import Link from "next/link";
import { signUp } from "../actions";
import { useEntrarConProveedor, type ProveedorDeEntrada } from "@/hooks/use-entrar-con-proveedor";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { SIN_CUPO_DE_CORREOS, seAcaboElCupoDeCorreos } from "@/lib/auth/otp-formato";
import {
  borrarPendiente,
  guardarPendiente,
  leerPendiente,
  leerPendienteServidor,
  limpiarSiVencio,
  suscribirPendiente,
} from "@/lib/auth/verificacion-pendiente";
import { VerificarCodigo } from "./verificar-codigo";
import { ArrowRight, Loader2 } from "lucide-react";
import { AvisoNavegadorDeOtraApp } from "@/components/auth/aviso-navegador-de-otra-app";
import { BotonesDeProveedor } from "@/components/auth/botones-de-proveedor";
import { LegalFooter } from "@/components/auth/legal-footer";
import { PARAM_AGREGANDO, hrefAgregarCuenta } from "@/lib/cuentas/agregando-cuenta";
import { traerALaVista } from "@/lib/traer-a-la-vista";
import { AvisoAgregandoCuenta } from "@/components/cuentas/aviso-agregando-cuenta";

const suscribirInicio = () => () => {};
const inicioCliente = () => true;
const inicioServidor = () => false;

function Separador({ children }: { children: string }) {
  return (
    <div className="relative py-2">
      <div className="absolute inset-0 flex items-center">
        <span className="w-full border-t border-border/50" />
      </div>
      <div className="relative flex justify-center text-xs uppercase">
        <span className="bg-auth-card px-3 text-muted-foreground font-medium tracking-wider">{children}</span>
      </div>
    </div>
  );
}

export function RegisterForm() {
  // Los campos controlados no deben aceptar escritura antes de hidratar:
  // Safari puede borrar lo escrito al sustituir el HTML inicial por React.
  const listo = useSyncExternalStore(suscribirInicio, inicioCliente, inicioServidor);
  const [nombre, setNombre] = useState("");
  const [email, setEmail] = useCorreoAuth();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const [existente, setExistente] = useState(false);
  // El registro con correo no puede seguir ahora: Google y Apple suben junto al
  // error. Se decide con cada respuesta y no al enviar, para que no salten.
  const [atorado, setAtorado] = useState(false);

  // Respaldo en memoria del correo pendiente.
  //
  // guardarPendiente() puede fallar en silencio: Safari con «Bloquear todas las
  // cookies», un WebView con el almacenamiento apagado, la cuota llena. Sin
  // este respaldo, en esos navegadores el alta se completaba, el correo salía,
  // y la pantalla NO CAMBIABA — ni casillas ni mensaje, porque el aviso de
  // texto que había antes se quitó al meter el código. La persona se quedaba
  // mirando el formulario creyendo que no había pasado nada, y volvía a darle
  // a "Crear cuenta".
  // Sirve además para un segundo propósito: cuando la verificación cuaja, este
  // estado retiene el correo mientras se limpia el dispositivo, de modo que la
  // pantalla del código no se desmonte a mitad de la navegación de salida.
  const [pendienteMemoria, setPendienteMemoria] = useState<string | null>(null);

  // Correo cuya verificacion esta a medias. Mientras no sea null, esta pantalla
  // deja de ser el formulario y pasa a ser las seis casillas del codigo.
  //
  // Sustituye al aviso de texto "revisa tu correo" que vivia aqui. Aquel aviso
  // era el final del camino DENTRO de la app: a partir de ahi la persona se iba
  // al cliente de correo y volvia por un enlace, abierto en otro navegador, sin
  // la cookie del verificador PKCE que se creo aqui. De ahi sale el fallo que
  // app/auth/callback-server/route.ts lleva apanando con una pagina de rescate.
  // Con el codigo nadie cambia de navegador: se vuelve a esta misma pantalla.
  //
  // No es useState: el dato vive en el dispositivo, no en este componente. Asi
  // salir a la app de correo y volver (que en movil puede significar que el
  // sistema mato la app entera) no cuesta el registro. Si se perdiera, quien
  // volviera veria el formulario vacio y volveria a darle a "Crear cuenta",
  // que con el correo ya dado de alta no manda codigo nuevo: encallado.
  const pendiente = useSyncExternalStore(
    suscribirPendiente,
    leerPendiente,
    leerPendienteServidor,
  );

  // El rastro caducado se tira aqui y no al leerlo, porque leerlo ocurre
  // durante el render y escribir durante el render es justo lo que no se hace.
  useEffect(() => {
    limpiarSiVencio();
  }, []);
  const router = useRouter();
  const searchParams = useSearchParams();
  // El destino acompana a la persona por los CUATRO caminos de entrada:
  // email, Google, Apple, y el salto a iniciar sesion.
  const destino = searchParams.get("next");
  const proveedor = useEntrarConProveedor(destino, setError);
  // Agregando OTRA cuenta (lib/cuentas/agregando-cuenta.ts): hay sesion, se
  // pinta el aviso y el salto a iniciar sesion conserva la intencion.
  const agregando = searchParams.get(PARAM_AGREGANDO) === "1";
  const hrefLogin = agregando
    ? hrefAgregarCuenta("/login")
    : destino
      ? `/login?next=${encodeURIComponent(destinoAutenticadoSeguro(destino))}`
      : "/login";

  // El correo pendiente sale del dispositivo si se pudo escribir, y si no, de
  // memoria. El del dispositivo manda, porque es el que sobrevive a que el
  // sistema mate la app.
  const enVerificacion = pendiente ?? pendienteMemoria;

  /** Pasa a las casillas del código, escriba o no el almacenamiento. */
  function abrirVerificacion(correo: string) {
    // Escribir en el store repinta esta pantalla solo; el estado en memoria es
    // el que la repinta cuando el store no está disponible.
    guardarPendiente(correo);
    setPendienteMemoria(correo);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!listo || submitting.current) return;
    setError("");
    setAviso("");

    if (password.length < 6) {
      setError("La contraseña debe tener al menos 6 caracteres");
      return;
    }

    setLoading(true);
    submitting.current = true;

    // El correo se normaliza con la misma regla que el servidor (trim +
    // minusculas) para que lo que se pinta en pantalla, lo que se guarda en el
    // dispositivo y lo que se manda a verificar sean literalmente el mismo dato.
    const correo = email.trim().toLowerCase();

    // Con tope y con catch. Sin ellos, en una red que se cae a mitad —que es lo
    // normal en un movil— el fetch de la accion se queda colgado hasta que lo
    // tumbe el sistema, y como el boton esta deshabilitado mientras `loading`,
    // la unica salida era cerrar la app. Y si la promesa rechazaba, handleSubmit
    // lanzaba sin que nadie lo recogiera: mismo resultado, spinner eterno.
    let result;
    try {
      result = await conTope(signUp(correo, password, nombre, destino));
    } catch (err) {
      setError(
        esTope(err)
          ? "Tardó demasiado. Revisa tu conexión y vuelve a intentarlo."
          : "No pudimos conectar. Revisa tu conexión e intenta de nuevo.",
      );
      setLoading(false);
      return;
    } finally {
      submitting.current = false;
    }

    setAtorado(false);
    if (result.estado === "existente") {
      borrarPendiente();
      setPendienteMemoria(null);
      setPassword("");
      guardarCorreoAuth(correo);
      setEmail(correo);
      setExistente(true);
      setLoading(false);
      return;
    }

    if (result.error) {
      const msg = result.error.toLowerCase();
      if (result.sessionUnavailable || result.invalidInput) {
        setError(result.error);
        setLoading(false);
      } else if (result.error.startsWith("No pudimos") || result.error.startsWith("Demasiados intentos")) {
        // Vienen listos para leerse; al tope, con los minutos que faltan.
        setError(result.error);
        setAtorado(true);
        setLoading(false);
      } else if (msg.includes("security purposes") || msg.includes("only request this after")) {
        setError("Espera unos momentos antes de solicitar otro registro. Si ya tienes cuenta, inicia sesión.");
        setAtorado(true);
        setLoading(false);
      } else if (msg.includes("demasiadas") || msg.includes("too many")) {
        setError("Demasiados intentos. Espera un momento e intenta de nuevo.");
        setAtorado(true);
        setLoading(false);
      } else if (seAcaboElCupoDeCorreos(msg)) {
        setError(SIN_CUPO_DE_CORREOS);
        setAtorado(true);
        setLoading(false);
      } else if (msg.includes("rate limit") || msg.includes("sending confirmation email")) {
        setError(
          "No pudimos enviar el correo de confirmación en este momento. Espera unos minutos e intenta de nuevo.",
        );
        setAtorado(true);
        setLoading(false);
      } else if (msg.includes("database error saving new user")) {
        setError(
          "Ocurrió un problema al crear tu perfil. Intenta de nuevo; si persiste, contáctanos.",
        );
        setLoading(false);
      } else {
        setError("Error al crear la cuenta. Intenta de nuevo.");
        setLoading(false);
      }
      return;
    }

    if (result.alreadyLoggedIn || result.hasSession) {
      // Si el servidor detecto sesion activa o la cuenta se creo con sesion emitida,
      // redirige al destino seguro previniendo bucles hacia login o register.
      anotarLlegada(destino);
      router.replace(destinoAutenticadoSeguro(destino));
      router.refresh();
      return;
    }

    // Only a real new signup enters verification; duplicates stay in the form.
    if (result.estado !== "verificacion_pendiente") {
      setError("No pudimos completar el registro. Intenta de nuevo.");
      setLoading(false);
      return;
    }
    abrirVerificacion(correo);
    setLoading(false);
  }

  function entrarCon(cual: ProveedorDeEntrada) {
    setError("");
    return proveedor.entrar(cual);
  }

  // Las seis casillas sustituyen al formulario dentro de la misma tarjeta. La
  // transicion es instantanea porque no hay navegacion de por medio: es el
  // mismo componente pintando otra cosa.
  if (enVerificacion) {
    return (
      <VerificarCodigo
        email={enVerificacion}
        destino={destino}
        avisoInicial={aviso}
        onCambiarCorreo={() => {
          borrarPendiente();
          setPendienteMemoria(null);
          setError("");
          setAviso("");
        }}
        onVerificado={() => {
          // El orden importa y es la mitad del arreglo. Primero se fija el
          // correo EN MEMORIA y despues se limpia el dispositivo: asi
          // `enVerificacion` nunca llega a ser null y la pantalla del codigo
          // sigue montada, con su acuse de exito, mientras la navegacion viaja.
          // Al reves —limpiar y ya— el store notifica, `pendiente` pasa a null,
          // esta rama deja de tomarse y reaparece el formulario vacio, que es
          // exactamente el fallo que esto viene a quitar.
          setPendienteMemoria(enVerificacion);
          borrarPendiente();
        }}
      />
    );
  }

  if (existente) {
    return (
      <div className="space-y-4">
        <div role="status" className="space-y-3 text-center">
          <h1 className="font-heading text-2xl font-bold">Ya existe una cuenta con este correo.</h1>
          <p className="break-all text-sm font-medium">{email}</p>
          <p className="text-sm text-muted-foreground">Inicia sesión o recupera tu contraseña para continuar.</p>
        </div>
        <Link href={hrefLogin} onClick={() => guardarCorreoAuth(email)} className="flex min-h-12 items-center justify-center rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground">Iniciar sesión</Link>
        <Link href={hrefAuth("/forgot-password", destino)} onClick={() => guardarCorreoAuth(email)} className="flex min-h-12 items-center justify-center rounded-xl border border-primary px-4 py-3 text-sm font-semibold text-brand-texto">Recuperar contraseña</Link>
        <button type="button" onClick={() => { limpiarCorreoAuth(); setExistente(false); setEmail(""); setError(""); }} className="min-h-12 w-full text-sm text-muted-foreground">Cambiar correo</button>
      </div>
    );
  }

  // A quien llega a vender se le enseñan primero Google y Apple: por correo salen pocos códigos por hora.
  const vende = !agregando && vieneAVender(destino);
  const encabezado = agregando
    ? { titulo: "Otra cuenta en VICINO", texto: "Crea la cuenta nueva; la actual sigue guardada" }
    : vende
      ? { titulo: "Vende en VICINO", texto: "Crea tu cuenta y publica gratis" }
      : { titulo: "Únete a VICINO", texto: "Crea tu cuenta para empezar" };

  const botonesDeProveedor = (
    <BotonesDeProveedor alElegir={entrarCon} desactivados={!listo || proveedor.ocupado} />
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* El titulo vive aqui y no en page.tsx porque tiene que cambiar cuando
          cambia la pantalla: "Crea tu cuenta para empezar" encima de unas
          casillas de codigo describe un paso que ya paso. */}
      <div className="mb-6 space-y-1.5 text-center">
        <h1 className="font-heading text-2xl font-bold">{encabezado.titulo}</h1>
        <p className="text-sm text-muted-foreground">{encabezado.texto}</p>
      </div>

      <AvisoNavegadorDeOtraApp />

      {agregando && <AvisoAgregandoCuenta />}

      {error && (
        <div
          ref={traerALaVista}
          role="alert"
          className="rounded-xl bg-[rgba(255,59,48,0.08)] p-3 text-sm text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]"
        >
          {error}
        </div>
      )}

      {atorado && (
        <>
          <p className="text-center text-sm text-muted-foreground">También puedes entrar con Google o con Apple.</p>
          {botonesDeProveedor}
        </>
      )}

      {vende && !atorado && (
        <>
          {botonesDeProveedor}
          <Separador>o con tu correo</Separador>
        </>
      )}

      <div className="space-y-2">
        <label htmlFor="nombre" className="text-sm font-medium text-foreground/80">
          Nombre completo
        </label>
        <input
          id="nombre"
          type="text"
          disabled={!listo}
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          required
          placeholder="Tu nombre"
          className="w-full rounded-xl border border-border/50 bg-auth-input text-auth-text px-4 py-3 text-sm outline-none transition-all focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="email" className="text-sm font-medium text-foreground/80">
          Email
        </label>
        <input
          id="email"
          type="email"
          disabled={!listo}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          placeholder="tu@email.com"
          className="w-full rounded-xl border border-border/50 bg-auth-input text-auth-text px-4 py-3 text-sm outline-none transition-all focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className="text-sm font-medium text-foreground/80">
          Contraseña
        </label>
        <input
          id="password"
          type="password"
          disabled={!listo}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={6}
          placeholder="Mínimo 6 caracteres"
          className="w-full rounded-xl border border-border/50 bg-auth-input text-auth-text px-4 py-3 text-sm outline-none transition-all focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <button
        type="submit"
        disabled={loading || !listo}
        className="group relative flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all duration-200 hover:bg-primary/90 hover:shadow-md active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none mt-2"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            Crear cuenta
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
          </>
        )}
      </button>

      {!vende && !atorado && (
        <>
          <Separador>o continuar con</Separador>
          {botonesDeProveedor}
        </>
      )}

      <LegalFooter />

      <p className="text-center text-sm text-muted-foreground pt-2">
        ¿Ya tienes cuenta?{" "}
        {/* Conserva el destino al saltar a iniciar sesion: sin esto, quien se
            equivoca de pestana pierde a donde iba. */}
        <Link href={hrefLogin} className="font-semibold text-brand-texto hover:underline">
          Inicia sesión
        </Link>
      </p>
    </form>
  );
}
