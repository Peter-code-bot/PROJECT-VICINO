import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { COLUMNAS_REDACTADAS } from "./saneo-supabase";

/*
 * Vigila que ninguna RPC ni tabla nueva llegue a Sentry sin que alguien decida
 * que se tacha. sanitizeBodySupabase solo tacha lo que COLUMNAS_REDACTADAS
 * nombra: una RPC nueva, su version _vN o una tabla que se empieza a escribir
 * mandarian su cuerpo tal cual (db.body y contexts.supabase.body).
 *
 * Recorre el codigo de apps/web (app/, lib/, components/ y hooks/, sin pruebas)
 * con el parser de TypeScript y exige, para cada RPC que se llama y cada tabla
 * que se escribe con .from().insert/update/upsert, una de dos:
 *   - su linea en COLUMNAS_REDACTADAS (saneo-supabase.ts), o
 *   - estar abajo, en la lista de las que no llevan datos de persona.
 *
 * Lo que esto no ve, y se revisa en el PR que lo agrega:
 *   - un argumento o una columna nuevos dentro de una RPC o una tabla que ya
 *     tienen su linea;
 *   - una escritura cuyo .from() no va encadenado a ella
 *     (const q = supabase.from("x"); q.insert(...)) y el codigo fuera de esas
 *     carpetas;
 *   - en una llamada con nombre variable, un nombre que no este en
 *     types/database.types.ts: con el cliente tipado no compila sin un cast.
 */

/** apps/web */
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const CARPETAS = ["app", "lib", "components", "hooks"] as const;

/**
 * RPC revisadas el 6-dic-2026 cuyos argumentos no llevan datos de persona:
 * ids, banderas, pasos, montos, cursores y listas cerradas. Las coordenadas y
 * los radios los tacha la regla global de ubicacion en cualquier RPC.
 */
const RPC_SIN_DATOS_DE_PERSONA: ReadonlySet<string> = new Set([
  // Consulta el consentimiento del titular, sin argumentos.
  "tiene_confirmacion_visibilidad_vendedor",
  // Comunidades: ids, banderas y cursores. La foto de la comunidad es la de un grupo.
  "aparecer_en_directorio_comunidad",
  "alternar_asistencia_evento",
  "alternar_like_publicacion",
  "alternar_membresia_comunidad",
  "establecer_like_publicacion",
  "establecer_membresia_comunidad",
  "archivar_comunidad",
  "asistentes_de_evento",
  "cancelar_evento_comunidad",
  "cancelar_solicitud_union",
  "centro_de_mi_comunidad",
  "comentarios_de_publicacion",
  "comunidades_limite",
  "crear_invitacion_comunidad",
  "descubrir_comunidades",
  "descubrir_mas_comunidades",
  "detalle_comunidad",
  "detalle_evento",
  "editar_centro_comunidad",
  "editar_identidad_comunidad",
  "editar_visibilidad_comunidad",
  "eliminar_publicacion_comunidad",
  "es_miembro_de_comunidad",
  "establecer_publicacion_guardada",
  "estado_cuota_fundacion",
  "estado_directorio_comunidad",
  "eventos_de_comunidad",
  "eventos_de_publicaciones",
  "expulsar_miembro_comunidad",
  "feed_comunidades_explorar",
  "feed_muro_comunidad",
  "fijar_publicacion_comunidad",
  "home_guest_communities_preview",
  "home_guest_posts_preview",
  "identidad_organizador",
  "invitaciones_de_comunidad",
  "mis_comunidades",
  "mis_solicitudes_union",
  "nombrar_moderador_comunidad",
  "numeros_de_mi_comunidad",
  "pasar_mando_comunidad",
  "publicaciones_fijadas_de_comunidad",
  "publicaciones_guardadas",
  "quitar_moderador_comunidad",
  "quitar_veto_comunidad",
  "resolver_solicitud_union",
  "revocar_invitacion_comunidad",
  "solicitudes_de_comunidad",
  "total_publicaciones_guardadas",
  "verificar_comunidad_organizador",
  "vetados_de_comunidad",
  // Busqueda, mapa y rankings. El texto que se busca se deja, como el q del mapa.
  "buscar_publicaciones",
  "count_nearby_vendors",
  "feed_nearby_requests_v2",
  "get_available_ranking_periods",
  "get_booked_ranges",
  "get_product_location",
  "get_ranking_hiperlocal",
  "home_guest_requests_preview",
  // Dos ids y un canal de una lista cerrada; y un dia.
  "contar_visita",
  "mis_visitas_por_canal",
  "nearby_request_categories",
  "autor_vetado_para_mi",
  "cambiar_categorias_de_publicacion",
  "copiar_galeria_de_publicacion",
  "publicaciones_de_mis_citas",
  // Sin argumentos: devuelve a cada quien lo que guardo.
  "titulos_de_mis_guardados",
  "recompute_seller_rankings",
  "search_map_publications_v1",
  "search_map_publications_v2",
  "search_map_publications_v5",
  "search_nearby_products_v4",
  "ubicacion_de_mi_publicacion",
  "ubicacion_publica_de_publicacion",
  "unidades_de_precio",
  // Chat y ventas: ids, cursores, revisiones, claves de idempotencia y una intencion de una lista cerrada.
  "confirmar_venta",
  "crear_contexto_consulta_metricas",
  "get_chat_operations",
  "get_or_create_chat",
  "iniciar_conversacion",
  "mark_messages_as_read",
  "mis_chats",
  "mis_chats_sin_leer",
  "seleccionar_producto_chat",
  // Lealtad y Wallet. El codigo de canje es de 6 digitos y de un solo uso. El
  // error de wallet_job_terminar lo arma lib/wallet: estado HTTP y motivo, hasta
  // 200 caracteres de la respuesta de Google y los 8 primeros del token de APNs.
  "loyalty_canje_cancelar",
  "loyalty_canje_confirmar",
  "loyalty_canje_iniciar",
  "loyalty_inscribirse",
  "loyalty_mi_tarjeta",
  "loyalty_mis_tarjetas",
  "loyalty_programa_estado",
  "loyalty_resumen_negocio",
  "loyalty_sello_desde_venta",
  "wallet_job_terminar",
  "wallet_jobs_tomar",
  "wallet_pase_preparar",
  "wallet_snapshot_membresia",
  // Cuenta, alta y onboarding: pasos, versiones de documentos y banderas.
  "avanzar_alta_vendedor",
  "avisos_legales_pendientes",
  "complete_user_onboarding",
  "confirmar_documentos_cuenta",
  "estado_confirmacion_legal",
  "finalizar_onboarding_v3",
  "guardar_preferencias_notificaciones",
  "marcar_visto",
  // Sin argumentos: devuelve a cada quien su propio perfil.
  "mi_perfil",
  // Verificacion, roles y moderacion: ids, roles y banderas.
  "admin_set_user_role_secure",
  "consumir_cuota_verificacion_ia",
  "moderate_dismiss_reports_for_target_atomic",
  "moderate_restore_report_atomic",
  "moderate_review",
  "moderate_set_content_hidden",
  // El interruptor del segundo factor del panel: no recibe argumentos.
  "segundo_factor_exigido",
  "tiene_consentimiento_biometrico",
  // Metricas y atribucion: ids opacos, codigos de campana con formato fijo, dias y presencia.
  "iniciar_sesion_metricas",
  "metricas_resumen_externas",
  "obtener_actividad_panel",
  "obtener_activacion_panel",
  "obtener_interacciones_panel",
  "obtener_interacciones_secciones_panel",
  "obtener_estadisticas_categorias",
  "obtener_estadisticas_dominio_panel",
  "obtener_estadisticas_ventas_chat",
  "obtener_respuesta_consultas_panel",
  "puede_capturar_interacciones_panel",
  "obtener_metricas_admin",
  "obtener_metricas_vendedor",
  "obtener_presencia_panel",
  "obtener_recorrido_compra_panel",
  "preparar_origen_alta",
  // Ids de comercios ya visibles en el directorio y un tope.
  "productos_de_comercios",
  // El id de una solicitud. Contesta un numero.
  "contar_ofertas",
  // El de una propia. Contesta su punto, y la integracion no adjunta la respuesta.
  "zona_de_mi_solicitud",
  // El id de una tienda. Contesta dos numeros.
  "contar_seguidores",
  "registrar_clic_enlace_negocio",
  "registrar_evento_comportamiento",
  "registrar_origen_alta",
  "registrar_presencia_panel",
  // Video de las publicaciones: ids, tipo y tamano del archivo.
  "cancel_product_video_job",
  "mark_product_video_uploaded",
  "reserve_product_video_job",
  // Resenas: solo se leen (las que se escriben tienen su linea).
  "leer_resenas_local",
  // Pago al recibir: solo ids. El codigo de entrega viaja en la RESPUESTA de
  // revelar_codigo_entrega, que la integracion no adjunta (solo el cuerpo de la
  // peticion); validarlo va por la Edge Function pagos-entrega, no por .rpc().
  "pagos_puede_ofrecer",
  "revelar_codigo_entrega",
  // Bandeja de WhatsApp (PR #98): ids y una bandera. Las que llevan texto o
  // numeros tienen su linea en COLUMNAS_REDACTADAS.
  "cambiar_estado_canal_whatsapp",
  "eliminar_canal_whatsapp",
  "marcar_leida_conversacion_whatsapp",
  // Bandeja de Instagram y Messenger: lo mismo.
  "cambiar_estado_canal_meta",
  "eliminar_canal_meta",
  "marcar_leida_conversacion_meta",
  // Conectar una red: el id del intento y un motivo de una lista cerrada. Las
  // demas de «Mis redes» llevan huellas de pases y tienen su linea.
  "fallar_conexion_de_red",
  // Si puede conectar, si pueden todas y cuales estan en la lista: no se les manda nada.
  "puedo_conectar_redes",
  "redes_abiertas_a_todos",
  "tiendas_habilitadas_para_redes",
  // Soltarla: la red y el id de su fila. Y si otra tienda usa esa cuenta de WhatsApp: dos ids.
  "desconectar_mi_red",
  "otra_tienda_usa_la_cuenta_de_whatsapp",
  // Borrar lo suyo: tambien, la red y el id de su fila.
  "quitar_mi_red",
  "borrar_conversacion_de_red",
  "borrar_mensaje_de_red",
  // Atender a quien pide que se borre lo suyo: nada, y quien administra, la red y el id de la conversacion.
  "solicitudes_de_borrado_abiertas",
  "vaciar_conversacion_de_red",
  // Agregar o quitar una tienda, o abrirlas a todas: el id de quien administra, que se deja como en pagos, el de la tienda y una bandera.
  "habilitar_redes_de_vendedor",
  "abrir_redes_a_todos",
  // La revision de cada dia: un limite, y nada.
  "llaves_de_red_por_revisar",
  "vencer_conexiones_de_red",
]);

/**
 * Llamadas a .rpc() cuyo nombre es una variable: el recorrido no lo lee en la
 * llamada. Cada archivo dice cuantas hace, que nombres pueden tomar y en que
 * archivos estan escritos esos nombres (una constante, un tipo). La prueba los
 * compara con las cadenas de esos archivos que son funciones de la base: pasar
 * a otra version (_vN) o sumar un nombre falla hasta declararlo aqui y
 * decidirlo. Una llamada nueva con nombre variable tambien falla.
 */
type LlamadaConNombreVariable = { llamadas: number; nombres: readonly string[]; escritosEn: readonly string[] };

const RPC_CON_NOMBRE_VARIABLE: Readonly<Record<string, LlamadaConNombreVariable>> = {
  "app/api/publications/map/coverage/route.ts": {
    llamadas: 2,
    nombres: ["search_map_publications_v2", "search_map_publications_v5"],
    escritosEn: ["app/api/publications/map/coverage/route.ts"],
  },
  // El nombre llega por el puerto: lo fija su tipo en read-report.ts.
  "lib/metricas/read-report.server.ts": {
    llamadas: 1,
    nombres: ["obtener_metricas_admin", "obtener_metricas_vendedor"],
    escritosEn: ["lib/metricas/read-report.ts", "lib/metricas/read-report.server.ts"],
  },
};

/** Tablas que apps/web escribe con .from() sin datos de persona en el cuerpo. */
const TABLAS_SIN_DATOS_DE_PERSONA: ReadonlySet<string> = new Set([
  // Ids, contadores, banderas y fechas.
  "chats",
  "favorites",
  "store_follows",
  // Quien bloquea y a quien: solo ids.
  "user_blocks",
  // El codigo del cupon es una promocion publica del vendedor.
  "coupons",
  // Inserts de varias filas: la integracion no adjunta un cuerpo que es un array.
  // Ademas son fotos y videos de las publicaciones, no de las personas.
  "media_assets",
  "product_categories",
]);

const METODOS_DE_ESCRITURA = new Set(["insert", "update", "upsert"]);

type Hallazgos = {
  /** Nombre de la RPC -> donde se llama. */
  rpc: Map<string, string[]>;
  /** Archivo -> llamadas a .rpc() con nombre variable. */
  rpcConNombreVariable: Map<string, number>;
  /** Tabla escrita -> donde se escribe. */
  tablas: Map<string, string[]>;
  /** Escrituras con .from(variable): la tabla no se puede leer. */
  escriturasConTablaVariable: string[];
};

/** El codigo de la app: sin pruebas, sin declaraciones y sin las carpetas de utilidades de prueba. */
function fuentes(carpeta: string): string[] {
  return readdirSync(carpeta, { withFileTypes: true }).flatMap((entrada) => {
    const ruta = join(carpeta, entrada.name);
    if (entrada.isDirectory()) return entrada.name === "pruebas" || entrada.name === "node_modules" ? [] : fuentes(ruta);
    const esCodigo = /\.tsx?$/.test(entrada.name) && !/\.(test|spec)\.tsx?$/.test(entrada.name) && !entrada.name.endsWith(".d.ts");
    return esCodigo ? [ruta] : [];
  });
}

function textoLiteral(nodo: ts.Expression | undefined): string | null {
  return nodo && (ts.isStringLiteral(nodo) || ts.isNoSubstitutionTemplateLiteral(nodo)) ? nodo.text : null;
}

/** supabase.storage.from("bucket") tambien tiene .update(): no es PostgREST. */
function esDeStorage(receptor: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(receptor)) return receptor.name.text === "storage";
  return ts.isIdentifier(receptor) && receptor.text === "storage";
}

/** Los metodos que siguen a una llamada en la misma cadena: .from("x").update(...).eq(...) -> update, eq. */
function metodosEncadenados(llamada: ts.CallExpression): string[] {
  const metodos: string[] = [];
  let nodo: ts.Expression = llamada;
  while (
    ts.isPropertyAccessExpression(nodo.parent) &&
    nodo.parent.expression === nodo &&
    ts.isCallExpression(nodo.parent.parent) &&
    nodo.parent.parent.expression === nodo.parent
  ) {
    metodos.push(nodo.parent.name.text);
    nodo = nodo.parent.parent;
  }
  return metodos;
}

function fuenteDe(archivo: string): ts.SourceFile {
  const ruta = join(RAIZ, archivo);
  const tipo = ruta.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(ruta, readFileSync(ruta, "utf8"), ts.ScriptTarget.Latest, true, tipo);
}

/** Las funciones del esquema public segun types/database.types.ts. */
function funcionesDePublic(): ReadonlySet<string> {
  const fuente = fuenteDe("types/database.types.ts");
  const nombres = new Set<string>();
  const visitar = (nodo: ts.Node): void => {
    if (
      ts.isPropertySignature(nodo) &&
      nodo.name.getText(fuente) === "Functions" &&
      nodo.type !== undefined &&
      ts.isTypeLiteralNode(nodo.type) &&
      ts.isPropertySignature(nodo.parent.parent) &&
      nodo.parent.parent.name.getText(fuente) === "public"
    ) {
      for (const miembro of nodo.type.members) {
        if (miembro.name !== undefined) nombres.add(miembro.name.getText(fuente).replace(/^["']|["']$/g, ""));
      }
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(fuente);
  return nombres;
}

/** Las cadenas de un archivo que son el nombre de una funcion de la base. */
function nombresDeFuncionEn(archivo: string, funciones: ReadonlySet<string>): string[] {
  const nombres = new Set<string>();
  const visitar = (nodo: ts.Node): void => {
    if ((ts.isStringLiteral(nodo) || ts.isNoSubstitutionTemplateLiteral(nodo)) && funciones.has(nodo.text)) {
      nombres.add(nodo.text);
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(fuenteDe(archivo));
  return [...nombres];
}

function agregar(mapa: Map<string, string[]>, clave: string, sitio: string): void {
  mapa.set(clave, [...(mapa.get(clave) ?? []), sitio]);
}

function recorrer(): Hallazgos {
  const hallazgos: Hallazgos = { rpc: new Map(), rpcConNombreVariable: new Map(), tablas: new Map(), escriturasConTablaVariable: [] };
  for (const ruta of CARPETAS.flatMap((carpeta) => fuentes(join(RAIZ, carpeta)))) {
    const texto = readFileSync(ruta, "utf8");
    if (!texto.includes(".rpc") && !texto.includes(".from")) continue;
    const archivo = relative(RAIZ, ruta).split(sep).join("/");
    const tipo = ruta.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const fuente = ts.createSourceFile(ruta, texto, ts.ScriptTarget.Latest, true, tipo);
    const visitar = (nodo: ts.Node): void => {
      if (ts.isCallExpression(nodo) && ts.isPropertyAccessExpression(nodo.expression)) {
        const metodo = nodo.expression.name.text;
        const sitio = `${archivo}:${fuente.getLineAndCharacterOfPosition(nodo.getStart(fuente)).line + 1}`;
        const nombre = textoLiteral(nodo.arguments[0]);
        if (metodo === "rpc") {
          if (nombre !== null) agregar(hallazgos.rpc, nombre, sitio);
          else hallazgos.rpcConNombreVariable.set(archivo, (hallazgos.rpcConNombreVariable.get(archivo) ?? 0) + 1);
        } else if (
          metodo === "from" &&
          !esDeStorage(nodo.expression.expression) &&
          metodosEncadenados(nodo).some((siguiente) => METODOS_DE_ESCRITURA.has(siguiente))
        ) {
          if (nombre !== null) agregar(hallazgos.tablas, nombre, sitio);
          else hallazgos.escriturasConTablaVariable.push(sitio);
        }
      }
      ts.forEachChild(nodo, visitar);
    };
    visitar(fuente);
  }
  return hallazgos;
}

const HALLAZGOS = recorrer();
const CON_REGLA: ReadonlySet<string> = new Set(Object.keys(COLUMNAS_REDACTADAS));

function sinDecidir(nombres: Iterable<string>, sinDatos: ReadonlySet<string>): string[] {
  return [...new Set(nombres)].filter((nombre) => !CON_REGLA.has(nombre) && !sinDatos.has(nombre)).sort();
}

test("el recorrido encuentra las llamadas que ya conocemos", () => {
  // Una llamada en varias lineas, una de una sola linea y una escritura en un .tsx.
  assert.ok(HALLAZGOS.rpc.has("publicar_en_comunidad"), "publicar_en_comunidad (llamada en varias lineas)");
  assert.ok(HALLAZGOS.rpc.has("registration_email_exists"), "registration_email_exists");
  assert.ok(HALLAZGOS.tablas.has("messages"), "messages (sendMessage)");
  assert.ok(HALLAZGOS.tablas.has("reviews"), "reviews (review-form.tsx)");
  // storage.from(...).upload/remove no es una tabla, aunque storage tambien tenga update().
  for (const bucket of ["avatars", "chat-media", "verification-documents"]) {
    assert.ok(!HALLAZGOS.tablas.has(bucket), `${bucket} es un bucket de Storage`);
  }
  // Un .select() no manda cuerpo: categorias solo se lee.
  assert.ok(!HALLAZGOS.tablas.has("categories"), "categories solo se lee");
});

test("cada RPC que llama apps/web tiene su linea en COLUMNAS_REDACTADAS o esta en la lista sin datos de persona", () => {
  const nombres = [...HALLAZGOS.rpc.keys(), ...Object.values(RPC_CON_NOMBRE_VARIABLE).flatMap(({ nombres }) => nombres)];
  assert.deepEqual(
    sinDecidir(nombres, RPC_SIN_DATOS_DE_PERSONA),
    [],
    "RPC sin decidir. Si alguno de sus argumentos lleva datos de persona, agrega su linea en " +
      "COLUMNAS_REDACTADAS (saneo-supabase.ts) y su caso en saneo-supabase.test.ts; si no, agregala a " +
      "RPC_SIN_DATOS_DE_PERSONA en este archivo.",
  );
});

test("cada llamada a .rpc() con nombre variable esta declarada con los nombres que puede tomar", () => {
  const declaradas = Object.fromEntries(Object.entries(RPC_CON_NOMBRE_VARIABLE).map(([archivo, { llamadas }]) => [archivo, llamadas]));
  assert.deepEqual(
    Object.fromEntries([...HALLAZGOS.rpcConNombreVariable].sort()),
    Object.fromEntries(Object.entries(declaradas).sort()),
    "Una llamada a .rpc() con nombre variable: declarala en RPC_CON_NOMBRE_VARIABLE con los nombres que puede tomar.",
  );
});

test("los nombres de cada llamada con nombre variable son las funciones escritas en su codigo", () => {
  const funciones = funcionesDePublic();
  assert.ok(funciones.has("search_map_publications_v3"), "no se leyeron las funciones de types/database.types.ts");
  for (const [archivo, { nombres, escritosEn }] of Object.entries(RPC_CON_NOMBRE_VARIABLE)) {
    const escritos = [...new Set(escritosEn.flatMap((fuente) => nombresDeFuncionEn(fuente, funciones)))].sort();
    assert.deepEqual(
      escritos,
      [...nombres].sort(),
      `${archivo}: los nombres de funcion escritos en ${escritosEn.join(" y ")} no son los declarados. Si cambio la ` +
        "version (_vN) o hay un nombre nuevo, actualiza nombres en RPC_CON_NOMBRE_VARIABLE y decide cada nombre " +
        "nuevo (su linea en COLUMNAS_REDACTADAS o la lista RPC_SIN_DATOS_DE_PERSONA).",
    );
  }
});

test("cada tabla que apps/web escribe con .from() tiene su linea en COLUMNAS_REDACTADAS o esta en la lista sin datos de persona", () => {
  assert.deepEqual(
    sinDecidir(HALLAZGOS.tablas.keys(), TABLAS_SIN_DATOS_DE_PERSONA),
    [],
    "Tabla escrita sin decidir. Si el cuerpo lleva datos de persona, agrega su linea en COLUMNAS_REDACTADAS " +
      "(saneo-supabase.ts) y su caso en saneo-supabase-escrituras.test.ts; si no, agregala a " +
      "TABLAS_SIN_DATOS_DE_PERSONA en este archivo.",
  );
  assert.deepEqual(
    HALLAZGOS.escriturasConTablaVariable,
    [],
    "Escritura con .from(variable): usa el nombre de la tabla literal para que esta prueba pueda revisarla.",
  );
});

test("las listas sin datos de persona no guardan nombres que ya nadie usa ni nombres con regla", () => {
  // Un nombre que vuelve con otros argumentos tiene que decidirse otra vez.
  const rpcEnUso = new Set([...HALLAZGOS.rpc.keys(), ...Object.values(RPC_CON_NOMBRE_VARIABLE).flatMap(({ nombres }) => nombres)]);
  assert.deepEqual([...RPC_SIN_DATOS_DE_PERSONA].filter((nombre) => !rpcEnUso.has(nombre)), [], "RPC que ya nadie llama: quitala de la lista");
  assert.deepEqual(
    [...TABLAS_SIN_DATOS_DE_PERSONA].filter((tabla) => !HALLAZGOS.tablas.has(tabla)),
    [],
    "Tabla que ya nadie escribe: quitala de la lista",
  );
  const enLasDos = [...RPC_SIN_DATOS_DE_PERSONA, ...TABLAS_SIN_DATOS_DE_PERSONA].filter((nombre) => CON_REGLA.has(nombre));
  assert.deepEqual(enLasDos, [], "Con regla y en la lista sin datos de persona a la vez: decide una");
});
