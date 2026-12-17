# Proposal - Comunidades para organizadores de eventos y mercados (fase 1)

> Change: `2026-12-06-comunidades-organizadores`. Rama
> `claude/comunidades-organizadores-4ed4af` sobre `master` `df021126`. Pendiente 6 del
> plan del 5-dic-2026. Fase 1 aprobada por Pedro el 6-dic ("si, me parece bien hacer la
> fase uno"); diseno firmado el mismo dia ("Si, firmo"). El plan de implementacion esta
> en `plan.md`.

## Why

Tres organizadores de eventos y mercados (bazares, expos, mercados de emprendedores) van
a tener su comunidad en VICINO: meten ahi a sus locales y emprendedores, invitan a los
que ya estan en VICINO, anuncian cuando y donde es cada evento y les dan seguimiento.
Para los negocios es visibilidad extra; para VICINO es el primer uso real de las
comunidades (al 1-nov habia 1 miembro externo de 48).

Las comunidades ya existen y estan bien blindadas, pero no traen nada de lo que un
organizador necesita: no hay forma de meter gente en bloque, no hay eventos, no se puede
fijar un aviso y nadie sabe quien organiza.

## Lo que hay hoy (leido, no supuesto)

- Tablas `communities`, `community_members` (owner / moderator / member, salida suave con
  `left_at`), `community_posts` (publicaciones y comentarios, imagenes en el bucket
  `community-media`), likes, cuota en ledger, solicitudes de union y categorias (ya existe
  `eventos`). Todo se escribe por RPC `SECURITY DEFINER`; `anon` no tiene ningun grant.
- Entrar: `alternar_membresia_comunidad` (publica) o `solicitar_union_comunidad` +
  `resolver_solicitud_union` (privada). Exige sesion, cuenta no oculta, sin bloqueo con
  quien manda, tope de 20 comunidades vivas y 10 altas por 24 h.
- Descubrir solo muestra comunidades a 5 km. El padron solo lo lee quien modera. La
  comunidad no dice quien la fundo (decision 11 de `2026-09-05-comunidades`).
- No existe expulsion (v1). Los avisos son solo dentro de la app (`comunidad_notifica`) y
  respetan el grupo de preferencias `comunidades`. Las comunidades no mandan push.
- Las pruebas SQL de comunidades (`scripts/test-community-*.ts`) no corren en la CI.

## What changes (fase 1)

1. **Enlace de invitacion con QR.** Quien manda crea enlaces con caducidad, tope de usos
   opcional y revocables. Quien abre el enlace sin cuenta ve una vista previa, se
   registra o entra, y vuelve directo a unirse.
2. **Eventos.** Fecha y hora, lugar con mapa, descripcion, foto y cupo opcional.
   "Asistire" con conteo, "Agregar a mi calendario", aviso dentro de la app a los
   miembros, y cada evento abre su hilo en el muro para comentarios. El proximo evento se
   ve arriba del muro.
3. **Hasta 3 anuncios fijados** por comunidad.
4. **Organizador verificado.** Insignia y "Organiza: <negocio>" que solo pone un admin de
   VICINO.
5. **Expulsar y vetar** a un miembro.
6. **Numeros basicos para el organizador**: miembros, altas por enlace y asistencias.
7. **Arreglos**: el texto de "1 km" del cajon de fundar, el padron de mas de 200 y las
   pruebas de comunidades en la CI.

## Out of scope (fases 2 y 3)

- Recordatorios y push, directorio de expositores con su tienda, invitacion directa a
  una tienda desde la app, pagina publica del evento sin cuenta, seguimiento despues del
  evento.
- Solicitud de stand, cobro de stands o boletos (VICINO hoy no toca dinero), camaras
  empresariales, varios organizadores por comunidad.
- La simulacion con las cuentas sinteticas de Tabasco: va en un change aparte, despues de
  esta fase y de la decision de Pedro sobre donde correrla.

## Impact

- **DB**: una migracion nueva (tablas de invitaciones, canjes, eventos, asistencias,
  vetos y fijadas; columnas de organizador; RPC nuevas; dos triggers que hacen cumplir
  el veto en todas las puertas de entrada). No reescribe ninguna funcion de comunidades
  que ya exista, salvo la tabla de topes `comunidades_limite`.
- **Web**: pagina `/comunidades/unirse/[token]`, eventos dentro de la comunidad, secciones
  nuevas en administrar, insignia en la cabecera, pagina de admin para verificar.
- **Produccion**: nada cambia hasta que Pedro aplique la migracion con
  `scripts/apply-migration.mjs`. La app nativa carga la web: no hace falta build nueva.
