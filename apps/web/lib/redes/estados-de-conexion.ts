/**
 * Los estados de «Mis redes»: cómo se llama cada uno, qué significa para quien
 * vende y qué puede hacer. Todo el texto de la pantalla que depende del estado
 * está aquí; la pantalla solo lo pinta.
 */

export const REDES_CONECTABLES = ["instagram", "messenger", "whatsapp"] as const;
export type RedConectable = (typeof REDES_CONECTABLES)[number];

export const ESTADOS_DE_CONEXION = [
  "no_conectado",
  "conectando",
  "conectado",
  "falta_permiso",
  "mensajes_apagados",
  "reconectar",
  "sin_meta",
  "desconectado",
  "en_pausa",
] as const;
export type EstadoDeConexion = (typeof ESTADOS_DE_CONEXION)[number];

export type PermisoDeRed = "ver_cuenta" | "mensajes";

export interface ConexionDeRed {
  red: RedConectable;
  estado: EstadoDeConexion;
  /** Cómo la reconoce su dueño: el @usuario, el nombre de la página o el número. */
  cuenta: string | null;
  /** Los que dio de verdad, no los que se le pidieron. Ya se saben desde «Conectando…». */
  permisos: readonly PermisoDeRed[];
  /** Desconectada, sus conversaciones se borran solas a los 30 días. Con la base de antes no, ni las de una del equipo. */
  seBorra?: true;
  /** Cuál es, si su tienda la puede quitar ahora con sus conversaciones. En pausa no viene: la quita el equipo. */
  paraQuitar?: string;
  /** Ya desconectada: hasta qué día pueden seguir sus conversaciones, escrito para leerse. `null`: ya se borraron. */
  siguenHasta?: string | null;
  /** Qué pasó al volver de la red: canceló, se venció… Sale debajo de ella cada vez que llega: se manda una sola vez. */
  aviso?: string;
}

/** Dejar de tenerla: sus conversaciones se quedan un tiempo, o se borran ahí mismo. Las dos preguntan antes. */
export type FormaDeSoltar = "desconectar" | "quitar";

/** Lo que la pantalla le pide al servidor. */
export type AccionDeRed = "conectar" | "comprobar" | FormaDeSoltar;

/**
 * Cómo quedó esa red, o por qué no se pudo: el motivo se lee tal cual debajo de ella.
 * `abierta`: se abrió su página, y la red sigue como estaba hasta que la persona regrese.
 */
export type RespuestaDeRed = { conexion: ConexionDeRed } | { abierta: true } | { error: string };

/**
 * `conectar` contesta en cuanto abre la página de la red, sin esperar a que la
 * persona termine ahí: la pantalla deja de esperar una respuesta a los 20 segundos.
 * `quitar` lleva la que se ve (`paraQuitar`): si la tienda ya tiene otra, no se quita ninguna.
 */
export type AccionesDeRedes = Record<Exclude<AccionDeRed, "quitar">, (red: RedConectable) => Promise<RespuestaDeRed>> & {
  quitar: (red: RedConectable, canal: string | undefined) => Promise<RespuestaDeRed>;
};

export type TonoDeEstado = "neutro" | "en_curso" | "bien" | "atencion" | "pausa";

interface AccionPrincipal {
  /** `abrir_opciones` y `escribir` no le piden nada al servidor. */
  hace: Exclude<AccionDeRed, FormaDeSoltar> | "abrir_opciones" | "escribir";
  texto: string;
  /** Lo que se le agrega a `texto` para quien lo oye: hay un «Conectar» por red. */
  complemento: string;
}

export interface VistaDeConexion {
  etiqueta: string;
  tono: TonoDeEstado;
  explicacion: string;
  /** El camino en la app de la red. `nombre` es lo que la persona tiene que encontrar ahí. */
  pasos: ReadonlyArray<{ haz: string; nombre: string }>;
  principal: AccionPrincipal;
  /** Hay una cuenta enlazada: se pueden ver sus permisos y desconectarla. */
  conOpciones: boolean;
}

export const NOMBRE_DE_RED: Record<RedConectable, string> = {
  instagram: "Instagram",
  messenger: "Messenger",
  whatsapp: "WhatsApp",
};

/**
 * Lo que se desconecta en VICINO puede seguir conectado en el teléfono: esto lo quita ahí. Meta lo
 * publica en inglés, «Settings > Account > Business Platform > Disconnect Account».
 */
export const DESCONECTAR_EN_WHATSAPP_BUSINESS = "Ajustes > Cuenta > Plataforma de negocio > Desconectar";

/** Lo que pide cada red, dicho antes de empezar y no cuando ya falló. */
const QUE_CONECTAR: Record<RedConectable, string> = {
  instagram: "Conecta la cuenta de tu negocio. Tiene que ser profesional, no personal.",
  messenger: "Conecta la página de Facebook de tu negocio.",
  whatsapp: "Conecta el número que tu negocio usa en la app WhatsApp Business.",
};

const PASOS_PARA_PRENDER_MENSAJES: Record<RedConectable, VistaDeConexion["pasos"]> = {
  instagram: [
    { haz: "En Instagram, abre", nombre: "Configuración" },
    { haz: "Entra a", nombre: "Mensajes y respuestas a historias" },
    { haz: "Entra a", nombre: "Controles de mensajes" },
    { haz: "Entra a", nombre: "Herramientas conectadas" },
    { haz: "Prende", nombre: "Permitir acceso a mensajes" },
  ],
  messenger: [],
  whatsapp: [],
};

const TEXTO_DE_PERMISO: Record<PermisoDeRed, string> = {
  ver_cuenta: "Ver el nombre de tu cuenta",
  mensajes: "Leer y contestar tus mensajes",
};

/** Las tres sin conectar: lo que ve quien todavía no conecta ninguna. */
export const SIN_CONEXIONES: readonly ConexionDeRed[] = REDES_CONECTABLES.map((red) => ({
  red,
  estado: "no_conectado",
  cuenta: null,
  permisos: [],
}));

export const SIGUE_IGUAL = "Acabamos de comprobarlo: sigue igual.";

/** «A lo más»: si en Facebook pide que se borre lo suyo, se van antes. Sin día, con la base de antes: esa no las borra. */
const siguenEnMensajes = (hasta?: string | null): string =>
  hasta === null ? "Tus conversaciones ya se borraron." : `Tus conversaciones siguen en Mensajes${hasta ? `, a lo más hasta el ${hasta}` : ""}.`;

/**
 * Lo que cambia cuando ya no se puede conectar: quien conectó alguna antes la puede ver,
 * comprobar y soltar, pero no se le ofrece volver a conectarla.
 */
const SIN_PODER_CONECTAR: Partial<Record<EstadoDeConexion, (nombre: string, siguenHasta?: string | null) => string>> = {
  no_conectado: (nombre) => `Por ahora no se puede conectar. Contesta a tus clientes en la app de ${nombre}.`,
  falta_permiso: () => "Falta el permiso para leer y contestar mensajes, y por ahora no se puede volver a conectar.",
  reconectar: () => "No puedes contestar desde VICINO, y por ahora no se puede volver a conectar. Tus conversaciones siguen en Mensajes.",
  sin_meta: () => "Meta dice que tu número ya no está conectado, y por ahora no se puede volver a conectar. Tus conversaciones siguen en Mensajes.",
  // Con el día en que se borran no cabe todo en una frase: que ya no llegan lo dice su etiqueta.
  desconectado: (nombre, siguenHasta) => siguenHasta
    ? `Por ahora no se puede volver a conectar. ${siguenEnMensajes(siguenHasta)}`
    : `VICINO ya no recibe tus mensajes de ${nombre}, y por ahora no se puede volver a conectar. ${siguenEnMensajes(siguenHasta)}`,
};

const escribirnos = (nombre: string): AccionPrincipal => ({ hace: "escribir", texto: "Escríbenos", complemento: `sobre ${nombre}` });

export function vistaDeConexion(red: RedConectable, estado: EstadoDeConexion, sePuedeConectar = true, siguenHasta?: string | null): VistaDeConexion {
  const vista = vistaPudiendoConectar(red, estado, siguenHasta);
  const explicar = SIN_PODER_CONECTAR[estado];
  if (sePuedeConectar || !explicar) return vista;
  return { ...vista, explicacion: explicar(NOMBRE_DE_RED[red], siguenHasta), principal: escribirnos(NOMBRE_DE_RED[red]) };
}

function vistaPudiendoConectar(red: RedConectable, estado: EstadoDeConexion, siguenHasta?: string | null): VistaDeConexion {
  const nombre = NOMBRE_DE_RED[red];
  const volverAConectar: AccionPrincipal = { hace: "conectar", texto: "Volver a conectar", complemento: nombre };
  switch (estado) {
    case "no_conectado":
      return {
        etiqueta: "No conectado",
        tono: "neutro",
        explicacion: QUE_CONECTAR[red],
        pasos: [],
        principal: { hace: "conectar", texto: "Conectar", complemento: nombre },
        conOpciones: false,
      };
    case "conectando":
      return {
        etiqueta: "Conectando…",
        tono: "en_curso",
        explicacion: `Falta la confirmación de ${nombre}. Toca Reintentar para volver a preguntar.`,
        pasos: [],
        principal: { hace: "comprobar", texto: "Reintentar", complemento: `con ${nombre}` },
        conOpciones: true,
      };
    case "conectado":
      return {
        etiqueta: "Conectado",
        tono: "bien",
        explicacion: `Lo que te escriban por ${nombre} llega a Mensajes, y ahí lo contestas.`,
        pasos: [],
        principal: { hace: "abrir_opciones", texto: "Opciones", complemento: `de ${nombre}` },
        conOpciones: true,
      };
    case "falta_permiso":
      return {
        etiqueta: "Falta un permiso",
        tono: "atencion",
        explicacion: "Falta el permiso para leer y contestar mensajes. Vuelve a conectar y déjalo prendido.",
        pasos: [],
        principal: volverAConectar,
        conOpciones: true,
      };
    case "mensajes_apagados":
      return {
        etiqueta: `Mensajes apagados en ${nombre}`,
        tono: "atencion",
        explicacion: `Tu cuenta está conectada, pero ${nombre} tiene apagado el acceso a mensajes. Préndelo en su app.`,
        pasos: PASOS_PARA_PRENDER_MENSAJES[red],
        principal: { hace: "comprobar", texto: "Comprobar de nuevo", complemento: nombre },
        conOpciones: true,
      };
    case "reconectar":
      return {
        etiqueta: "Hay que volver a conectarlo",
        tono: "atencion",
        explicacion: "Mientras tanto no puedes contestar desde VICINO. Tus conversaciones siguen en Mensajes.",
        pasos: [],
        principal: volverAConectar,
        conOpciones: true,
      };
    // Solo de un WhatsApp, cuando Meta lo dice por segundo día. Su llave sirve: si vuelve solo, basta con comprobarlo.
    case "sin_meta":
      return {
        etiqueta: "Ya no está conectado con Meta",
        tono: "atencion",
        explicacion: `Meta dice que tu número ya no está conectado: no recibes ni contestas ${nombre} en VICINO. Tus conversaciones siguen en Mensajes.`,
        pasos: [],
        principal: volverAConectar,
        conOpciones: true,
      };
    case "desconectado":
      return {
        etiqueta: "Desconectado",
        tono: "neutro",
        explicacion: `VICINO ya no recibe tus mensajes de ${nombre}. ${siguenEnMensajes(siguenHasta)}`,
        pasos: [],
        principal: volverAConectar,
        conOpciones: false,
      };
    case "en_pausa":
      return {
        etiqueta: "En pausa por el equipo de VICINO",
        tono: "pausa",
        explicacion: "Sigues recibiendo mensajes, pero por ahora no puedes contestarlos. Volver a conectar no quita la pausa.",
        pasos: [],
        principal: escribirnos(nombre),
        conOpciones: true,
      };
  }
}

/**
 * Se comprobó un WhatsApp y ahora mismo no está conectado con Meta. Primero se espera, porque al
 * cambiar de teléfono puede volver solo. Nombra el botón que se ve en ese estado.
 */
export function whatsappSinMeta(estado: EstadoDeConexion, sePuedeConectar = true): string {
  const { principal } = vistaDeConexion("whatsapp", estado);
  const boton = principal.hace === "comprobar" ? principal.texto : "Comprobar de nuevo";
  const volver = principal.hace === "conectar" ? `toca «${principal.texto}»` : "desconéctalo y vuelve a conectarlo";
  return "Tu WhatsApp no está conectado con Meta en este momento. Si acabas de cambiar de teléfono, " +
    `espera unos minutos y toca «${boton}». Si sigue igual, ${sePuedeConectar ? volver : "escríbenos"}.`;
}

/** Todos los permisos que hacen falta, y cuáles dio. */
export function permisosDeRed(dados: readonly PermisoDeRed[]): ReadonlyArray<{ permiso: PermisoDeRed; texto: string; dado: boolean }> {
  return (["ver_cuenta", "mensajes"] as const).map((permiso) => ({
    permiso,
    texto: TEXTO_DE_PERMISO[permiso],
    dado: dados.includes(permiso),
  }));
}

export function confirmacionDeSoltar(
  como: FormaDeSoltar, red: RedConectable, sePuedeConectar = true, seBorra = false, cuenta: string | null = null,
): { titulo: string; descripcion: string } {
  const nombre = NOMBRE_DE_RED[red];
  const { titulo, loQuePasa } = como === "quitar"
    ? {
        titulo: `¿Quitar ${nombre}${cuenta ? ` (${cuenta})` : ""} y borrar sus conversaciones?`,
        // No se dice que ahí siguen: un número puede no estar en ningún teléfono.
        loQuePasa: `Se borran ahora mismo de VICINO y no se pueden recuperar. En la app de ${nombre} no borramos nada.`,
      }
    : {
        titulo: `¿Desconectar ${nombre}?`,
        loQuePasa: `Dejarás de recibir y contestar en VICINO los mensajes de ${nombre}. ` +
          `Tus conversaciones se quedan en Mensajes${seBorra ? " hasta 30 días; después se borran" : ""}.`,
      };
  const descripcion = [
    loQuePasa,
    ...(sePuedeConectar ? [] : ["Por ahora no podrás volver a conectarlo."]),
    ...(red === "whatsapp" ? [`Para desconectar el número también en la app WhatsApp Business, ve a ${DESCONECTAR_EN_WHATSAPP_BUSINESS}.`] : []),
  ].join(" ");
  return { titulo, descripcion };
}

/**
 * Cuando la petición se corta o no contesta. Dice «internet» y no «conexión», como
 * el resto de la app, porque aquí la conexión es la de la red.
 */
export function textoDeFallo(accion: AccionDeRed, red: RedConectable): string {
  const nombre = NOMBRE_DE_RED[red];
  const QUE_PASO: Record<AccionDeRed, string> = {
    conectar: `No pudimos conectar ${nombre}.`,
    comprobar: `No pudimos comprobar ${nombre}.`,
    // La baja pudo hacerse y perderse solo la respuesta. Repetirla no hace daño.
    desconectar: `No sabemos si ${nombre} se desconectó.`,
    quitar: `No sabemos si ${nombre} se quitó.`,
  };
  return `${QUE_PASO[accion]} Revisa tu internet e inténtalo de nuevo.`;
}

export function todaviaNoSePuede(red: RedConectable): string {
  const nombre = NOMBRE_DE_RED[red];
  return `Todavía no se puede conectar ${nombre}. Por ahora, contesta a tus clientes en la app de ${nombre}.`;
}
