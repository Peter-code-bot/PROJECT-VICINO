/**
 * La pagina de un evento.
 *
 * Reportarlo se hace desde ahi mismo: el hilo de comentarios se puede borrar y
 * el evento sigue publicado.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./evento-detalle");
type Props = Parameters<Modulo["EventoDetalle"]>[0];

const EVENTO: Props["evento"] = {
  id: "11111111-2222-4333-8444-555555555555",
  community_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  community_nombre: "Comunidad de prueba",
  titulo: "Evento de prueba",
  descripcion: "",
  inicia_at: "2026-12-25T01:30:00+00:00",
  termina_at: null,
  lugar_nombre: "Parque de prueba",
  lugar_direccion: null,
  lugar_lat: null,
  lugar_lng: null,
  foto_path: null,
  foto_url: null,
  cupo: null,
  asistentes_count: 0,
  cancelado_at: null,
  post_id: null,
  es_privada: false,
  soy_miembro: false,
  soy_mando: false,
  yo_asisto: false,
};
const AHORA = new Date("2026-12-22T18:00:00Z");

async function pintarEvento(props: Partial<Props> = {}) {
  const ReportMenuButton = () => null;
  const { EventoDetalle } = await cargarReal<Modulo>("components/comunidades/eventos/evento-detalle.tsx", {
    aislarEntrada: {
      reales: [
        "@/lib/comunidades/errores",
        "@/lib/comunidades/eventos/como-llegar",
        "@/lib/comunidades/eventos/vista-evento",
      ],
    },
    stubs: { "@/components/moderation/report-menu-button": { ReportMenuButton } },
  });
  const arbol = EventoDetalle({ evento: EVENTO, ahora: AHORA, ...props });
  return {
    reportar: buscarElementos(arbol, ReportMenuButton).map((boton) => boton.props),
    comoLlegar: buscarPorProp(arbol, "data-interaccion-control", "como_llegar_evento").length,
    crearCuenta: buscarPorProp(arbol, "href", "/register").length,
    texto: textoDe(arbol),
  };
}

const CANCELADO: Props["evento"] = { ...EVENTO, cancelado_at: "2026-12-20T10:00:00Z" };
const SIN_SESION: Partial<Props> = { accesoInvitado: { registro: "/register", login: "/login" } };

test("con sesion, el evento se reporta por su id aunque ya no tenga hilo", async () => {
  const esperado = [
    {
      targetType: "community_event",
      targetId: EVENTO.id,
      targetLabel: EVENTO.titulo,
      ariaLabel: "Reportar evento",
    },
  ];
  assert.deepEqual((await pintarEvento()).reportar, esperado);
  assert.deepEqual(
    (await pintarEvento({ evento: CANCELADO })).reportar,
    esperado,
    "un evento cancelado se sigue viendo, asi que se sigue pudiendo reportar",
  );
});

test("sin sesion o en un evento propio no hay boton", async () => {
  assert.deepEqual((await pintarEvento(SIN_SESION)).reportar, []);
  assert.deepEqual((await pintarEvento({ evento: { ...EVENTO, soy_mando: true } })).reportar, []);
});

test("cancelado y sin punto en el mapa: ya no se ofrece «Cómo llegar»", async () => {
  assert.equal((await pintarEvento(SIN_SESION)).comoLlegar, 1);
  assert.equal((await pintarEvento({ ...SIN_SESION, evento: CANCELADO })).comoLlegar, 0);
});

test("sin sesion y con el cupo lleno, no ofrece un lugar: invita solo a unirse", async () => {
  const conLugar = await pintarEvento({ ...SIN_SESION, evento: { ...EVENTO, cupo: 20, asistentes_count: 19 } });
  assert.match(conLugar.texto, /Confirma tu asistencia en VICINO/);
  assert.match(conLugar.texto, /para apartar tu lugar/);

  const lleno = await pintarEvento({ ...SIN_SESION, evento: { ...EVENTO, cupo: 20, asistentes_count: 20 } });
  assert.doesNotMatch(lleno.texto, /Confirma tu asistencia|apartar tu lugar/);
  assert.match(lleno.texto, /El cupo de este evento está lleno/);
  assert.match(lleno.texto, /Únete gratis a Comunidad de prueba para .*avisos de sus próximos eventos/);
  assert.equal(lleno.crearCuenta, 1);
});
