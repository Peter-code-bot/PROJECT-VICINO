// pagos-alta-vendedor: alta del vendedor en el proveedor (design sec. 3, paso 2).
// `{accion: 'iniciar'}` -> `{url}`; `{accion: 'estado'}` -> `{estado, puedeCobrar, habilitado}`, con
// `pausaGeneral: true` si la detuvo la pausa de todos.
// La cuenta la crea la plataforma y su id nunca sale del cuerpo ni de la URL
// (C4): siempre se lee de la base con pagos_datos_cuenta. Apagado -> 503.
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { leerCuerpo, respuestaOk } from "../_shared/pagos/http.ts";
import type { DepsBase, EstadoCuenta, IdProveedor } from "../_shared/pagos/tipos.ts";

interface DatosCuenta {
  id: string;
  habilitado_piloto: boolean;
  estado: EstadoCuenta;
  puede_cobrar: boolean;
  proveedor: IdProveedor;
  cuenta_externa_id: string | null;
  vinculaciones: number;
}

/** Si la detuvo la pausa de todos se le dice; por cualquier otra cosa, no se le dice por que. */
async function siEsLaDeTodos(deps: DepsBase, vendedorId: string, estado: EstadoCuenta): Promise<{ pausaGeneral?: true }> {
  const esLaDeTodos = estado === "suspendida" && (await deps.enPausaGeneral(vendedorId).catch(() => false));
  return esLaDeTodos ? { pausaGeneral: true } : {};
}

export function crearManejadorAlta(deps: DepsBase): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    if (!deps.config.habilitado) throw new ErrorPagos("pagos_apagados", 503);
    const usuario = await deps.usuario(req);
    if (!usuario) throw new ErrorPagos("sesion_invalida", 401);
    const cuerpo = await leerCuerpo(req);
    const accion = cuerpo.accion;
    if (accion !== "iniciar" && accion !== "estado") throw new ErrorPagos("solicitud_invalida", 400);

    const leerDatos = () => deps.servicio.llamar<DatosCuenta | null>("pagos_datos_cuenta", { p_user_id: usuario.id });
    const datos = await leerDatos();

    if (accion === "estado") {
      if (!datos) return respuestaOk({ estado: null, puedeCobrar: false, habilitado: false });
      if (datos.cuenta_externa_id && datos.habilitado_piloto) {
        if (datos.proveedor !== deps.proveedor.id) throw new ErrorPagos("error_interno", 500);
        const cuenta = await deps.proveedor.estadoCuenta(datos.cuenta_externa_id);
        // La base decide: una cuenta suspendida o desconectada no se levanta desde aqui.
        await deps.servicio.llamar<boolean>("pagos_actualizar_cuenta", {
          p_proveedor: datos.proveedor,
          p_cuenta_externa_id: datos.cuenta_externa_id,
          p_estado: cuenta.estado,
          p_puede_cobrar: cuenta.puedeCobrar,
        });
        const despues = (await leerDatos()) ?? datos;
        return respuestaOk({
          estado: despues.estado, puedeCobrar: despues.puede_cobrar, habilitado: despues.habilitado_piloto,
          ...(await siEsLaDeTodos(deps, usuario.id, despues.estado)),
        });
      }
      // La fila nace «pendiente» al entrar al piloto: sin cuenta del proveedor todavia no empieza,
      // y decirle que le falta terminar lo manda a buscar algo que nunca abrio.
      const sinEmpezar = !datos.cuenta_externa_id && datos.estado === "pendiente";
      return respuestaOk({
        estado: sinEmpezar ? null : datos.estado, puedeCobrar: datos.puede_cobrar, habilitado: datos.habilitado_piloto,
        ...(await siEsLaDeTodos(deps, usuario.id, datos.estado)),
      });
    }

    // iniciar
    if (!datos || !datos.habilitado_piloto) throw new ErrorPagos("vendedor_no_habilitado", 409);
    let cuentaId = datos.cuenta_externa_id;
    if (cuentaId && datos.proveedor !== deps.proveedor.id) throw new ErrorPagos("error_interno", 500);
    if (!cuentaId) {
      // La clave cambia solo si un admin desvincula (vinculaciones + 1): un doble
      // toque no crea dos cuentas.
      const creada = await deps.proveedor.crearCuentaVendedor({
        userId: usuario.id,
        clave: `cuenta-${datos.id}-${datos.vinculaciones}`,
      });
      cuentaId = creada.cuentaId;
      await deps.servicio.llamar<void>("pagos_registrar_cuenta", {
        p_user_id: usuario.id,
        p_proveedor: deps.proveedor.id,
        p_cuenta_externa_id: cuentaId,
      });
    }
    const sitio = deps.config.sitioUrl;
    const { url } = await deps.proveedor.enlaceAlta({
      cuentaId,
      volverA: `${sitio}/vender/pagos?volver=1`,
      reintentarEn: `${sitio}/vender/pagos?reintentar=1`,
    });
    return respuestaOk({ url });
  });
}
