# Delta - communities (change 2026-12-06-comunidades-organizadores)

> Todavia no existe `openspec/specs/communities/spec.md` (el change 2026-09-05-comunidades
> no dejo delta). Al archivar este change, este archivo lo crea. Solo ADDED.
>
> "Mando" = owner o moderator activo de esa comunidad. "Viva" = no oculta y no archivada.
> Todas las RPC son `SECURITY DEFINER` con `search_path` fijo; ninguna tabla nueva tiene
> grants de cliente.

## ADDED Requirement: Enlaces de invitacion

The system SHALL let the mando of a live community create, list and revoke invitation
links through RPCs. Each link SHALL carry a server-generated token of at least 240 random
bits, an expiry of 7, 30, 90 or 365 days (default 30), an optional use cap (1 to 5000)
and, for private communities, whether redeeming makes the person a member directly or
files a join request. A community SHALL have at most 10 unrevoked, unexpired links and
SHALL create at most 20 per 24 hours. Redeeming SHALL apply every rule that joining
applies today (session, account not hidden, no block with the owner, live community, 20
live memberships, 10 joins per 24 hours) plus the community ban, SHALL count one use per
person at most, and SHALL never be possible on an expired, revoked or exhausted link.

### Scenario: El mando crea un enlace y lo vuelve a ver despues

- GIVEN the owner of a live public community
- WHEN they call `crear_invitacion_comunidad` with 30 days and no cap
- THEN the RPC returns a token of 64 hex characters and its expiry
- AND `invitaciones_de_comunidad` returns that same token to the owner and to a moderator
- AND a plain member calling either RPC gets `42501`

### Scenario: Canjear un enlace de una comunidad publica

- GIVEN a signed-in person who is not a member, not hidden and not blocked by the owner
- WHEN they call `canjear_invitacion_comunidad` with a valid token
- THEN they are an active member, the link has one more use and a redemption row exists
- AND calling it again returns `ya_eras_miembro` without spending another use

### Scenario: Privada con entrada directa y privada con solicitud

- GIVEN a private community with one link that admits directly and one that does not
- WHEN a non-member redeems the first link
- THEN they become an active member without a pending join request
- AND after leaving, they can come back with `alternar_membresia_comunidad`, like a
  member whose request was accepted
- WHEN another non-member redeems the second link
- THEN a pending join request exists and they are not a member

### Scenario: Enlaces que ya no sirven

- GIVEN a link that expired, a link that was revoked and a link whose cap is used up
- WHEN a non-member redeems each one
- THEN each call fails with a message that says the link no longer works
- AND no membership, request or use is written

### Scenario: Dos personas canjean el ultimo uso a la vez

- GIVEN a link with a cap of 1 and two non-members
- WHEN both redeem it at the same time
- THEN exactly one becomes a member and the other is told the link is used up

### Scenario: La vista previa sin sesion sale del servidor

- GIVEN a valid token
- WHEN `vista_invitacion_comunidad` is called as `service_role`
- THEN it returns name, photo, category, member count and verified organizer, plus the
  next event only when the community is public
- AND calling it as `anon` or `authenticated` fails, and so does any read of
  `community_invites` or `community_invite_redemptions`

## ADDED Requirement: Eventos de comunidad

The system SHALL let the mando of a live community create, edit and cancel events with
title (3-120), description (0-2000), start, optional end (after start and at most 14 days
later), place name (3-120), optional address (0-200), optional coordinates (both or
neither, in range), optional photo under `<community_id>/<uploader_id>/` in
`community-media`, and optional capacity (1-100000). Creating an event SHALL insert one
top-level post whose text is the title, without images and without spending the post
quota, and SHALL link it in `post_id`. A community SHALL create at most 5 events per 24
hours and SHALL have at most 30 upcoming events. An event SHALL belong to the community,
not to whoever created it: it SHALL be visible to whoever can see the community (public:
any session; private: active members) while the community is live and its linked post,
if any, is not hidden by moderation. The suspension of the post's author or a block with
them SHALL NOT hide the event, deleting the post SHALL NOT cancel it, and only the mando
or a VICINO admin or moderator SHALL cancel it.

### Scenario: El mando crea un evento y los miembros se enteran

- GIVEN a public community with an owner, a moderator, two members, one hidden member and
  one member who blocked the moderator
- WHEN the moderator creates an event
- THEN `community_events` and a linked post exist, and `community_post_quota` is unchanged
- AND the owner and the two members get a `comunidad_evento` notification with
  `data.accion = 'nuevo'`, and neither the moderator, the hidden member nor the member
  who blocked the moderator get one

### Scenario: Solo el mando crea eventos

- GIVEN a plain member and a non-member
- WHEN either calls `crear_evento_comunidad`
- THEN the call fails with `42501` and nothing is written

### Scenario: Asistir respeta el cupo

- GIVEN an event with capacity 1 and two members
- WHEN both call `alternar_asistencia_evento` at the same time
- THEN exactly one is attending, `asistentes_count` is 1 and the other is told it is full
- AND a non-member is told to join first, and nobody can attend a cancelled or past event

### Scenario: La lista de asistentes no salta ni repite a nadie

- GIVEN an event with more attendees than one page, several of them with the same date
- WHEN the mando asks for every page with the date and the person of the last row
- THEN each attendee comes exactly once, by date and then by person

### Scenario: Cambiar la hora avisa a quien va, una vez por hora

- GIVEN an event with two attendees
- WHEN the mando changes its start time
- THEN both attendees get `comunidad_evento` with `data.accion = 'cambio'`
- WHEN the mando changes the start time again within the hour, or only edits the
  description
- THEN no new notification is written

### Scenario: Cancelar avisa a quien va

- GIVEN an event with attendees
- WHEN the mando cancels it
- THEN `cancelado_at` is set, attendees get `data.accion = 'cancelado'` and nobody can
  mark attendance anymore

### Scenario: Eliminar la comunidad cancela sus proximos eventos

- GIVEN a community with an event that has not ended, one that already ended and one that
  was already cancelled, all with attendees
- WHEN the owner or a VICINO admin deletes the community with `archivar_comunidad`
- THEN only the event that had not ended gets `cancelado_at`, and its attendees get
  `data.accion = 'cancelado'` without `community_id` or `event_id`, because those pages
  stop opening
- AND an event hidden by moderation, or any event of a hidden community, is cancelled
  without notices
- AND restoring the community by hand does not bring its events back

### Scenario: La moderacion de la publicacion manda sobre el evento

- GIVEN an event and its linked post
- WHEN the post is hidden by moderation
- THEN `eventos_de_comunidad`, `detalle_evento` and `eventos_de_publicaciones` stop
  returning the event

### Scenario: Un evento se reporta y se modera por su id

- GIVEN an event, with or without its linked post
- WHEN a signed-in person who can see the event reports it
- THEN the report is stored with `target_type = 'community_event'`, and a person who
  cannot see the event cannot report it
- WHEN moderation hides the event by its id
- THEN `eventos_de_comunidad`, `detalle_evento` and the public page stop returning it, and
  its linked post is hidden too if it still exists
- AND restoring the event by its id brings both back

### Scenario: El evento sobrevive a quien lo creo

- GIVEN an event created by a moderator, with attendees
- WHEN that moderator is suspended
- THEN the event is still returned to the members
- WHEN they stop being a moderator and delete their own post of the event
- THEN the event is not cancelled, `post_id` is null, nobody is notified and the
  attendance stays
- AND the next `editar_evento_comunidad` by the mando links a new post

### Scenario: Un evento de una comunidad privada no sale de ella

- GIVEN an event in a private community
- WHEN a signed-in non-member calls `detalle_evento`
- THEN nothing is returned

## ADDED Requirement: Publicaciones fijadas

The system SHALL let the mando pin up to 3 visible top-level posts per community and
unpin them, and SHALL return pinned posts with the same columns as the wall plus
`fijada_at`. A hidden or deleted post SHALL not count toward the limit. Pins SHALL be
stored outside `community_posts`, SHALL not be readable by any client role, and who
pinned a post SHALL never be returned.

### Scenario: Cuarta fijada

- GIVEN a community with 3 pinned posts
- WHEN the mando pins a fourth
- THEN the call fails with a message about the limit of 3
- AND pinning a comment fails, and a plain member cannot pin

## ADDED Requirement: Organizador verificado

The system SHALL let only a VICINO admin (`has_role(auth.uid(), 'admin')`) mark or unmark
a community as run by a verified organizer, storing the owner at that moment. The badge
and the organizer's public name SHALL be returned only while that stored organizer is
still the community owner and their profile is not hidden. Unverified communities SHALL
keep not showing who founded them.

### Scenario: El badge sigue al dueno, no a la comunidad

- GIVEN a community verified while A owned it
- WHEN ownership passes to B
- THEN `identidad_organizador` returns nothing until an admin verifies again
- AND a non-admin calling `verificar_comunidad_organizador` gets `42501`

## ADDED Requirement: Expulsar y vetar

The system SHALL let the owner remove any member except themselves and a moderator
remove plain members only. Removing SHALL end the membership, reset the role to member,
delete the person's attendance to future events of that community, cancel their
pending join requests and, in a private community, revoke their accepted request (the
pass), and by default SHALL ban them. A ban SHALL be enforced by the
database for every way of entering (direct join, join request, accepting a request,
invitation link) with the same message as a block, and only the mando SHALL see and lift
bans. The removed person SHALL not be notified.

### Scenario: Vetado no vuelve a entrar por ninguna puerta

- GIVEN a member who was removed with a ban from a public community
- WHEN they call `alternar_membresia_comunidad`, or redeem a valid invitation link
- THEN both fail with `No puedes unirte a esa comunidad.` and `42501`
- AND in a private community their `solicitar_union_comunidad` fails the same way, and so
  does a direct insert into `community_members` by any role that bypasses the RPCs

### Scenario: Un moderador no saca a otro moderador ni al dueno

- GIVEN two moderators and an owner
- WHEN a moderator tries to remove the other moderator or the owner
- THEN the call fails with `42501` and nothing changes

### Scenario: Sacar sin vetar en una privada quita el pase

- GIVEN a member of a private community who entered through an accepted request
- WHEN the mando removes them without a ban
- THEN their `alternar_membresia_comunidad` fails until a new request is accepted
- AND `solicitar_union_comunidad` still works for them
- AND the `rechazada` that stays is their last resolved request in that community,
  whatever the order in which the transactions began

### Scenario: La lista de vetados va por paginas

- GIVEN a community with more bans than one page, several of them with the same date
- WHEN the mando asks for every page with the date and the person of the last row
- THEN each banned person comes exactly once, newest ban first, at most 50 per page
- AND half a cursor (only the date, or only the person) fails with `22023`

### Scenario: Quitar el veto

- GIVEN a banned person
- WHEN the mando lifts the ban
- THEN the person can join again under the normal rules

## ADDED Requirement: Numeros para el mando

The system SHALL return to the mando, and only to the mando, aggregate counts: active
members, joins in the last 7 and 30 days, joins through invitation links, upcoming
events and attendees of the last 5 events. It SHALL NOT return anything per person.

### Scenario: Un miembro no ve los numeros

- GIVEN a plain member
- WHEN they call `numeros_de_mi_comunidad`
- THEN the call fails with `42501`

## ADDED Requirement: Borrado de cuenta

Deleting an account through `delete_user_data` SHALL succeed for a person who created
events and links, attended events, redeemed links, banned someone or was banned.

### Scenario: Borrar una cuenta con todo lo nuevo

- GIVEN a person with each of those rows
- WHEN their data is deleted
- THEN the call succeeds, their attendance, redemptions and bans against them are gone,
  and events, links and bans they authored stay with the author set to null
- AND the events they created are still visible to the members, without their post
