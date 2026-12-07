## ADDED Requirements

### Requirement: One writer at a time per stored account

The system SHALL serialize, with an exclusive lock per account
(`navigator.locks` name `vicino-cuenta:<userId>`), every operation that reads a
stored account's refresh token and may rotate or revoke it. Those operations
are the keeper's refresh, the account switch from validating B to applying it
to the main client (steps 3 to 6), removing an account, and "Salir de todas".
Each of them SHALL re-read that account's vault entry inside the lock. The
keeper SHALL NOT refresh the account that holds the session cookie. An account
lock SHALL be taken before the main client's auth lock, never while holding
it, and no operation SHALL hold two account locks at once.

#### Scenario: A fresh token needs no network

- **WHEN** a dormant account's access token has more than 5 minutes left
- **THEN** the keeper returns it without a network call and without taking the lock

#### Scenario: A token close to expiry is refreshed once, inside the lock

- **WHEN** a dormant account's access token has 5 minutes or less left
- **THEN** the keeper takes the account's lock and re-reads the vault entry
- **AND** if the token is still close to expiry, it calls `refreshSession` on the isolated client and stores the result with `actualizarTokens` before releasing the lock

#### Scenario: Concurrent callers share one refresh

- **WHEN** several requests in the same tab need B's token while it is being refreshed
- **THEN** exactly one refresh runs and every caller receives its result

#### Scenario: Another tab refreshed first

- **WHEN** another tab refreshed B while this tab waited for B's lock
- **THEN** this tab uses the token it re-read inside the lock and does not refresh again

#### Scenario: The active account is never refreshed by the keeper

- **WHEN** B is the account in the session cookie, as the main client's `getSession()` reports inside the lock
- **THEN** the keeper does not refresh B and reports B as active

#### Scenario: The keeper waits for a switch

- **WHEN** an account switch is in progress in any tab
- **THEN** the keeper does not refresh and tries again after the switch ends

#### Scenario: A switch waits for the keeper

- **WHEN** the user switches to B while the keeper is refreshing B
- **THEN** step 3 of the switch waits for B's lock and validates the tokens it re-reads inside the lock

#### Scenario: The keeper waits until the switch has applied B

- **WHEN** a switch to B holds B's lock between validating B and `setSession(B)` on the main client
- **THEN** the keeper does not refresh B until the lock is released
- **AND** once it gets the lock, it finds B active and does not refresh it

#### Scenario: Refresh failures

- **WHEN** the keeper's refresh of B fails with a 4xx verdict from `/token`
- **THEN** B is removed from the vault and the keeper reports that B's session expired
- **WHEN** it fails with a network error, a 5xx, a 429 or a timeout
- **THEN** B stays in the vault and the keeper retries after 30 seconds, then 1, 2 and 5 minutes

#### Scenario: A refresh that cannot run yet

- **WHEN** the keeper cannot refresh B (a switch is in progress, or the refresh failed without a verdict) and B's access token has not expired
- **THEN** the keeper returns that access token
- **WHEN** B's access token has already expired
- **THEN** the keeper throws, and no request for B is sent

#### Scenario: Browsers without Web Locks

- **WHEN** `navigator.locks` is not available (iOS before 15.4)
- **THEN** a per-tab mutex replaces the lock
- **AND** the event is reported to Sentry as a warning, without tokens
