# Proposal — Pago al recibir (tarjeta apartada y cobrada al entregar)

> Change: `2026-12-06-pago-al-recibir`. Rama `claude/pagos-y-envios-7bdd9a` sobre `master`
> `df021126`. Tarea 5 del plan de pendientes del 5-dic-2026 ("Pagos con tarjeta protegidos
> y envios").
>
> **Estado de la firma:** decidido por recomendacion con la autorizacion que Pedro dio el
> 6-dic-2026 a las 03:10 para trabajar sin el esa noche. Lo revisan Pedro y Alejandro antes
> de fusionar. Nada aplicado en produccion, ningun cobro real, ninguna llave del proveedor.
> Todo nace apagado.

## Why

Pedro pidio que, cuando alguien pague con tarjeta, VICINO se encargue de que la venta sea
segura: el pago se retiene hasta que las dos partes cumplen y despues llega al vendedor; un
tercero pone la infraestructura y VICINO cobra una comision pequena.

Dos limites legales deciden la forma (investigacion del 5-dic, con fuentes, en la nota
privada "Pagos retenidos y envios VICINO"):

- VICINO no puede recibir ni guardar el dinero de los usuarios: seria captacion sin
  autorizacion (LIC art. 103). Lo tiene que tener un tercero regulado.
- Las Disposiciones CNBV-Banxico publicadas en el DOF el 2-dic-2026 obligan, desde el
  30-sep-2027, a que quien cobra con tarjeta por cuenta de comercios les abone el mismo dia,
  y solo le dejan retener por contracargos, devoluciones, fraude o controversias.

La forma que cumple las dos: **apartar** el monto en la tarjeta del comprador (autorizacion
sin captura) cuando el vendedor ya acepto, y **cobrarlo** solo cuando el comprador recibe y
da su codigo. Si no hay entrega, la autorizacion se anula y nadie paga nada. El dinero
nunca pasa por VICINO: el comercio ante la tarjeta es el vendedor.

## What changes

- Capacidad nueva `pagos`: orden de pago 1:1 con `sale_confirmations`, maquina de estados,
  codigo de entrega de un solo uso, operaciones idempotentes con el proveedor, buzon de
  webhooks y bitacora inmutable.
- `sale_confirmations.modo_cobro` (`directo` | `protegido`). Las ventas en efectivo no
  cambian; una venta pendiente se vuelve `protegido` solo si el comprador elige pagar con
  tarjeta.
- La parte de servidor vive en **Edge Functions de Supabase** (`pagos-*`), no en rutas de
  Next.js, por minimo privilegio: la llave de servicio y las de Stripe solo existen dentro de
  Supabase. No depende del change `2026-07-09-eradicate-vercel-service-role-key`, archivado sin
  completar en `openspec/changes/archive/`
  (decidido por recomendacion; ver B1 en `tasks.md`).
- Interfaz `ProveedorPagos` y primer adaptador: Stripe Connect con cargos directos y captura
  manual. Las pruebas usan un proveedor falso; no hacen falta llaves.
- Pantallas del piloto: alta del vendedor, "Pagar al recibir", "Ya estoy con el vendedor"
  (codigo), "Teclear codigo" y estado de la orden.
- Interruptores: `PAGOS_HABILITADO` (servidor), `NEXT_PUBLIC_PAGOS_HABILITADO` (pantallas) y
  la lista de vendedores del piloto en la base. Los tres nacen apagados o vacios.

## Out of scope

- Comision de VICINO (propuesta 3 % + IVA al vendedor), CFDI e informes al SAT: Fase 2.
- Envios con Uber Direct: Fase 2. El piloto es solo entrega en persona.
- OXXO, SPEI, meses sin intereses, monedero, carrito con varios vendedores, servicios
  agendados, reembolsos con dinero de VICINO.
- Terminos y aviso de privacidad nuevos: se redactan con asesoria legal (falta Pedro).

## Decisions taken by recommendation

Las revisan Pedro y Alejandro; cada una se puede cambiar sin rehacer la arquitectura.

1. **Via A** ("apartar en la tarjeta y cobrar al entregar"). Nombre visible: **"Pago al
   recibir"**, no "pago protegido" (no prometer mas de lo que da).
2. **Paga el vendedor** la tarifa del procesador. El comprador no paga nada extra (PROFECO
   persigue los cargos por pagar con tarjeta). Sin comision de VICINO en el piloto.
3. **Stripe Connect, cargos directos, captura manual** como primer adaptador. El proveedor
   del contacto de la inversionista entra si cumple las capacidades minimas del design.
4. **Piloto:** 3 a 5 vendedores con RFC habilitados a mano, solo entrega en persona, topes
   de $1,500 por venta, $500 en las primeras 5 ventas de cada vendedor, $5,000 semanales por
   vendedor; por comprador, 2 ordenes abiertas y $3,000 semanales.

## Falta Pedro

Nada de esto lo puede hacer una sesion:

- Cuenta de Stripe (primero en modo prueba), llave restringida y secreto del webhook como
  secretos de las Edge Functions. Confirmar por escrito con Stripe la configuracion de la
  cuenta del vendedor y correr la prueba de sandbox del design (seccion "Puerta de sandbox").
- Constituir la sociedad; Terminos y aviso nuevos; asesoria legal y fiscal; visto bueno de
  Alejandro al cambio de modelo.
- Aplicar las migraciones (staging y despues produccion), desplegar las Edge Functions y
  encender los interruptores.
