# Design — Instagram y Messenger en la bandeja

Es la bandeja de WhatsApp (`openspec/changes/2026-11-08-bandeja-whatsapp/design.md`) con otra
puerta de entrada. Aquí va solo lo que cambia. Las decisiones están **tomadas por recomendación; las
revisan Pedro y Alejandro**.

## Recorrido

```
Meta → POST /api/webhooks/meta   object = "page" | "instagram"
  ruta: bandera → freno por IP → App Secret → tope 3 MB → firma → forma del JSON
  rpc ingerir_webhook_meta(firma, cuerpo CRUDO), con la llave anon
    firma otra vez, con el secreto del Vault → huella (duplicado) → candado
    entry[].messaging[]: canal por cuenta → conversación → mensaje | eco | entregado y leído
                         | edición | borrado; un evento que no se puede guardar no tira a los demás
  200 + resumen | 401 | 400 | 503 | 500 (solo si la base se cae: Meta reintenta)

Negocio → /chat                 conversaciones_meta (RLS), con las de WhatsApp y las de VICINO
             después de entregar la página: los nombres que falten, a Meta → guardar_perfil…
        → /chat/redes/<id>      la conversación: el hilo de WhatsApp con los textos de cada red
             contestar: preparar (dueño, activa, ventana, tope, ritmo) → token de la página
                        → POST /{página}/messages → cerrar (enviado | fallido | sin confirmar)

Admin   → /admin/redes          página → token, nombre e Instagram vinculado → guardar cuentas
                                → activar los avisos de la página
```

## Decisiones

**D1. Tablas nuevas, sin tocar las de WhatsApp.** El diseño anterior recomendaba generalizar las de
WhatsApp con una columna `plataforma`. Se descarta: obligaba a renombrar, con vistas de
compatibilidad, cinco tablas en uso y a reescribir sus RPC en la misma ventana, y lo que cambia no es
solo un nombre: aquí no hay teléfono, los estados llegan como «leído hasta aquí» y no por mensaje,
hay ecos, ediciones y borrados, y un negocio tiene una cuenta por red. Entre Instagram y Messenger sí
se comparte todo, con `plataforma`. Lo que se repite es poco porque las pantallas y el cliente de
Graph se comparten en el código.

**D2. Un webhook para las dos redes**, y no uno por red. El aviso dice de cuál es (`object`), la firma
y el secreto son los mismos y la forma también. Dos rutas serían dos sitios donde equivocarse al
configurar.

**D3. Instagram por la página de Facebook** (`graph.facebook.com`), no por «Instagram Login». Un solo
token de usuario del sistema sirve para WhatsApp, Messenger e Instagram; aun así va aparte, en
`META_ACCESS_TOKEN`, para encender estas redes sin tocar el de WhatsApp. Lo que cuesta: el negocio
necesita una página con su Instagram vinculado. «Instagram Login» queda para el día en que un
negocio sin página lo pida.

**D4. El token de cada página no se guarda.** Se le pide a Meta en cada envío con el del usuario del
sistema, que vive en Vercel. Es una llamada más por mensaje a cambio de no tener tokens en la base.

**D5. Los ecos se guardan.** Un negocio que contesta unas veces desde su teléfono y otras desde VICINO
necesita ver la plática entera. El eco de lo enviado desde VICINO se reconoce por su id y, si llega
antes de cerrar el envío, por su texto en los minutos de alrededor. Los demás dejan leída la
conversación, si son de después de lo último que escribió la persona: así el siguiente mensaje vuelve
a sonar en el teléfono (`20261231001100_borrar_en_las_redes.sql`; al principio no tocaban los no
leídos). Un eco no dice si contestó una persona o una respuesta automática: antes de abrirla a
negocios de verdad hay que ver qué pasa con esas.

**D6. Los nombres se piden aparte.** Los avisos no los traen. Se piden al abrir la lista, después de
entregarla, hasta diez a la vez; mientras tanto se lee «Cliente de Instagram». Si faltaba alguno, la
lista se vuelve a pedir en cuanto la pantalla empieza a escuchar los cambios: el nombre pudo guardarse
antes. Si Meta no lo da, se vuelve a pedir con el siguiente mensaje de esa persona, no en cada visita.

**D7. Un mensaje enviado desde VICINO no puede salir dos veces.** Depende de que el `message_id` que
devuelve el envío sea el `mid` de su eco. La documentación lo muestra así para Messenger; para
Instagram no lo dice expresamente. Se comprueba en la primera prueba con Meta (paso 15 de la guía).

**D8. Ante la duda no se repite.** Si Meta no contesta a un envío, el mensaje queda «sin confirmar»:
repetirlo podría mandarlo dos veces. A diferencia de WhatsApp, aquí el eco puede cerrarlo solo.

**D9. El aviso crudo no se guarda**, ni siquiera siete días como en WhatsApp: solo su huella y cuántas
cosas trajo. Con el resumen basta para saber qué pasó, y así un mensaje borrado por la persona no
sobrevive en otra tabla.

**D10. Conecta el equipo, no el negocio.** Igual que en WhatsApp. La página es de un solo negocio:
pasarla a otro exige desconectarla, que borra sus conversaciones.

**D11. En pausa se sigue recibiendo.** Una pausa no puede costar mensajes: Meta no los vuelve a
mandar.

## Lo que se comparte con WhatsApp

| Pieza | Cómo |
| --- | --- |
| Conversación | `hilo-whatsapp.tsx` recibe `canal`: rutas, tablas, tope, textos y color. Sin él, WhatsApp |
| Fila de la lista | `FilaExterna` y `CANALES_EXTERNOS` en `lib/chat/fila-externa.ts` |
| Graph | `pedirAGraph` y `leerError` en `lib/whatsapp/graph.ts` |
| Llaves | cada `META_*` es opcional y, si falta, vale su `WHATSAPP_*` (`lib/redes/config.ts`) |
| Admin | una entrada del menú para las dos páginas: en la barra del teléfono no caben más |

Por compartir pantallas, tres cosas de WhatsApp cambian también con la bandera apagada:

- La etiqueta de la red baja al renglón del mensaje y se oscurece en el tema claro. Junto al nombre, en
  un teléfono solo dejaba ver sus primeras letras.
- Un texto que no cabe ya no se recorta al pegarlo: se avisa, y «Enviar» se apaga.
- El contador suma las conversaciones que se ven, y no otras que no se pueden abrir desde la lista. Se
  ven 100 por red: con más, van primero las que tienen algo sin leer y se completa con las recientes.

## Datos

- `contacto_id` es el identificador que Meta da a la persona **para esa cuenta**. No es su usuario ni
  su teléfono, y no sirve para reconocerla en otra.
- De un adjunto queda el tipo. Nunca su dirección: caduca, y mientras vive es pública.
- `eventos_webhook_meta` no la lee ningún rol de cliente.
- El cliente tiene `SELECT` sobre lo suyo y nada más; de los mensajes, todo menos `error_detalle`. Un
  admin lee `canales_meta`, no los mensajes.
- Todo cuelga de `profiles` con borrado en cascada, así que la baja de una cuenta se lo lleva. Meta no se
  entera de esa cascada: la ruta de baja lee antes de qué páginas era y, ya contestada, le pide que deje
  de avisar de ellas. Si no se puede, la baja no se detiene.
