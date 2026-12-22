# Delta — auth-session (change 2026-10-13-cambio-de-cuenta)

> Delta sobre `openspec/specs/auth-session/spec.md`. Se mergea al archivar el
> change. Solo ADDED; ningún requisito existente cambia.

## ADDED Requirement: Varias cuentas por dispositivo con una sola sesión activa

The system SHALL keep at most one Supabase session in the auth cookie at any
time. Additional accounts SHALL be stored client-side in `localStorage` under
`vicino_cuentas_v1` as `{ userId, email, nombre, username, foto, accessToken,
refreshToken, ultimoUso }`, validated with Zod on every read, capped at
`MAX_CUENTAS = 5`. The system SHALL NOT store passwords.

### Scenario: Switching accounts does not pass through /login

- GIVEN accounts A (active) and B (stored) on the device
- WHEN the user taps B in the "Cuentas" sheet
- THEN the client sets the switch-in-progress marker, reads A's session with `auth.getSession()` and, only if the access token has less than 5 minutes left, calls `auth.refreshSession()` so the stored refresh token is not rotated by the auto-refresh ticker or the proxy while A is dormant; a refresh that fails without a verdict (429, 5xx, timeout, non-JSON response) restores the cookie from the snapshot, and only a 4xx verdict from `/token` counts as "A is dead"
- AND validates B's tokens on an ISOLATED supabase-js client (in-memory storage, own `storageKey`, 35 s fetch timeout so auth-js never re-sends a refresh token), which refreshes them if the access token expired or if the server rejects the access token, and stores the returned tokens for B BEFORE anything else
- AND sets `profiles.fcm_token = NULL` for A (best effort, 20 s timeout)
- AND only then calls `auth.setSession(B validated tokens)` on the main client, so the main client never refreshes foreign tokens
- AND navigates with `router.refresh()` + `router.replace("/perfil")` (no full navigation)
- AND `/perfil` renders B without any visit to `/login`

### Scenario: The main client never receives unvalidated tokens

- GIVEN auth-js `_setSession` calls `_removeSession()` (clearing the cookie storage) when a refresh fails with a non-retryable error
- WHEN B's stored refresh token is invalid
- THEN the failure happens on the isolated client, whose storage is in memory
- AND A's session cookie is never touched

### Scenario: A's cookie is restored if the main client dropped it

- GIVEN auth-js `_getUser()` calls `_removeSession()` on a 403 `session_not_found` (B revoked between the isolated validation and the main `setSession`)
- WHEN the main `setSession(B)` fails
- THEN the client reads the cookie again and, only if it is EMPTY, calls `setSession(A tokens)` to restore it; if the cookie already belongs to B (a late success after the timeout) the switch is reported as successful and nothing is overwritten

### Scenario: Re-logging into a stored account revokes the orphaned session

- GIVEN account C is stored in the vault with GoTrue session S1
- WHEN the user logs into C again through `/login` (session S2) and lands in the marketplace
- THEN `RegistroCuentaActiva` detects that the stored access token carries a different `session_id` and revokes S1 through the isolated client before overwriting the entry

### Scenario: Tokens stay current while A is dormant

- GIVEN `EspejoDeTokens` is mounted in the root layout
- WHEN the main client emits `TOKEN_REFRESHED` or `SIGNED_IN` for a user that already has a vault entry (for example while the user is on `/login` adding another account)
- THEN that entry's tokens are rewritten, and no entry is created

### Scenario: Validation failure leaves the user in A

- GIVEN the isolated validation of B's tokens returns an error
- WHEN the error is 400/401/403/404 (invalid or already-used refresh token, deleted user)
- THEN B is removed from the vault and the user stays in A with the message "La sesión de B venció. Vuelve a entrar."
- WHEN the error is a network/5xx/429 error
- THEN B stays in the vault and the user stays in A with the message "Sin conexión. Sigues en A."

## ADDED Requirement: Auth state change during an intentional switch does not hard-navigate

WHEN a switch is in progress (marker in `sessionStorage`, expiring after 60 s),
`SessionDataProvider` SHALL ignore auth state changes for a different user
(no cache clear, no `window.location.replace`): a switch that lands remounts
the provider, and one that does not must leave the surviving account's cache
alive. Outside a switch, a `SIGNED_OUT` SHALL wait 1.5 s and re-read the
cookie before navigating (another tab may be switching accounts); everything
else is unchanged.

### Scenario: Marker expires

- GIVEN the marker was set and no account landed within 60 s
- WHEN the next auth state change arrives
- THEN the provider behaves exactly as before this change

## ADDED Requirement: Adding an account reuses /login and /register

WHEN the cookie `vicino_agregando_cuenta=1` is present, the proxy, the
`/login` and `/register` pages, and the `signUp` server action SHALL NOT
redirect or refuse an authenticated user (`estaAgregandoCuenta` in
`lib/cuentas/agregando-cuenta.ts`). The cookie SHALL be set by the client with
`Max-Age=600`, `SameSite=Lax`, `Secure` (on https), `Path=/`, and SHALL be
removed by the client when the new account lands in the marketplace layout.
The add-account link SHALL be `/login?next=%2Fperfil&agregar=1`, and both auth
forms SHALL show the "Estás agregando otra cuenta" notice with a Cancel action
when `agregar=1` is present.

### Scenario: Previous account is preserved

- GIVEN A is active and the user taps "Agregar cuenta"
- WHEN the client cannot store A's tokens in the vault
- THEN the flow aborts before the cookie is set and A remains active

### Scenario: OAuth is untouched

- GIVEN the user adds an account with Google
- WHEN the OAuth callback writes the new session cookie
- THEN the new account is recorded in the vault by `RegistroCuentaActiva` on the marketplace layout, with no change in the OAuth code paths

## ADDED Requirement: Removing a stored account revokes its session

WHEN the user removes a stored (non-active) account, the system SHALL load its
tokens into an isolated supabase-js client (in-memory storage, own
`storageKey`) and call `signOut({ scope: "local" })`, revoking only that
session. If loading rotated the refresh token, the rotated tokens SHALL be
written to the vault before `/logout` is called. On a credential verdict from
`/token` the entry is removed without revocation; on network error the entry
is kept and the user is told to retry. If the session was revoked but the vault
cannot be written, the user SHALL be told that the account is still stored, and
retrying SHALL remove it.

## ADDED Requirement: Logout is account-aware

WHEN the active account signs out successfully and other accounts remain in
the vault, the system SHALL switch to the most recently used one instead of
navigating to `/login`, and SHALL set the switch-in-progress marker BEFORE calling
`signOut()` so the `SIGNED_OUT` event does not trigger a hard navigation. The
marker SHALL carry the account that is signing out until it is signed out, and
only then the next one. The confirmation dialog SHALL say which account comes
next and offer "Salir de todas las cuentas". "Salir de todas las cuentas" SHALL
revoke every stored session BEFORE signing out the active one, with the marker
set meanwhile; if any revocation fails, it SHALL stop, keep the failed entries
and the active session, and tell the user to retry. Only when all are revoked
does it sign out the active one, empty the vault and navigate to `/login`.

The account that signs out is the one the screen shows, whatever the cookie says.
With "Cerrar sesión" the system SHALL remove it from the vault when the user taps,
before any call to Auth. It SHALL never offer it on `/login` after a sign-out that
reached `/login`. An auth event that arrives once the session cookie is gone SHALL
NOT put the account back into the vault.

### Scenario: There is no session cookie any more

- GIVEN the screen still shows account A and its session cookie is gone, or goes away while signing out
- WHEN the user taps "Cerrar sesión"
- THEN A leaves the vault and its sessions are revoked on every device with the tokens the vault had
- AND if Auth does not confirm it, the user still leaves and is told that the sessions on other devices may be open

### Scenario: The cookie belongs to another account

- GIVEN the screen shows account A and another tab already switched to B
- WHEN the user taps "Cerrar sesión"
- THEN A is signed out with the tokens the vault had, and B's session is not touched

### Scenario: The page reloads before the account is signed out

- GIVEN accounts A (active) and B (stored), and the user tapped "Cerrar sesión" in A
- WHEN the page reloads and A's session cookie is still there
- THEN the user is still in A, A is back in the vault, and the system does not switch to B

### Scenario: The active session goes away during "Salir de todas las cuentas"

- GIVEN the stored sessions are being revoked
- WHEN A's session cookie goes away
- THEN the page does not reload until every stored session has been tried
- AND A is signed out with the tokens the vault had, and the user lands on `/login`
- AND if any revocation failed, only those accounts stay in the vault and the user is told which ones

## ADDED Requirement: Accounts are reachable on a computer

WHEN the sidebar is shown with a session, the system SHALL offer "Cuentas" right
after the profile link, also with a single stored account, and open the same
"Cuentas" sheet from the right. The profile link SHALL keep leading to
`/perfil`. Without a session the row SHALL NOT be shown.

## ADDED Requirement: /login offers the stored accounts

WHEN `/login` is shown without `agregar=1` and the vault is not empty, the system
SHALL offer one "Continuar como {nombre}" button per stored account, most
recently used first, each with its email. It SHALL NOT ask for the password.

### Scenario: Entering with a stored account

- GIVEN there is no session and account A is stored
- WHEN the user taps "Continuar como A"
- THEN the client asks the server to forget the redirects the browser remembers BEFORE there is a session, validates A's tokens on the isolated client, stores the returned tokens and calls `auth.setSession`
- AND navigates to the `next` of the address once it is checked by `destinoAutenticadoSeguro`, or loads that address anew if the redirects could not be forgotten
- AND meanwhile no other account can be tapped, the form is not sent, and Google and Apple cannot be opened
- AND the list cannot be tapped while the form is being sent or a provider is being opened
- AND if the page is still there 10 s after entering, everything can be tapped again

### Scenario: Removing a stored account

- WHEN the user taps "Quitar" next to A and confirms
- THEN A's stored session is revoked locally, A leaves the vault and the list, and no session is started
- AND if Auth does not answer, A stays in the list and the dialog says so

### Scenario: The stored session is no longer valid

- WHEN the validation of A's tokens gets a credential verdict
- THEN A is removed from the vault, the form says "La sesión de A venció. Vuelve a entrar." and A's email is left written in the form

### Scenario: No connection

- WHEN the validation fails without a verdict
- THEN A stays in the vault, the form says "Sin conexión. Inténtalo de nuevo." and the button can be tapped again

## ADDED Requirement: Account deletion purges the vault entry

WHEN `/api/account/delete` succeeds, the client SHALL remove that account's
entry from the vault before navigating to `/cuenta-eliminada`.
