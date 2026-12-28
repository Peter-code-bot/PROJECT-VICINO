# Bandeja de Instagram y Messenger — Spec (delta, capacidad nueva)

## Purpose

Un negocio recibe en su lista de chats de VICINO lo que le escriben en su Instagram profesional y en
su página de Facebook, y lo contesta desde ahí. La entrada es el webhook `/api/webhooks/meta`; la
salida, la Server Action `responderRedes`.

## Glossary

- **Red** — `instagram` o `messenger`.
- **Cuenta** — fila de `canales_meta`: una página de Facebook o un Instagram profesional conectado a
  un negocio. `activo` o `pausado`.
- **Eco** — el aviso de Meta de un mensaje que salió de la cuenta, desde VICINO o desde el teléfono.
- **Ventana** — las 24 horas siguientes al último mensaje de la persona.
- **Sin confirmar** — un envío del que no se sabe si salió: Meta no contestó.

## ADDED Requirements

### Requirement: Todo está apagado sin la bandera

WHILE `NEXT_PUBLIC_VICINO_BANDEJA_META` no es `"1"`, the system SHALL responder 404 en
`/api/webhooks/meta`, `/chat/redes/<id>` y `/admin/redes`, no mostrar su entrada en el menú, y no
consultar las tablas nuevas desde la lista ni desde el contador.

Con «Mis redes» y la bandeja de WhatsApp encendidas, `/admin/redes` y su entrada en el menú existen, y
enseñan solo la lista de las tiendas que pueden conectar sus redes.

#### Scenario: La migración todavía no está aplicada
- GIVEN la bandera apagada y una base sin las tablas nuevas
- WHEN alguien abre `/chat`
- THEN ve sus chats y los de WhatsApp como antes, sin errores

### Requirement: Solo entra lo que firma Meta

WHEN llega un POST a `/api/webhooks/meta`, the system SHALL comprobar `X-Hub-Signature-256` sobre el
cuerpo crudo en la ruta y otra vez en `ingerir_webhook_meta`, antes de escribir una fila.

#### Scenario: Firma ausente o que no coincide
- THEN la ruta responde 401 y no llama a la base

#### Scenario: Alguien llama al RPC sin pasar por la ruta
- GIVEN la llave anon, que es pública, y un cuerpo inventado
- THEN el RPC lanza `P0401` y no escribe nada

#### Scenario: El secreto de Vercel no es el del Vault
- THEN la ruta responde 401 y Sentry recibe un error

### Requirement: Un aviso repetido no se cuenta dos veces

The system SHALL reconocer el mismo cuerpo por su huella y el mismo mensaje por su `mid` dentro de la
conversación.

#### Scenario: Meta repite un aviso
- THEN se responde 200 con `duplicado: true` y los no leídos no suben

### Requirement: Un evento que no se puede guardar no detiene a los demás

IF un evento trae datos que la base no admite, THEN the system SHALL guardar los demás del mismo aviso,
responder 200 y reportarlo a Sentry. Solo una caída de la base responde 500.

#### Scenario: Un evento malo entre dos buenos
- THEN los dos buenos quedan guardados y el resumen trae `fallidos: 1`

### Requirement: Cada negocio ve solo lo suyo

The system SHALL dejar leer conversaciones y mensajes únicamente al negocio dueño de la cuenta. Un
administrador SHALL ver qué cuenta es de qué negocio y no los mensajes. Ningún rol de cliente SHALL
escribir en las tablas.

#### Scenario: Abrir la conversación de otro negocio
- WHEN alguien con sesión abre `/chat/redes/<id>` de otro
- THEN ve un 404

### Requirement: Las conversaciones salen en la lista de chats

The system SHALL mostrar en `/chat` hasta 100 conversaciones de Instagram y Messenger, ordenadas con las
demás por su último mensaje y con la etiqueta de su red, y sumar sus no leídos al contador.

#### Scenario: Hay más de 100
- THEN se ven primero las que tienen algo sin leer, aunque sean viejas, y se completa con las más
  recientes; el contador suma esas mismas

#### Scenario: No se pueden leer
- WHEN falla la consulta de Instagram y Messenger
- THEN se ven los demás chats y un aviso que dice cuáles faltan

#### Scenario: Meta todavía no dio el nombre
- THEN la fila dice «Cliente de Instagram» o «Cliente de Messenger», y cambia sola cuando llega

### Requirement: Contestar respeta las reglas de cada red

WHEN el negocio contesta, the system SHALL comprobar en la base que la conversación es suya, que la
cuenta está activa, que la ventana sigue abierta, que el texto cabe (1000 bytes en Instagram, 2000
caracteres en Messenger) y que no pasa de 30 mensajes por minuto.

#### Scenario: El texto no cabe
- THEN la pantalla lo dice, no lo recorta y no deja enviarlo

#### Scenario: La ventana cerró
- THEN la pantalla lo dice y no deja escribir; si se intenta de otra forma, la base lo rechaza

#### Scenario: Meta rechaza el mensaje
- THEN queda como fallido con el motivo en español, y el detalle técnico no llega al navegador

#### Scenario: Meta no contesta
- THEN queda «sin confirmar» y no se reintenta; si llega su eco, pasa a enviado

### Requirement: Lo contestado desde el teléfono también aparece

WHEN llega un eco, the system SHALL reconocer el de un envío de VICINO y guardar los demás como
mensajes del negocio, sin tocar la ventana.

#### Scenario: El negocio contesta desde su teléfono
- THEN la conversación queda leída, si fue después de lo último que le escribieron

#### Scenario: El eco llega antes de que termine el envío
- THEN queda un solo mensaje, marcado como enviado

### Requirement: Lo que la persona borra se borra

WHEN Meta avisa que se borró un mensaje, the system SHALL quitar su texto de la conversación y de la
lista.

#### Scenario: El borrado llega antes que el mensaje
- THEN el texto que llegue después no se guarda

### Requirement: Lo que la persona edita se corrige

WHEN Meta avisa que se editó un mensaje, the system SHALL dejar el texto de la última edición en la
conversación y en la lista, sin contar otro mensaje sin leer.

#### Scenario: La edición llega antes que el mensaje
- THEN entra ella como el mensaje, y el original que llegue después no la pisa

### Requirement: Una cuenta suspendida no contesta ni avisa que leyó

WHILE el negocio está suspendido en VICINO, the system SHALL rechazar lo que intente enviar y no mandar
el «visto» a la persona.

#### Scenario: Abre una conversación con mensajes sin leer
- THEN en VICINO queda leída y a Meta no se le avisa

### Requirement: Un administrador conecta, pausa y desconecta

The system SHALL permitir solo a un administrador conectar una página a un negocio con el modo vendedor
activo, junto con el Instagram que tenga vinculado, y pausarla o desconectarla.

#### Scenario: La página ya es de otro negocio
- THEN no se conecta y se explica; hay que desconectarla antes, y eso borra sus conversaciones

#### Scenario: Cuenta en pausa
- THEN el negocio no puede contestar y lo que le escriban se sigue guardando

#### Scenario: Desconectar la última cuenta de una página
- THEN se borran sus conversaciones y se le pide a Meta que deje de avisar de esa página

### Requirement: Los datos caducan

The system SHALL borrar la huella de los avisos a los 7 días, los mensajes a los 180, las conversaciones
a los 180 días sin actividad y todo lo de un negocio cuando se borra su cuenta.

#### Scenario: Un negocio se da de baja
- WHEN se borra su perfil
- THEN se borran sus cuentas conectadas, sus conversaciones y sus mensajes
- AND se le pide a Meta que deje de avisar de su página; si Meta no contesta, la baja se completa igual
