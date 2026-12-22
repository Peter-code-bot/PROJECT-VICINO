## ADDED Requirements

### Requirement: Unified inbox for every account stored on the device

The system SHALL show in `/chat` the chats of every account stored on the
device when the device holds two or more accounts and the flag
`NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA` is `"1"`. Those accounts are the active
account (cookie session) and the dormant accounts in the vault
`vicino_cuentas_v1`. The system SHALL read each account's chats with that
account's own session.

#### Scenario: One account looks like today

- **WHEN** the device holds only the active account, or the flag is off
- **THEN** `/chat` renders exactly as before this change, with no account labels and no account filters

#### Scenario: Merged list with the receiving account on every row

- **WHEN** the device holds account A (active) and account B (dormant)
- **THEN** the list contains A's visible chats and B's visible chats sorted by `updated_at`, newest first
- **AND** each row shows the receiving account's mini avatar over the other participant's avatar
- **AND** the preview line starts with "Para <account name> ·"

#### Scenario: Filters per account with unread counts

- **WHEN** the inbox shows the filters "Todas", "<A>" and "<B>"
- **THEN** each account filter shows that account's unread chat count, and "Todas" shows the sum
- **AND** tapping "<B>" lists only B's chats

#### Scenario: A chat between two accounts of the same device appears once

- **WHEN** two accounts stored on the device are the two participants of one chat
- **THEN** the chat appears once
- **AND** it belongs to the active account if the active account is a participant, otherwise to the stored participant with the most recent `ultimoUso`

#### Scenario: WhatsApp conversations of the active account

- **WHEN** `NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP` is `"1"`, the active account A has a connected WhatsApp number and the device also holds dormant account B
- **THEN** A's WhatsApp conversations appear among the rows by the date of their last message, each with the "WhatsApp" label, without a menu, and opening `/chat/whatsapp/<id>`
- **AND** they appear under "Todas" and "<A>", never under "<B>"
- **AND** their unread messages add to "<A>" and to "Todas"

#### Scenario: WhatsApp conversations of a dormant account

- **WHEN** dormant account B has a connected WhatsApp number
- **THEN** B's WhatsApp conversations appear neither in the inbox nor in its counters until the user switches to B

#### Scenario: Hidden chats stay hidden per account

- **WHEN** account B has hidden a chat (`oculto_para_*`)
- **THEN** that chat does not appear among B's rows, with the same rule `/chat` applies today

#### Scenario: A dormant session that expired

- **WHEN** the keeper reports that B's session is dead (a 4xx verdict from Auth)
- **THEN** B is removed from the vault and B's rows disappear
- **AND** the inbox shows "La sesión de <B> venció. Vuelve a entrar."
- **AND** A's rows stay

#### Scenario: A dormant account that cannot load

- **WHEN** B's chats cannot be loaded because of a network error, a 5xx, a 429 or a timeout
- **THEN** B stays in the vault and the inbox shows "No pudimos cargar los chats de <B>. Reintentando."
- **AND** the inbox retries B, and A's rows stay

### Requirement: Every read and write of an account's chat is authorized by that account's own token

The system SHALL authorize every read and write on a chat of account X with an
access token issued to X. The server SHALL NOT accept a user id, another
account's cookie, or any other value as the identity for acting on X's chats.
No table, RLS policy, grant, function or trigger SHALL change for this
capability.

#### Scenario: Reads of a dormant account carry its own token

- **WHEN** the inbox or a chat of dormant account B loads
- **THEN** every PostgREST, Storage and Realtime request made for B carries B's access token, through the supabase-js `accessToken` option
- **AND** RLS evaluates those requests with `auth.uid() = B`

#### Scenario: Never anonymous

- **WHEN** the keeper cannot provide a valid access token for B
- **THEN** B's requests fail with an error
- **AND** no request for B is ever sent with only the anon key
- **AND** no Realtime channel for B is joined before the keeper has returned a token for B

#### Scenario: The write route accepts only a bearer token

- **WHEN** `POST /api/chat/como` receives a request without an `Authorization: Bearer` header
- **THEN** it returns 401 and does not read any cookie, even if the request carries the active account's cookie

#### Scenario: Invalid, expired or revoked tokens are rejected

- **WHEN** the bearer token is malformed, expired, or belongs to a revoked session
- **THEN** `POST /api/chat/como` returns 401 after verifying the token with `auth.getUser(jwt)`

#### Scenario: A token on a chat the account does not belong to

- **WHEN** B's token is used on a chat where B is not a participant
- **THEN** the operation fails the same way it fails today for a non-participant (RLS or RPC denial), and no chat data is returned

#### Scenario: Rate limits are shared with the server actions

- **WHEN** B writes through `POST /api/chat/como`
- **THEN** the route applies the same limiter and key the server action uses (for example `write:<B>` for sending), keyed by the verified user id

#### Scenario: Tokens do not leak

- **WHEN** any request acts as a dormant account
- **THEN** its token travels only in the `Authorization` header, never in a URL, a query string, a request body, a log line or a Sentry `extra`
- **AND** requests to `/api/chat/como` use `credentials: "omit"`, so the active account's cookie does not travel with B's token

### Requirement: Open and reply as the owning account without switching

The system SHALL let the user open a chat of a dormant account and, as that
account, read it, send text and photos, mark it as read and hide it, without
changing the active account.

#### Scenario: Same URL, no account id in it

- **WHEN** the user taps a row of B's chat in the inbox
- **THEN** the app navigates to `/chat/<chatId>` with no account id in the URL
- **AND** it leaves a per-tab hint in `sessionStorage` that names B for that chat

#### Scenario: The server renders a client shell for a chat of another account

- **WHEN** the flag is on and the active account A is not a participant of `<chatId>`
- **THEN** the server renders a client shell instead of redirecting to the chat list
- **AND** the shell uses B from the hint if B is still in the vault; otherwise it reads the chat row with each stored account's client and picks the one RLS lets read it
- **AND** if no stored account is a participant, the shell opens the chat list with the notice "Esa conversación ya no está disponible.", as the server does when the flag is off

#### Scenario: The screen always says who is replying

- **WHEN** a chat is open as B
- **THEN** the header shows "Respondes como <B>" and the composer placeholder reads "Escribe como <B>…"
- **WHEN** the device holds two or more accounts and the chat is open as the active account A
- **THEN** the header shows "Respondes como <A>"

#### Scenario: Sending as B

- **WHEN** the user sends a text as B
- **THEN** the server verifies B's token and applies the same HTML stripping, 2000-character limit, attachment path prefix and behavior metrics as the `sendMessage` server action
- **AND** the inserted message has `autor_id = B`

#### Scenario: Photos as B

- **WHEN** the user attaches photos in a chat open as B
- **THEN** the photos upload to `chat-media/<chatId>/<B>/…` with B's token
- **AND** they display through URLs signed with B's token

#### Scenario: Marking as read as B

- **WHEN** a chat open as B is visible
- **THEN** B's unread counter for that chat resets through `mark_messages_as_read` called with B's token
- **AND** the active account's counters do not change

#### Scenario: Hiding as B

- **WHEN** the user hides a chat as B
- **THEN** only B's `oculto_para_*` and `deleted_at_*` columns of that chat change

#### Scenario: Sale actions, reports and the other participant's profile ask to switch

- **WHEN** the user taps, in a chat open as B, an action that moves a sale (select a product, start, confirm or cancel a sale, respond to a purchase intent), "Reportar", or the other participant's avatar or name in the header
- **THEN** the app offers "Cambia a <B> para hacer esto" with a one-tap switch that lands back in the same chat with B active
- **AND** nothing is executed as B, and the other participant's profile does not open as the active account, so nobody blocks from the wrong account

#### Scenario: The account leaves the device while its chat is open

- **WHEN** B leaves the vault (removed, "Salir de todas" or expired) while a chat of B is open
- **THEN** the chat closes and shows "Esa cuenta ya no está en este dispositivo."

#### Scenario: The account becomes the active one

- **WHEN** the user switches to B while a chat of B is open as a dormant account
- **THEN** the chat reloads as the active account through the normal page

### Requirement: Live updates and unread counts for every stored account

The system SHALL keep the inbox, the open chat and the unread counts of every
stored account up to date while the app is visible.

#### Scenario: A new message for a dormant account

- **WHEN** a message for B arrives while A is active and the app is visible
- **THEN** B's row moves to the top of the inbox and B's unread counts increase without a reload

#### Scenario: The chat tab badge counts every account

- **WHEN** the device holds two or more accounts and the flag is on
- **THEN** the chat tab badge shows the sum of the unread chats of every stored account

#### Scenario: The accounts sheet shows unread counts

- **WHEN** the "Cuentas" sheet opens
- **THEN** each dormant account shows its unread chat count

#### Scenario: Background and resume

- **WHEN** the app goes to the background
- **THEN** the dormant accounts' Realtime channels are closed
- **WHEN** the app returns to the foreground
- **THEN** those channels are created again with fresh tokens, and the lists and counts are read again

#### Scenario: A token about to expire while channels are open

- **WHEN** a dormant account's access token is about to expire while its channels are open
- **THEN** the keeper refreshes it before it expires and the channels stay subscribed, because Realtime asks the `accessToken` callback on every heartbeat

### Requirement: A flag gates the feature

The flag `NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA` SHALL gate this capability.

#### Scenario: Flag off

- **WHEN** the flag is not `"1"`
- **THEN** `/chat`, `/chat/<id>`, the chat tab badge and the "Cuentas" sheet behave exactly as before this change
- **AND** a non-participant still gets `notFound()` on `/chat/<id>`, and no dormant-account client is created
