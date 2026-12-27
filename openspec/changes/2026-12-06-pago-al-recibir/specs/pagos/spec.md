# Delta — pagos (change 2026-12-06-pago-al-recibir)

> Capacidad nueva. Se mergea a `openspec/specs/pagos/spec.md` al archivar el change. Solo
> ADDED. Todo nace apagado (`PAGOS_HABILITADO`, lista del piloto).

## ADDED Requirement: El dinero nunca pasa por VICINO

The system SHALL charge cards only through a regulated provider, on the seller's own
provider account (direct charges), with manual capture. VICINO SHALL NOT receive, hold or
transfer buyer funds, and SHALL NOT refund from its own funds. Amounts SHALL be integer
cents (MXN) taken from the database, never from the client.

### Scenario: The amount comes from the agreed sale

- GIVEN a pending sale whose `precio_acordado` is 150.00
- WHEN the buyer starts "Pagar al recibir" and the client sends any other amount
- THEN the order is created with `monto_autorizado = 15000` and the provider is asked for 15000

## ADDED Requirement: Solo vendedores del piloto con cuenta activa

`crear_orden_protegida` SHALL succeed only when the caller is the sale's buyer, the sale is
`pending_confirmation`, the seller is enabled for the pilot with an `activa` provider account
that `puede_cobrar`, the delivery is in person, the category is allowed, and the caps hold:
$10 to $1,500 per order, $500 for the seller's first 5 protected sales, $5,000 per seller per
7 days, at most 2 open orders and $3,000 per 7 days per buyer, fewer than 5 failed
authorizations per buyer per day. Concurrent calls SHALL NOT exceed a cap. A second call for
the same sale SHALL return the existing order.

Decidido por recomendacion: the sale SHALL have `seller_confirmed` and not `buyer_confirmed`
(a sale the buyer started is already confirmed by the buyer and is not eligible); in person
means `tipo_entrega` NULL or `pickup`; the category SHALL be a product category marked
allowed in `pagos_categorias`; the 7-day caps are rolling and count orders that are not
`cancelada` or `expirada`; failed authorizations are counted per buyer over the last 24 hours.
`pagos_puede_ofrecer(p_sale_id)` SHALL return only a boolean telling the buyer whether to show
the option.

### Scenario: Two simultaneous orders cannot exceed the weekly cap

- GIVEN a seller with $4,000 in protected orders this week
- WHEN two buyers start $800 orders at the same time
- THEN exactly one order is created and the other call fails with hint `tope_semanal_vendedor`

### Scenario: A sale the buyer started is not eligible

- GIVEN a pending sale that the buyer initiated, so `buyer_confirmed` is already true
- WHEN the buyer calls `crear_orden_protegida` on it
- THEN the call fails with hint `venta_no_elegible` and `pagos_puede_ofrecer` returns false

### Scenario: The buyer gets the option once the seller accepts the purchase

- GIVEN a purchase requested from the product page that the seller accepted, which the chat lists as `accepted`
- WHEN the buyer opens the chat
- THEN the web asks `pagos_puede_ofrecer` for that sale and shows "Pagar al recibir"

## ADDED Requirement: Las dos partes ven su pago en el chat

The chat SHALL show both parties the payment orders of the conversation: inside the card of
their sale or, when the chat cannot read its sales, on their own. An order that stopped being
payable while its payment screen was open SHALL say how it ended, SHALL NOT offer to repeat an
attempt that cannot work and SHALL NOT claim that nothing was held when the bank may have held
it. The app SHALL report money as refunded only from `monto_reembolsado`, never from the
decision of a claim. With the conversation closed by a block, the web SHALL NOT offer to start
paying a pending order: the parties can no longer agree on the delivery (decidido por
recomendacion, 22-dic).

### Scenario: The seller cancels while the payment screen is open

- GIVEN a `pendiente_pago` order whose payment screen is open
- WHEN the seller cancels it and the buyer taps "Intentar de nuevo"
- THEN the screen says the order was cancelled and offers to go back to the chat

### Scenario: The chat cannot read its sales

- GIVEN an `autorizada` order in a chat whose sales cannot be read
- WHEN either party opens the chat
- THEN the order is still shown with the actions that party has

### Scenario: A pending order in a closed conversation

- GIVEN a `pendiente_pago` order and a block between its two parties
- WHEN the buyer opens the chat
- THEN the order can be cancelled there, and "Pagar ahora" is not offered

### Scenario: The answer of the bank is unknown

- GIVEN a payment that Stripe.js accepted and an order whose state cannot be read
- WHEN the buyer looks at the payment screen
- THEN it offers to ask again, not to pay again

## ADDED Requirement: Lo reembolsado no cuenta como vendido

Where the app adds up or lists sales it SHALL discount `monto_reembolsado`, without changing the
sale. A fully refunded sale SHALL NOT add to the month nor to the total sales of the shop panel, nor
to the completed sales of the history, and the lists of both parties SHALL say it was refunded
instead of completed. A partially refunded one SHALL add only what was kept, and the lists SHALL say
how much was refunded. The public number of sales of a profile is its stored counter and SHALL keep
counting it until Fase 2. When the orders cannot be read, the app SHALL NOT state a total that could
be false and SHALL offer to read again; the chat SHALL ask again by itself. With payments switched
off the shop panel, the list of sales and the history SHALL NOT read any order (decidido por
recomendacion, 26-dic).

### Scenario: A fully refunded sale

- GIVEN a sale of $200 completed this month whose order has its whole amount refunded
- WHEN the seller opens the shop panel and each party opens the history
- THEN the month says $0, the total sales leave it out and both histories say "Reembolsada", not "Completada"

### Scenario: The orders cannot be read

- GIVEN a sale completed this month that was paid with "Pagar al recibir" and `ordenes_pago` cannot be read
- WHEN the seller opens the shop panel
- THEN it says the total could not be worked out and offers to reload, without an amount

### Scenario: The chat could not read the order

- GIVEN payments switched on and an open chat with a fully refunded sale whose `ordenes_pago` could not be read
- WHEN the table can be read again
- THEN the card of the sale says "Venta reembolsada" without anyone touching the screen

## ADDED Requirement: Un corte de la conexion se dice como tal

When a payment call of the web is cut, the app SHALL say it was the connection and what to do, and
SHALL NOT present an answer of the server as a lost connection. If the call could have changed
something (create, deliver, cancel, claim or answer a claim), the message SHALL NOT claim that it
was not done and the screen SHALL read again how it ended. When the photos of a claim do not upload,
the app SHALL blame them only if one could not be opened or is too heavy (decidido por
recomendacion, 26-dic).

### Scenario: The code is typed without signal

- GIVEN an `autorizada` order and a phone that loses its signal
- WHEN the seller types the delivery code
- THEN the screen says the connection was cut and that it is not known whether it went through, and reads the order again

### Scenario: The code is typed again after it did go through

- GIVEN an order that was charged and a screen that still shows it as `autorizada`
- WHEN the seller types the delivery code again
- THEN the screen says the payment already changed, not that the bank has yet to set the amount aside, and reads the order again

## ADDED Requirement: La pantalla abierta sigue el pago

The chat SHALL read an order again by itself while it is in a short state that no notice announces:
`captura_pendiente` and, for the buyer, `autorizada` from the moment they ask there for their code
until it expires. It SHALL wait 5 s between one reading and the next, 30 s after 10 minutes, SHALL stop
after 1 hour or while the screen is hidden, and SHALL NOT ask anything without an order in one of those
states. A claim being written SHALL keep its reason, text and photos while the order is
`captura_pendiente`: it SHALL NOT be sent then, the screen SHALL say why, and it SHALL be possible to
send it as soon as the database accepts it. When both parties act at once, the late one SHALL read what
happened until they do something else, and SHALL NOT keep reading it once it stops being true. When a
cancellation fails or nobody answers it, and the order is then read as being charged, charged or in
review, the screen SHALL say it was not cancelled, and SHALL NOT say when the charge started (decidido por
recomendacion, 27-dic).

### Scenario: The charge fails while the buyer watches

- GIVEN a buyer who asked for the delivery code and keeps the chat open
- WHEN the seller types it and the bank rejects the charge
- THEN the card of the buyer goes to "No se pudo cobrar" without anyone touching the screen

### Scenario: The charge starts while a claim is being written

- GIVEN a buyer with a claim half written on an `autorizada` order
- WHEN the order goes to `captura_pendiente` and then to `cobrada`
- THEN the claim is still there with its reason and photos, says it can be sent when the charge ends, and then it can

### Scenario: One cancels while the other charges

- GIVEN an `autorizada` order whose code was just accepted
- WHEN the buyer cancels it and the order is read again
- THEN the screen says it was not cancelled because the charge had already started, until the buyer does something else

### Scenario: Nobody answers a cancellation

- GIVEN a buyer without signal who cancels an `autorizada` order and reads that nobody knows if it was done
- WHEN the order is read as `captura_pendiente`
- THEN the screen says it was not cancelled, unless the buyer asked for the delivery code after trying to cancel

## ADDED Requirement: A quien vende se le habla de su pausa

When a seller types a delivery code and the charges are paused, the app SHALL say whether the pause is
theirs or the one of all VICINO, that the amount is still held and is not charged meanwhile, and that
the bank frees it if the deadline comes first. If it is theirs, it SHALL also say where to see what to do:
Stripe may be asking them for data. `/vender/pagos` SHALL tell both pauses apart too. The app SHALL NOT
say why an account was suspended: `pagos-entrega` and `pagos-alta-vendedor` SHALL only answer whether it
is the general pause. The buyer SHALL read about the seller as before (decidido por recomendacion,
27-dic).

### Scenario: The seller types the code during the general pause

- GIVEN an `autorizada` order and every charge paused from `/admin/pagos`
- WHEN the seller types the delivery code
- THEN the screen says the charges are paused in all VICINO and what happens with the amount that was held

### Scenario: Stripe stopped the charges of one seller

- GIVEN an `autorizada` order of a seller whose account Stripe restricted for missing data
- WHEN the seller types the delivery code
- THEN the screen says their charges are paused and sends them to "Cobros con tarjeta", where they can finish their data

### Scenario: The seller opens "Cobros con tarjeta" during the general pause

- GIVEN every charge paused from `/admin/pagos`
- WHEN a seller opens `/vender/pagos`
- THEN the screen says the charges are paused in all VICINO and there is nothing to do for now, and does not ask them to write

## ADDED Requirement: Estados y plazos de la orden

An order SHALL move only along these transitions: `pendiente_pago` → `autorizada` |
`expirada` | `cancelada`; `autorizada` → `captura_pendiente` | `cancelada` | `en_disputa`;
`captura_pendiente` → `cobrada` | `captura_fallida`; `captura_fallida` →
`captura_pendiente` | `cancelada` (admin) | `en_disputa` (claim, decidido por
recomendacion); `cobrada` → `en_disputa` | `reembolsada`;
`en_disputa` → `cobrada` | `captura_pendiente` | `cancelada` | `reembolsada`. Every
transition SHALL lock the order row, check the expected state and append one row to
`ordenes_historial`, which SHALL be append-only. Before a `pendiente_pago` order that already has a
provider payment expires, the worker SHALL read that payment again and apply it (decidido por
recomendacion). An `autorizada` order without a verified
code SHALL be cancelled 72 h after authorization and its authorization voided; an order with
a verified code SHALL never be voided automatically. An overdue order that is in use or that
cannot change SHALL NOT delay the others, however many they are, and each deadline alert SHALL be
raised once per change of its order; the alert of an order that cannot change SHALL be raised
again 24 hours after someone marks it as attended (decidido por recomendacion). The sale SHALL
change only while it is `pending_confirmation`: `cobrada` completes it, `cancelada` cancels it,
`expirada` expires it;
one still pending after its order ended uncollected SHALL expire at 72 h like any other sale.
A refund or a lost chargeback after `cobrada` SHALL NOT change the sale, its points or its
reviews; the order records `reembolsada` or the partial amount (c1, decidido por
recomendacion).

### Scenario: An order with a verified code is escalated, not voided

- GIVEN an order in `captura_pendiente` with `verificado_at` set and a provider outage
- WHEN `vencer_ordenes` runs after `entregar_antes_de`
- THEN the order stays in `captura_pendiente`, no `anular` operation is created and an alert is raised

### Scenario: An order whose hold was never notified does not expire

- GIVEN a `pendiente_pago` order past `pagar_antes_de` whose bank already held the amount and whose notice got lost
- WHEN the worker runs
- THEN it reads the payment again, the order becomes `autorizada` and `vencer_ordenes` does not touch it

### Scenario: More overdue orders than one run expires

- GIVEN 21 `pendiente_pago` orders past `pagar_antes_de`, all with a provider payment, and the bank already held the amount of the oldest one
- WHEN the worker runs
- THEN it reads all the payments again, the oldest order becomes `autorizada` and the other 20 become `expirada`

### Scenario: One overdue order that cannot expire does not stop the rest

- GIVEN two overdue `pendiente_pago` orders and one of them fails when its sale expires
- WHEN `vencer_ordenes` runs
- THEN the other order is `expirada`, the failing one keeps its state and a single `inconsistencia` alert is raised for it

### Scenario: Attending the alert does not silence an order that keeps failing

- GIVEN an overdue order that still fails and whose alert was marked as attended 24 hours ago
- WHEN `vencer_ordenes` runs
- THEN a new `inconsistencia` alert is raised for it

### Scenario: Many orders that always fail do not hide the rest

- GIVEN 75 overdue orders that always fail and one newer overdue order that can expire
- WHEN `vencer_ordenes` runs twice
- THEN the newer order is `expirada`

## ADDED Requirement: Apartado valido solo con 3D Secure y monto correcto

The system SHALL apply `reserva.autorizada` only after re-reading the payment from the
provider and confirming the capturable amount equals `monto_autorizado` and 3D Secure
resulted in `authenticated` or `attempt_acknowledged`. Otherwise the order SHALL move to
`cancelada` at once, its authorization SHALL be voided and a failed attempt counted
(decidido por recomendacion). Events SHALL be matched by provider payment id and
account, never by metadata.

### Scenario: A webhook with a forged amount does not authorize the order

- GIVEN an order of 15000 in `pendiente_pago`
- WHEN a signed event arrives but the payment read back from the provider is capturable for 1000
- THEN the order is `cancelada`, never `autorizada`, the sale is cancelled and an `anular` operation is created

## ADDED Requirement: Codigo de entrega de un solo uso

The delivery code SHALL be generated only when the buyer reveals it, SHALL be valid 60
minutes, SHALL be stored only as an HMAC with a server key, and SHALL never be sent by push,
email, Realtime or Sentry. Each reveal SHALL invalidate the previous code and be logged; more
than 10 reveals per order SHALL be refused. A new reveal SHALL clear a frozen code and reset
that code's attempt counter, but SHALL NOT lift an active lock (decidido por recomendacion). Five wrong attempts SHALL lock entry for 15
minutes; ten SHALL freeze the code until a new reveal, and a frozen code SHALL answer as frozen
even while entry is locked; twenty wrong attempts across a seller's orders in 30 days SHALL
suspend that seller's card payments. That count SHALL take at most five attempts per buyer
(decidido por Pedro, 14-dic-2026) and only those after the account's last reactivation. Only the
seller of the order, with the order's provider account, SHALL be able to validate a code.

### Scenario: A single buyer cannot suspend a seller

- GIVEN a seller whose 20 wrong attempts of the last 30 days come from orders of one buyer
- WHEN the next wrong attempt on an order of that buyer is logged
- THEN the seller account stays `activa`

### Scenario: A third party cannot validate or read a code

- GIVEN an authorized order between buyer B and seller S
- WHEN user T calls `revelar_codigo_entrega` or `validar_codigo_entrega` on it
- THEN both calls fail and `ordenes_codigo_entrega` stays unreadable to T

## ADDED Requirement: El codigo no viaja por el chat

When a chat message between the parties of a live order contains the current code (any
6-digit window of its digits), the system SHALL replace the message text with a warning,
freeze the code and log `codigo_en_chat`. A claim on such an order SHALL carry the flag
`codigo_en_chat` as evidence for the admin; the flag SHALL NOT decide the claim by itself
(c3, decidido por recomendacion). A failure of this filter SHALL NOT block the message; once
the code is found, the text SHALL stay replaced even if the freeze or the log fails. Payment
notices SHALL NOT be posted between blocked users, and a notice that fails, or whose type is not
known, SHALL NOT stop the payment and SHALL raise an alert (decidido por recomendacion).

### Scenario: The buyer pastes the code in the chat

- GIVEN an authorized order whose current code is 482913
- WHEN the buyer sends "te paso el codigo 48 29 13"
- THEN the stored message is the warning text, the code is frozen and the history has `codigo_en_chat`

### Scenario: A blocked chat gets no payment notice

- GIVEN an order whose buyer or seller has blocked the other
- WHEN the order moves to `cobrada`
- THEN the order and its sale change as usual and no notice is written in the chat

### Scenario: A payment notice cannot be written

- GIVEN an order whose notice fails to be stored in the chat
- WHEN the order moves to `cobrada`
- THEN the order is `cobrada`, its sale is completed and an `aviso_fallido` alert is open for it

## ADDED Requirement: Lo que le pasa a un pago apartado se avisa en el chat

Once the bank has held the amount, the system SHALL post a notice in the chat of the sale when
the order is cancelled, runs out of its delivery deadline, gets a claim, enters review or leaves
it. The author of the notice SHALL be the party that already knows, so that the push of the
message reaches the other one; when neither party caused the change, it SHALL reach the one that
needs it most: the seller when the sale must not be delivered, the buyer when a review ends. The
notice SHALL state what happens with the money from the amounts of the order; a release SHALL be
told as something the bank will do, because the provider has not confirmed it yet. Notices SHALL
keep the order in which the changes happened even when one request causes two of them. An order
that was never paid, a capture in progress and a rejected capture SHALL NOT post a notice (decidido
por recomendacion, 22-dic).

### Scenario: The seller learns that the buyer cancelled

- GIVEN an `autorizada` order
- WHEN the buyer cancels it
- THEN the chat has one notice by the buyer that says the bank will release the amount, and only the seller has one more unread message

### Scenario: The buyer learns how the review ended

- GIVEN an `en_disputa` order of $150 with a claim
- WHEN an admin decides a partial refund of $50 and the provider confirms it
- THEN the order is `cobrada` again and the chat has a notice by the seller that says that $50.00 were refunded in total

### Scenario: The buyer learns that the money moved outside VICINO

- GIVEN a `cobrada` order
- WHEN the provider reports a refund that VICINO did not ask for
- THEN the order is `en_disputa` and the chat has a notice by the seller that says that the payment is under review

### Scenario: Two changes in one request

- GIVEN a `captura_pendiente` order whose bank dispute arrived before the capture
- WHEN the capture is confirmed
- THEN the chat shows first that it was charged and last that it is under review

### Scenario: An unpaid order ends in silence

- GIVEN a `pendiente_pago` order
- WHEN it is cancelled or its payment deadline passes
- THEN no notice is written in the chat

## ADDED Requirement: Cobro en la misma peticion y sin doble operacion

Validating a code SHALL create exactly one `capturar` operation and the server SHALL call the
provider in the same request, using the operation id as idempotency key. An operation whose
result is unknown SHALL stay `pendiente` and SHALL be retried only after reading the payment
from the provider. The database SHALL allow at most one successful capture per order, at most
one pending operation per type and order, `monto_capturado <= monto_autorizado` and
`monto_reembolsado <= monto_capturado`. One order SHALL have at most one provider payment.

### Scenario: A timeout during capture does not charge twice

- GIVEN a capture whose provider call timed out after the provider captured
- WHEN the worker retries the operation
- THEN it reads the payment first, records the capture once and makes no second capture call

## ADDED Requirement: Eventos fuera de banda

A capture, void or refund reported by the provider that no VICINO operation requested SHALL
move the order to `en_disputa`, suspend the seller's card payments and raise an alert; if no
code was verified, the system SHALL create a refund operation for what has not been returned yet;
with nothing left to return, an order that is not terminal SHALL end as `reembolsada`. A pending
refund operation SHALL ask the provider for at most what has not been returned yet, and that amount
SHALL settle it. A void that the provider applies because the authorization lapsed
(`cancellation_reason = 'automatic'`) is not out of band: the order SHALL move to `cancelada`
without suspending anyone (decidido por recomendacion). Each webhook event SHALL change the order
at most once, and a capture, void or refund already recorded SHALL NOT count again as out of band.
Money lost to a chargeback SHALL NOT be taken for a provider refund, nor the other way around.
While a claim or a chargeback is open, the order SHALL NOT return from `en_disputa` to `cobrada`,
and a capture recorded meanwhile SHALL leave it `en_disputa` (decidido por recomendacion).

### Scenario: The seller captures from the provider dashboard

- GIVEN an `autorizada` order without a verified code
- WHEN the provider reports the payment as captured
- THEN the order is `en_disputa`, the seller account is `suspendida` and a refund operation exists

### Scenario: The seller captures from the dashboard and returns part of it

- GIVEN an `autorizada` order of 100 without a verified code
- WHEN the provider reports the payment as captured with 30 already refunded
- THEN the refund operation is for 70

### Scenario: The seller returns part of it while the refund of VICINO is pending

- GIVEN an order of 100 with a pending refund operation of 100
- WHEN the provider reports that the seller refunded 30
- THEN that operation asks the provider for 70, and with it the order is `reembolsada`

### Scenario: The chargeback is recorded before the capture

- GIVEN a `captura_pendiente` order with an open chargeback
- WHEN its capture is recorded
- THEN the sale is completed and the order is `en_disputa` until the chargeback closes

### Scenario: The same webhook event is processed twice

- GIVEN a stored event that was already applied to its order
- WHEN the worker processes that event again
- THEN the answer is `repetido` and the order, its history, its operations and its alerts stay the same

## ADDED Requirement: La cuenta de cobro no se cambia desde una sesion

Provider accounts SHALL be created by the platform and linked once per seller. A seller MAY be
enabled for the pilot before the account exists: `cuenta_externa_id` stays NULL until
onboarding and is unique once set (decidido por recomendacion). The onboarding
return SHALL read the account from the server, never from the URL. Unlinking SHALL require an
admin and a note; the order SHALL keep the account it was created with and capture SHALL check
it still matches. A suspended account SHALL stay suspended until an admin reactivates it with a
note, even if it is unlinked meanwhile. An admin SHALL NOT act on their own account or attend the
alerts of their own account or orders (decidido por recomendacion).

### Scenario: A stolen session tries to link another account

- GIVEN a seller with an `activa` account
- WHEN a request tries to register a different provider account for that seller
- THEN the call fails and the existing account is unchanged

## ADDED Requirement: Reclamos y resolucion

Only the buyer SHALL open a claim, while the order is `autorizada` or `captura_fallida`, or
`cobrada` until `reclamo_hasta` (2 h food, 24 h other), never while `pendiente_pago` or
`captura_pendiente`; opening it SHALL move the order to `en_disputa` (decidido por
recomendacion). There SHALL be at most one open claim per order, with evidence limited to
private-bucket paths. Only the seller SHALL answer it. An admin who is not a party SHALL
resolve it with a note, recorded in `audit_log`; each money effect SHALL be an operation. No
money effect SHALL read `disputes.status`. Admin RPC SHALL run only on the server channel,
with the admin passed as explicit actor (`p_actor_id`), from the admin panel that asks for the
panel password (decidido por recomendacion). No claim or dispute SHALL be resolved while a
chargeback is open or an operation of the order is pending. If the order already ended by another
way, its claim SHALL be closed only with the result that already happened, without moving money
(decidido por recomendacion).

### Scenario: An admin who is a party cannot resolve

- GIVEN a claim on an order where admin A is the seller
- WHEN A resolves it from the admin panel (`resolver_reclamo_orden` with `p_actor_id` = A)
- THEN the call fails with hint `admin_es_parte`

### Scenario: The claim waits for an open chargeback

- GIVEN a captured order with an open claim and an open chargeback
- WHEN the admin resolves the claim with `reembolso_total`
- THEN the call fails with hint `contracargo_abierto` and no refund operation is created

## ADDED Requirement: Baja de cuenta con ordenes

`delete_user_data` SHALL refuse while the user has a live order or one that ended less than
120 days ago (`cerrada_at`). After that the deletion SHALL proceed and the order SHALL stay,
anonymized: the copies of that user's id and of the chat become NULL, the link to the sale
becomes NULL when the sale is deleted, and claim texts are erased. Orders, their history and
their claims are kept 5 years; sales are not kept (c2, decidido por recomendacion).

### Scenario: A seller with a recent paid order cannot delete the account

- GIVEN a seller with an order `cobrada` 10 days ago
- WHEN the seller requests account deletion
- THEN the deletion fails with hint `cuenta_con_ordenes` and no data is removed

### Scenario: After 120 days the account is deleted and the order stays anonymized

- GIVEN a buyer whose only order ended 130 days ago
- WHEN the buyer requests account deletion
- THEN the account is deleted and the order still exists with `buyer_id`, `chat_id` and `sale_confirmation_id` NULL
