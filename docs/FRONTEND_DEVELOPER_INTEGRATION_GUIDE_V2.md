# TRIXI Multiplayer Engine — Frontend Developer Integration Guide (v2.0)

**Target Audience:** Flutter (iOS / Android / Web) Mobile Engineers, Web Developers, and Autonomous AI Coding Agents  
**Backend Framework:** NestJS / Socket.IO v4 / TypeScript / Prisma / Redis  
**Authoritative Backend Milestone:** Phase 2 Full Engine Release (`commit 6a10d7d`)  
**Specification Reference:** How To Play Trix (Standard International & Levantine Rules)  
**Document Status:** Production Authoritative Reference  

---

## Table of Contents
1. [Phase 2 Migration & What Changed](#1-phase-2-migration--what-changed)
2. [Connection, Authentication & Transport Configuration](#2-connection-authentication--transport-configuration)
3. [Complete REST API Reference](#3-complete-rest-api-reference)
   - [Authentication Endpoints (`/auth`)](#31-authentication-endpoints-auth)
   - [User Profile & Settings Endpoints (`/users`)](#32-user-profile--settings-endpoints-users)
   - [Leaderboard Endpoints (`/leaderboard`)](#33-leaderboard-endpoints-leaderboard)
   - [Health & Infrastructure (`/health`)](#34-health--infrastructure-health)
4. [Socket.IO Client $\rightarrow$ Server Events (Inbound Commands)](#4-socketio-client--server-events-inbound-commands)
   - [`create_room`](#41-create_room)
   - [`join_room`](#42-join_room)
   - [`quick_play`](#43-quick_play)
   - [`join_queue`](#44-join_queue)
   - [`leave_queue`](#45-leave_queue)
   - [`reconnect_game`](#46-reconnect_game)
   - [`select_contract`](#47-select_contract)
   - [`declare_double`](#48-declare_double)
   - [`play_card`](#49-play_card)
   - [`pass_trix`](#410-pass_trix)
5. [Socket.IO Server $\rightarrow$ Client Events (Outbound Broadcasts)](#5-socketio-server--client-events-outbound-broadcasts)
   - [`player_joined`](#51-player_joined)
   - [`player_left`](#52-player_left)
   - [`room_updated`](#53-room_updated)
   - [`match_started`](#54-match_started)
   - [`game_state` (Masked Anti-Cheat Player View)](#55-game_state-masked-anti-cheat-player-view)
   - [`timer_tick`](#56-timer_tick)
   - [`contract_selected` & `doubling_phase_started`](#57-contract_selected--doubling_phase_started)
   - [`card_doubled`](#58-card_doubled)
   - [`call_off_triggered` & `contract_called_off`](#59-call_off_triggered--contract_called_off)
   - [`trick_completed`](#510-trick_completed)
   - [`one_card_alert` & `one_card_announcement`](#511-one_card_alert--one_card_announcement)
   - [`auto_played` & `auto_passed`](#512-auto_played--auto_passed)
   - [`contract_ended` & `game_over`](#513-contract_ended--game_over)
6. [Enums, Constants & Card Notation Reference](#6-enums-constants--card-notation-reference)
   - [Card Data Structure](#61-card-data-structure)
   - [Scoring Matrix, Doubling Multipliers & Sweep Rules](#62-scoring-matrix-doubling-multipliers--sweep-rules)
   - [Trix Layout & Column State](#63-trix-layout--column-state)
   - [Call-Off Validation Rules](#64-call-off-validation-rules)
7. [Frontend Implementation & State Synchronization Guidelines](#7-frontend-implementation--state-synchronization-guidelines)
   - [Authoritative Seat Perspective Rotation Formula](#71-authoritative-seat-perspective-rotation-formula)
   - [Monotonic Packet Ordering (`roomSequence`)](#72-monotonic-packet-ordering-roomsequence)
   - [Zero-Drift Timer Synchronization (`deadlineAt`, `serverTime`)](#73-zero-drift-timer-synchronization-deadlineat-servertime)
   - [Action Idempotency & Lock Handling](#74-action-idempotency--lock-handling)
   - [Bot Disguise & Transparency](#75-bot-disguise--transparency)
   - [Turn Gate & Card Interaction Safety](#76-turn-gate--card-interaction-safety)
8. [Complete Error Code & Rejection Matrix](#8-complete-error-code--rejection-matrix)

---

## 1. Phase 2 Migration & What Changed

In Phase 2 (`commit 6a10d7d`), the Trixi backend completed its evolution into an enterprise-grade, server-authoritative card engine. The table below outlines every breaking protocol enhancement and architectural change between Phase 1 and Phase 2:

| Feature / Protocol Area | Phase 1 (Legacy / Partial) | Phase 2 (Production Authoritative) |
| :--- | :--- | :--- |
| **Card Data Format** | Ad-hoc `{ suit: 'H', value: 13 }` or strings | Standardized typed `Card`: `{ id: 'HEARTS_K', suit: 'HEARTS', rank: 'K', power: 13, isDoubled?: boolean }` |
| **Doubling Phase** | Unsynchronized, no dedicated timer | Authoritative 8s timer (`DOUBLING_PHASE`), emits `doubling_phase_started`, accepts `declare_double` with either `cardId` or `card` object |
| **Doubling Scoring** | Flat 2x penalty | Full International Rules: +25/+75 bonus to declarer, -50/-150 penalty to card taker; **Doubler Backfire** (-50/-150 to declarer if they win their own doubled card) |
| **13-Diamond Sweep** | Unhandled (-130 always) | If a single player captures all 13 diamonds in the contract, their score flips from **-130 to +130** |
| **Trix Contract Layout** | Abstract counters | Server-authoritative `trixColumns` with `minRank`, `maxRank`, and `isOpen` for each suit ($\diamondsuit, \clubsuit, \heartsuit, \spadesuit$). Strictly blocks passing if a valid play exists |
| **One-Card Alert** | Missing | Backend emits `one_card_alert` and `one_card_announcement` when any player drops to 1 card in Trix |
| **Call-Off Declarations** | Missing | Real-time hand evaluation for $K\heartsuit$ solitary, $K\heartsuit$ + Ace only, and 4 Twos/3 Twos + Three in Trix; emits `call_off_triggered` |
| **Anti-Cheat Masking** | Exposed bot flags and hands | `PlayerViewSerializer` strictly scrubs opponent cards down to `remainingCardCount` and sets `isBot: false` |
| **Leaderboard Architecture** | Uncached, unindexed | Dedicated `/leaderboard/global` with Redis caching (60s TTL), aggregate user stats (`winRate`, `trixFirstPlaceCount`, `rank`) |
| **Timer Model** | Local client timers, desync | Server-authoritative epoch timestamps (`deadlineAt`, `turnDeadlineTimestamp`, `serverTime`) and monotonic `roomSequence` |
| **Action Deduplication** | Duplicate taps caused double play | Per-seat LRU cache (50 entries); client supplies optional `actionId` to receive identical cached responses |

---

## 2. Connection, Authentication & Transport Configuration

### 2.1 Transport Layer
- **WebSocket Gateway URL:**
  - Local Development: `http://localhost:3000` (or `http://10.0.2.2:3000` in Android Emulator)
  - Remote Staging / Production: `http://157.230.239.31:3000` (or configured API domain)
- **Namespace:** Default `/` (Root namespace)
- **Supported Transports:** WebSocket with HTTP long-polling fallback: `['websocket', 'polling']`
- **Reconnection Parameters:**
  - `reconnection: true`
  - `reconnectionAttempts: 10`
  - `reconnectionDelay: 1000`
  - `reconnectionDelayMax: 5000`

### 2.2 Handshake Authentication
When connecting the Socket.IO client, pass the JWT access token in the `auth` property:

```dart
// Flutter Socket.IO Client Configuration
import 'package:socket_io_client/socket_io_client.dart' as IO;

IO.Socket createTrixSocket(String baseUrl, String jwtToken) {
  return IO.io(
    baseUrl,
    IO.OptionBuilder()
        .setTransports(['websocket', 'polling'])
        .setAuth({'token': 'Bearer $jwtToken'})
        .enableAutoConnect()
        .enableReconnection()
        .setReconnectionAttempts(10)
        .setReconnectionDelay(1000)
        .setReconnectionDelayMax(5000)
        .build(),
  );
}
```

If a token is provided and is invalid or expired, the server emits `unauthorized` (`{ "code": "UNAUTHORIZED", "message": "Invalid or expired authentication token" }`) and immediately disconnects the socket (`client.disconnect(true)`).

#### Secure Guest Session & Reconnect Resume
Tokenless guest connections receive a server-generated `guest-<uuid>` identity plus a signed `guestToken` emitted on connect via `guest_session` (`{ "guestId": "...", "guestToken": "...", "displayName": "..." }`) and returned in `create_room` / `join_room` / `quick_play` / `reconnect_game` acknowledgments. Query-supplied `userId` values are ignored.

To allow a disconnected guest to reclaim their seat cleanly:
1. Store `guestToken` in memory / local session storage when received from `guest_session` or room acks.
2. On reconnect, either pass `guestToken` in Socket.IO handshake auth (`setAuth({'guestToken': guestToken})`) **or** include `"guestToken"` inside the `reconnect_game` payload.
3. Invalid or forged `guestToken` values are rejected with `UNAUTHORIZED`.

---

## 3. Complete REST API Reference

All protected endpoints require an HTTP header:  
`Authorization: Bearer <accessToken>`

Base HTTP URL: `http://<host>:3000/api` (or `http://<host>:3000` if no global prefix is configured).

### 3.1 Authentication Endpoints (`/auth`)

#### `POST /auth/register`
Creates a new user profile with initial coins ($2,500$) and Level 1 status.

- **Request Body (`RegisterDto`):**
```json
{
  "email": "player1@example.com",
  "password": "SecurePassword123!",
  "displayName": "AcePlayer",
  "phoneNumber": "+1234567890",
  "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=AcePlayer"
}
```
*Note:* At least one of `email`, `phoneNumber`, or `identifier` is required. `password` must be at least 6 characters.

- **Success Response (`201 Created`):**
```json
{
  "user": {
    "id": "usr_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "email": "player1@example.com",
    "phoneNumber": "+1234567890",
    "displayName": "AcePlayer",
    "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=AcePlayer",
    "level": 1,
    "xp": 0,
    "coins": 2500,
    "isVip": false,
    "settings": {
      "appTheme": "DARK",
      "cardTheme": "CLASSIC",
      "tableTheme": "GREEN_FELT",
      "soundEnabled": true,
      "musicEnabled": true,
      "vibrationEnabled": true,
      "chatEnabled": true
    },
    "stats": {
      "gamesPlayed": 0,
      "wins": 0,
      "losses": 0,
      "soloWins": 0,
      "teamWins": 0,
      "totalScore": 0,
      "winRate": 0,
      "totalQueensCaptured": 0,
      "totalHeartsCaptured": 0,
      "trixFirstPlaceCount": 0
    }
  },
  "tokens": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 86400
  }
}
```

#### `POST /auth/login`
Authenticates an existing user via password.

- **Request Body (`LoginDto`):**
```json
{
  "identifier": "player1@example.com",
  "password": "SecurePassword123!"
}
```
*Note:* `identifier` can be the user's `email`, `phoneNumber`, or username.

- **Success Response (`200 OK`):**
Matches the return payload format of `/auth/register`.

#### `POST /auth/refresh`
Refreshes an expired access token using a valid refresh token.

- **Request Body (`RefreshTokenDto`):**
```json
{
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

- **Success Response (`200 OK`):**
Returns a fresh `{ accessToken, refreshToken, expiresIn }` pair and user metadata.

#### `POST /auth/logout`
Invalidates active session credentials in Redis.

- **Headers:** `Authorization: Bearer <accessToken>`
- **Success Response (`200 OK`):**
```json
{
  "message": "Logged out successfully"
}
```

---

### 3.2 User Profile & Settings Endpoints (`/users`)

#### `GET /users/me`
Retrieves the full private profile of the currently logged-in player.

- **Headers:** `Authorization: Bearer <accessToken>`
- **Success Response (`200 OK`):**
Returns the user profile with `settings` and full `stats` object.

#### `PATCH /users/me`
Updates user profile metadata.

- **Headers:** `Authorization: Bearer <accessToken>`
- **Request Body (`UpdateProfileDto`):**
```json
{
  "displayName": "TrixMaster99",
  "avatarUrl": "https://images.example.com/avatars/custom_99.png"
}
```
- **Success Response (`200 OK`):** Updated user object.

#### `PATCH /users/me/settings`
Updates cosmetic and audio-haptic preferences.

- **Headers:** `Authorization: Bearer <accessToken>`
- **Request Body (`UpdateSettingsDto`):**
```json
{
  "appTheme": "DARK",
  "cardTheme": "LUXURY",
  "tableTheme": "ROYAL_BLUE",
  "soundEnabled": true,
  "musicEnabled": false,
  "vibrationEnabled": true,
  "chatEnabled": true
}
```
*Valid Enums:*
- `appTheme`: `'DARK'`, `'LIGHT'`
- `cardTheme`: `'CLASSIC'`, `'MODERN'`, `'LUXURY'`
- `tableTheme`: `'GREEN_FELT'`, `'ROYAL_BLUE'`, `'BURGUNDY'`

- **Success Response (`200 OK`):** Updated user settings object.

#### `GET /users/:id`
Retrieves public profile and career game stats of any player.

- **Success Response (`200 OK`):**
```json
{
  "id": "usr_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "displayName": "TrixMaster99",
  "avatarUrl": "https://images.example.com/avatars/custom_99.png",
  "level": 14,
  "isVip": true,
  "stats": {
    "gamesPlayed": 142,
    "wins": 94,
    "losses": 48,
    "winRate": 66.2,
    "soloWins": 52,
    "teamWins": 42,
    "totalScore": 12450,
    "trixFirstPlaceCount": 68
  }
}
```

---

### 3.3 Leaderboard Endpoints (`/leaderboard`)

#### `GET /leaderboard/global`
Returns the global ranked leaderboard. Cached in Redis for 60 seconds.

- **Query Parameters:**
  - `limit` *(optional, integer, default: 100, max: 100)*: Number of top players to retrieve.
- **Success Response (`200 OK`):**
```json
[
  {
    "rank": 1,
    "userId": "usr_7a4e61c1-4d33-4a6f-9981-8b2c4519f3a1",
    "displayName": "SultanOfTrix",
    "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Sultan",
    "level": 32,
    "xp": 48900,
    "coins": 182400,
    "isVip": true,
    "gamesPlayed": 412,
    "wins": 298,
    "losses": 114,
    "soloWins": 180,
    "teamWins": 118,
    "totalScore": 54200,
    "winRate": 72.33,
    "totalQueensCaptured": 340,
    "totalHeartsCaptured": 1820,
    "trixFirstPlaceCount": 142
  },
  {
    "rank": 2,
    "userId": "usr_8b2d1109-22a1-4fe1-bc01-11a45700d1e2",
    "displayName": "QueenHunter",
    "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Hunter",
    "level": 28,
    "xp": 36700,
    "coins": 94000,
    "isVip": false,
    "gamesPlayed": 350,
    "wins": 235,
    "losses": 115,
    "soloWins": 140,
    "teamWins": 95,
    "totalScore": 41800,
    "winRate": 67.14,
    "totalQueensCaptured": 512,
    "totalHeartsCaptured": 1490,
    "trixFirstPlaceCount": 110
  }
]
```

#### `GET /leaderboard/friends`
Returns the ranked leaderboard comparing the logged-in user against their added friends.

- **Headers:** `Authorization: Bearer <accessToken>`
- **Success Response (`200 OK`):** Same schema as `/leaderboard/global`, filtered to the user and their friend list.

---

### 3.4 Health & Infrastructure (`/health`)

#### `GET /health`
Infrastructure liveness and readiness probe for load balancers and clients.

- **Success Response (`200 OK`):**
```json
{
  "status": "ok",
  "postgres": "connected",
  "redis": "connected",
  "activeRooms": 8,
  "uptimeSeconds": 86420,
  "memory": {
    "heapUsedMB": "42.15",
    "heapTotalMB": "78.40",
    "rssMB": "112.50"
  },
  "timestamp": "2026-11-26T21:55:00.000Z"
}
```

---

### 3.5 Room Invite Validation & App Association Routes (`/rooms`, `/invite`, `/.well-known`)

#### `GET /rooms/validate/:code` | `GET /rooms/:code/validate` | `GET /rooms/:code` | `GET /invite/:code`
Validates a room ID or 6-character invite code before attempting `join_room`. Never returns a route-level 404 for unknown/expired rooms.

- **Valid Room Response (`200 OK`):**
```json
{
  "exists": true,
  "valid": true,
  "roomId": "529db712-4f32-4781-a6ef-32b4b45ce728",
  "roomCode": "TRX748",
  "name": "Friday Night Trix",
  "status": "WAITING",
  "gameMode": "SOLO",
  "kingdomType": "FREE_MERCY",
  "turnTime": 20,
  "isPrivate": true,
  "requiresPassword": true,
  "allowBots": false,
  "playerCount": 1,
  "maxPlayers": 4,
  "isFull": false,
  "canJoin": true
}
```

- **Unknown / Expired / Finished Room Response (`200 OK`):**
```json
{
  "exists": false,
  "valid": false,
  "roomCode": "UNKNOWN",
  "message": "Room not found or expired"
}
```

#### `GET /.well-known/assetlinks.json` & `GET /.well-known/apple-app-site-association`
App link verification endpoints for Android App Links and iOS Universal Links deep-linking (`/invite/*`, `/rooms/*`).

---

## 4. Socket.IO Client $\rightarrow$ Server Events (Inbound Commands)

All client commands support an optional `actionId` UUID string. If a packet is retransmitted due to network jitter, the backend returns the cached result without re-executing state transitions.

---

### 4.1 `create_room`
Creates a private or public game room.

- **Payload:**
```json
{
  "name": "Friday Night Trix",
  "gameMode": "SOLO",
  "kingdomType": "FREE_MERCY",
  "turnTime": 20,
  "isPrivate": true,
  "password": "secretPassword123",
  "allowBots": true,
  "actionId": "b1e7c980-87a1-4328-912f-68e36495df01"
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "roomId": "room_529db712-4f32-4781-a6ef-32b4b45ce728",
  "roomCode": "TRX-7482",
  "seat": 0
}
```

---

### 4.2 `join_room`
Joins a specific room via `roomId` or 6-character `roomCode`.

- **Payload:**
```json
{
  "roomIdOrCode": "TRX748",
  "password": "secretPassword123"
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "roomId": "529db712-4f32-4781-a6ef-32b4b45ce728",
  "seat": 1,
  "matchStarted": false
}
```

---

### 4.3 `quick_play`
Instant matchmaking. Searches for an existing public room matching `gameMode`, `kingdomType`, `allowBots`, and `turnTime`; if none exists, spawns a new public room with those settings. Supported `turnTime` values are `10`, `20`, `30`, and `40` (defaults to `20`).

- **Payload:**
```json
{
  "gameMode": "SOLO",
  "kingdomType": "FREE_MERCY",
  "allowBots": true,
  "turnTime": 20
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "status": "MATCHED",
  "roomId": "39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "roomCode": "TRX193",
  "turnTime": 20,
  "seat": 2,
  "matchStarted": false
}
```

---

### 4.4 `join_queue`
Enters the ranked competitive matchmaking pool.

- **Payload:**
```json
{
  "gameMode": "TEAM",
  "kingdomType": "FREE_MERCY",
  "actionId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "queueId": "q_77491",
  "status": "QUEUED"
}
```

---

### 4.5 `leave_queue`
Cancels matchmaking search and leaves any `WAITING` lobby without affecting active `IN_PROGRESS` seats.

- **Payload:** `{}` (empty)
- **Acknowledgment Callback (Success):**
```json
{
  "success": true,
  "message": "Queue left successfully"
}
```
- **Acknowledgment Callback (Blocked when already in an active match):**
```json
{
  "success": false,
  "code": "MATCH_IN_PROGRESS",
  "message": "Cannot leave queue while an active match is in progress"
}
```

---

### 4.6 `reconnect_game`
Restores a disconnected player to their active match seat, returning current game state, version, and active turn deadline.

- **Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "guestToken": "<optional_signed_guestToken_for_guest_sessions>"
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "restored": true,
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 0,
  "stateVersion": 14,
  "turnId": 8,
  "roomSequence": 42,
  "deadlineAt": 1795738820000
}
```

---

### 4.7 `select_contract`
Submitted by the Kingdom Owner during `KINGDOM_SELECTION` (15s window).

- **Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "contract": "QUEENS",
  "actionId": "d4e5f6a7-b8c9-0123-def1-234567890123"
}
```
*Note:* In `CRAZY_COMPLEX` mode, send array `contracts: ["QUEENS", "KING_OF_HEARTS", "DIAMONDS", "HANDS"]`. In `FREE_MERCY` mode, pass single string `contract`.

- **Acknowledgment Callback:**
```json
{
  "success": true,
  "phase": "DOUBLING_PHASE",
  "version": 15,
  "actionId": "d4e5f6a7-b8c9-0123-def1-234567890123",
  "roomSequence": 43
}
```

---

### 4.8 `declare_double`
Submitted during `DOUBLING_PHASE` (8s window) by any player holding an eligible Queen or the King of Hearts.

- **Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "cardId": "HEARTS_K",
  "actionId": "e5f6a7b8-c9d0-1234-ef12-345678901234"
}
```
*Note:* The client may provide either `cardId: "HEARTS_K"` or `card: { suit: "HEARTS", rank: "K", power: 13 }`.

- **Acknowledgment Callback:**
```json
{
  "success": true,
  "version": 16,
  "actionId": "e5f6a7b8-c9d0-1234-ef12-345678901234",
  "roomSequence": 44
}
```

---

### 4.9 `play_card`
Submitted by the active player during `TRICK_PLAY` or `TRIX_PLAY` (20s turn window).

- **Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "card": {
    "id": "HEARTS_A",
    "suit": "HEARTS",
    "rank": "A",
    "power": 14
  },
  "turnId": 8,
  "clientVersion": 16,
  "actionId": "f6a7b8c9-d0e1-2345-f123-456789012345"
}
```
- **Acknowledgment Callback (Normal Trick Turn):**
```json
{
  "success": true,
  "card": { "id": "HEARTS_A", "suit": "HEARTS", "rank": "A", "power": 14 },
  "actionId": "f6a7b8c9-d0e1-2345-f123-456789012345",
  "roomSequence": 45,
  "version": 17,
  "turnId": 9,
  "result": {
    "trickCompleted": false
  }
}
```
- **Acknowledgment Callback (Trick Completed):**
```json
{
  "success": true,
  "card": { "id": "HEARTS_A", "suit": "HEARTS", "rank": "A", "power": 14 },
  "actionId": "f6a7b8c9-d0e1-2345-f123-456789012345",
  "roomSequence": 46,
  "version": 18,
  "turnId": 9,
  "result": {
    "trickCompleted": true,
    "trickWinner": 0,
    "trickCards": [
      { "seat": 1, "card": { "id": "HEARTS_7", "suit": "HEARTS", "rank": "7", "power": 7 } },
      { "seat": 2, "card": { "id": "HEARTS_10", "suit": "HEARTS", "rank": "10", "power": 10 } },
      { "seat": 3, "card": { "id": "HEARTS_K", "suit": "HEARTS", "rank": "K", "power": 13 } },
      { "seat": 0, "card": { "id": "HEARTS_A", "suit": "HEARTS", "rank": "A", "power": 14 } }
    ]
  }
}
```

---

### 4.10 `pass_trix`
Submitted during `TRIX_PLAY` when a player has no valid card to build or open on any Trix column.

- **Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "turnId": 12,
  "clientVersion": 22,
  "actionId": "a7b8c9d0-e1f2-3456-1234-567890123456"
}
```
- **Acknowledgment Callback:**
```json
{
  "success": true,
  "turnId": 13,
  "version": 23,
  "actionId": "a7b8c9d0-e1f2-3456-1234-567890123456",
  "roomSequence": 52
}
```
*Rejection Note:* If the player holds at least one legal card to play, the server rejects with `{ "success": false, "message": "Cannot pass when legal plays are available" }`.

---

## 5. Socket.IO Server $\rightarrow$ Client Events (Outbound Broadcasts)

Every outbound server event includes a monotonically increasing `roomSequence` integer. Discard any arriving packet if `packet.roomSequence < currentLocalRoomSequence`.

---

### 5.1 `player_joined`
Emitted to the room whenever a human or bot occupies a seat.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "player": {
    "seatIndex": 1,
    "userId": "usr_bot_019283",
    "displayName": "Layla",
    "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Layla",
    "isBot": false,
    "level": 12,
    "isVip": false
  },
  "roomSequence": 3
}
```
*Anti-Cheat Rule:* `isBot` is disguised as `false` in all client broadcasts.

---

### 5.2 `player_left`
Emitted when a player leaves or disconnects permanently.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seatIndex": 3,
  "userId": "usr_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "reason": "DISCONNECTED",
  "roomSequence": 8
}
```

---

### 5.3 `room_updated`
Emitted whenever the lobby roster or room settings change.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "status": "WAITING",
  "kingdomType": "FREE_MERCY",
  "gameMode": "SOLO",
  "seats": [
    { "seat": 0, "userId": "usr_me", "displayName": "AcePlayer", "isReady": true, "isConnected": true },
    { "seat": 1, "userId": "usr_bot_1", "displayName": "Layla", "isReady": true, "isConnected": true },
    { "seat": 2, "userId": "usr_bot_2", "displayName": "Tariq", "isReady": true, "isConnected": true },
    { "seat": 3, "userId": null, "displayName": null, "isReady": false, "isConnected": false }
  ],
  "roomSequence": 9
}
```

---

### 5.4 `match_started`
Emitted when all 4 seats are filled and cards are dealt.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "dealerSeat": 3,
  "kingdomOwnerSeat": 1,
  "kingdomIndex": 1,
  "roomSequence": 10
}
```
*Note:* The player who was dealt the $7\heartsuit$ is assigned as `kingdomOwnerSeat`.

---

### 5.5 `game_state` (Masked Anti-Cheat Player View)
Emitted individually to each socket seat. Opponents' hidden hands are completely scrubbed from the payload.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "gamePhase": "TRICK_PLAY",
  "currentPhase": "TRICK_PLAY",
  "kingdomIndex": 1,
  "kingdomOwnerSeat": 1,
  "currentTurnSeat": 0,
  "activeContracts": ["QUEENS"],
  "consumedContracts": ["DIAMONDS"],
  "kingdomType": "FREE_MERCY",
  "gameMode": "SOLO",
  "turnTimeLimit": 20,
  "mySeat": 0,
  "myHand": [
    { "id": "HEARTS_A", "suit": "HEARTS", "rank": "A", "power": 14 },
    { "id": "HEARTS_7", "suit": "HEARTS", "rank": "7", "power": 7 },
    { "id": "SPADES_Q", "suit": "SPADES", "rank": "Q", "power": 12, "isDoubled": true },
    { "id": "CLUBS_2", "suit": "CLUBS", "rank": "2", "power": 2 }
  ],
  "opponents": [
    {
      "seat": 1,
      "remainingCardCount": 4,
      "isConnected": true,
      "isDoublingAnnounced": false,
      "isBot": false,
      "displayName": "Layla",
      "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Layla",
      "level": 12,
      "coins": 3100
    },
    {
      "seat": 2,
      "remainingCardCount": 4,
      "isConnected": true,
      "isDoublingAnnounced": true,
      "isBot": false,
      "displayName": "Tariq",
      "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Tariq",
      "level": 9,
      "coins": 1800
    },
    {
      "seat": 3,
      "remainingCardCount": 4,
      "isConnected": true,
      "isDoublingAnnounced": false,
      "isBot": false,
      "displayName": "Zaid",
      "avatarUrl": "https://api.dicebear.com/7.x/bottts/png?seed=Zaid",
      "level": 15,
      "coins": 4500
    }
  ],
  "doubledCardsOnTable": [
    {
      "card": { "id": "SPADES_Q", "suit": "SPADES", "rank": "Q", "power": 12, "isDoubled": true },
      "declaredBySeat": 2
    }
  ],
  "currentTrick": [
    { "seat": 1, "card": { "id": "HEARTS_8", "suit": "HEARTS", "rank": "8", "power": 8 } }
  ],
  "trickHistory": [
    {
      "winnerSeat": 1,
      "cards": [
        { "seat": 1, "card": { "id": "CLUBS_Q", "suit": "CLUBS", "rank": "Q", "power": 12 } }
      ]
    }
  ],
  "capturedSummaryBySeat": {
    "0": { "tricksWon": 0, "capturedQueens": [], "hasKingOfHearts": false, "diamondsCount": 0, "capturedPenaltyCards": [] },
    "1": { "tricksWon": 1, "capturedQueens": [{ "id": "CLUBS_Q", "suit": "CLUBS", "rank": "Q", "power": 12 }], "hasKingOfHearts": false, "diamondsCount": 0, "capturedPenaltyCards": [{ "id": "CLUBS_Q", "suit": "CLUBS", "rank": "Q", "power": 12 }] },
    "2": { "tricksWon": 0, "capturedQueens": [], "hasKingOfHearts": false, "diamondsCount": 0, "capturedPenaltyCards": [] },
    "3": { "tricksWon": 0, "capturedQueens": [], "hasKingOfHearts": false, "diamondsCount": 0, "capturedPenaltyCards": [] }
  },
  "trixColumns": {
    "HEARTS": { "isOpen": false, "minRank": null, "maxRank": null, "cards": [] },
    "DIAMONDS": { "isOpen": false, "minRank": null, "maxRank": null, "cards": [] },
    "CLUBS": { "isOpen": false, "minRank": null, "maxRank": null, "cards": [] },
    "SPADES": { "isOpen": false, "minRank": null, "maxRank": null, "cards": [] }
  },
  "scores": {
    "totalScores": { "0": 0, "1": -50, "2": 25, "3": 0 },
    "roundScores": [
      { "0": 0, "1": -50, "2": 25, "3": 0 }
    ]
  },
  "lastTrickWinner": 1,
  "isDoublingPhase": false,
  "canDoubleCards": [],
  "turnId": 14,
  "stateVersion": 29,
  "turnDeadlineTimestamp": 1795738820000,
  "deadlineAt": 1795738820000,
  "serverTime": 1795738800000,
  "roomSequence": 48
}
```

---

### 5.6 `timer_tick`
Emitted every 1.0 second during active turn windows (`KINGDOM_SELECTION`, `DOUBLING_PHASE`, `TRICK_PLAY`, `TRIX_PLAY`).

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "phase": "TRICK_PLAY",
  "currentPhase": "TRICK_PLAY",
  "seat": 0,
  "currentTurnSeat": 0,
  "remainingSeconds": 14,
  "totalSeconds": 20,
  "deadlineTimestamp": 1795738820000,
  "deadlineAt": 1795738820000,
  "serverTime": 1795738806000,
  "turnId": 14,
  "stateVersion": 29,
  "roomSequence": 49
}
```

---

### 5.7 `contract_selected` & `doubling_phase_started`
- `contract_selected` notifies the room of the chosen contract:
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "kingdomOwnerSeat": 1,
  "contract": "QUEENS",
  "isDoublingPhase": true,
  "doublingDeadlineTimestamp": 1795738758000,
  "roomSequence": 18
}
```
- If the selected contract contains eligible cards to double ($Q\spadesuit, Q\heartsuit, Q\diamondsuit, Q\clubsuit$ or $K\heartsuit$), the server immediately triggers `doubling_phase_started`:
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "durationSeconds": 8,
  "deadlineTimestamp": 1795738758000,
  "deadlineAt": 1795738758000,
  "activeContracts": ["QUEENS"],
  "turnId": 2,
  "stateVersion": 4,
  "roomSequence": 19
}
```

---

### 5.8 `card_doubled`
Emitted in real-time when any seat doubles a card during the 8s doubling window.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 2,
  "cardId": "SPADES_Q",
  "card": {
    "id": "SPADES_Q",
    "suit": "SPADES",
    "rank": "Q",
    "power": 12,
    "isDoubled": true
  },
  "turnId": 2,
  "stateVersion": 5,
  "roomSequence": 20
}
```

---

### 5.9 `call_off_triggered` & `contract_called_off`
Emitted if a player's dealt hand satisfies a mandatory contract Call-Off condition. The server automatically calls off the contract and prompts the Kingdom Owner for a re-selection. Both event names are emitted simultaneously for backwards compatibility.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "reason": "KING_OF_HEARTS_SOLITARY",
  "affectedSeat": 3,
  "turnId": 3,
  "stateVersion": 6,
  "roomSequence": 21
}
```
*Call-Off Reasons:*
- `'KING_OF_HEARTS_SOLITARY'` ($K\heartsuit$ with 0 other Hearts)
- `'KING_OF_HEARTS_WITH_ACE_ONLY'` ($K\heartsuit$ and $A\heartsuit$ with 0 other Hearts)
- `'TRIX_FOUR_TWOS'` (All 4 Twos held by one seat in Trix contract)
- `'TRIX_THREE_TWOS_AND_THREE'` (3 Twos and the corresponding Three held by one seat in Trix)

---

### 5.10 `trick_completed`
Emitted immediately when the 4th card of a trick is played.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "trickWinnerSeat": 0,
  "winnerSeat": 0,
  "nextTurnSeat": 0,
  "trickCards": [
    { "seat": 1, "card": { "id": "HEARTS_7", "suit": "HEARTS", "rank": "7", "power": 7 } },
    { "seat": 2, "card": { "id": "HEARTS_10", "suit": "HEARTS", "rank": "10", "power": 10 } },
    { "seat": 3, "card": { "id": "HEARTS_K", "suit": "HEARTS", "rank": "K", "power": 13 } },
    { "seat": 0, "card": { "id": "HEARTS_A", "suit": "HEARTS", "rank": "A", "power": 14 } }
  ],
  "roundScores": { "0": -75, "1": 0, "2": 0, "3": 0 },
  "displayDurationMs": 1500,
  "turnId": 8,
  "stateVersion": 19,
  "roomSequence": 38
}
```
*Client Directive:* Keep the 4 cards on the felt table for `1500ms`. The backend automatically advances to the next trick after 1.5 seconds.

---

### 5.11 `one_card_alert` & `one_card_announcement`
Emitted during `TRIX_PLAY` whenever any player places a card leaving exactly 1 card in their hand. Both events are emitted simultaneously.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 2,
  "remainingCards": 1,
  "turnId": 24,
  "stateVersion": 45,
  "roomSequence": 72
}
```
*Frontend Action:* Trigger an alert sound effect and display a warning banner (e.g., *"Tariq has 1 card remaining!"*).

---

### 5.12 `auto_played`, `player_passed` & `auto_passed`
Emitted when a turn timeout auto-plays/auto-passes, or when a player manually emits `pass_trix` with zero legal moves in `TRIX_PLAY`.

- **`auto_played` (Trick or Trix timeout auto-play):**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 1,
  "card": { "id": "CLUBS_2", "suit": "CLUBS", "rank": "2", "power": 2 },
  "phase": "TRICK_PLAY",
  "turnId": 11,
  "stateVersion": 25,
  "roomSequence": 54
}
```

- **`player_passed` (Manual Trix pass):**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 3,
  "isAutoPass": false,
  "turnId": 16,
  "stateVersion": 31,
  "roomSequence": 60
}
```

- **`auto_passed` (Timeout Trix pass):**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "seat": 3,
  "isAutoPass": true,
  "turnId": 16,
  "stateVersion": 31,
  "roomSequence": 60
}
```

---

### 5.13 `contract_ended` & `game_over`
- **`contract_ended`** is emitted when all 13 tricks or all Trix cards are resolved:
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "roundScores": { "0": -50, "1": -25, "2": 25, "3": -25 },
  "totalScores": { "0": -120, "1": 150, "2": 80, "3": -110 },
  "nextPhase": "KINGDOM_SELECTION",
  "turnId": 32,
  "stateVersion": 65,
  "roomSequence": 112
}
```

- **`game_over`** is emitted when all 4 kingdoms (20 contracts total in Free Mercy) finish:
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "finalScores": { "0": 180, "1": 340, "2": -95, "3": 110 },
  "rankings": [
    { "seat": 1, "score": 340, "rank": 1 },
    { "seat": 0, "score": 180, "rank": 2 },
    { "seat": 3, "score": 110, "rank": 3 },
    { "seat": 2, "score": -95, "rank": 4 }
  ],
  "teamScores": { "team1": 85, "team2": 450 },
  "winnerSeats": [1, 3],
  "isTie": false,
  "turnId": 128,
  "stateVersion": 256,
  "roomSequence": 418
}
```
*(In `TEAM` mode, `team1` is Seats `0 + 2` and `team2` is Seats `1 + 3`. On an exact team tie `team1 == team2` or solo tie, all tied seats appear in `winnerSeats` with `isTie: true` and share winning match persistence.)*

---

## 6. Enums, Constants & Card Notation Reference

### 6.1 Card Data Structure
Cards are represented as structured objects with standard French suits and ranks:

```typescript
export type Suit = 'HEARTS' | 'DIAMONDS' | 'CLUBS' | 'SPADES';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  id: string;             // Format: `${suit}_${rank}`, e.g. "HEARTS_K"
  suit: Suit;
  rank: Rank;
  power: number;          // 2 = 2, ..., 10 = 10, J = 11, Q = 12, K = 13, A = 14
  isDoubled?: boolean;    // true if doubled during DOUBLING_PHASE
  doubledBySeat?: number; // Seat index that declared the double
}
```

---

### 6.2 Scoring Matrix, Doubling Multipliers & Sweep Rules

| Contract | Base Points | Doubled Penalty (Taker) | Doubler Bonus | Backfire (Doubler takes own card) |
| :--- | :--- | :--- | :--- | :--- |
| **Queens** | $-25$ per Queen | $-50$ | $+25$ to declarer | $-50$ to declarer (No bonus!) |
| **King of Hearts** | $-75$ | $-150$ | $+75$ to declarer | $-150$ to declarer (No bonus!) |
| **Diamonds** | $-10$ per Diamond | N/A | N/A | **Sweep Rule:** If 1 seat takes all 13 diamonds, score = $+130$ (instead of $-130$). |
| **Hands (Tricks)** | $-15$ per trick | N/A | N/A | 13 tricks total = $-195$ points |
| **Trix (Solo)** | 1st: $+200$<br>2nd: $+150$<br>3rd: $+100$<br>4th: $+50$ | N/A | N/A | Order determined as players empty hands |
| **Trix (Team)** | Combined pair points | N/A | N/A | Seats $(0, 2)$ vs Seats $(1, 3)$ |

---

### 6.3 Trix Layout & Column State
The Trix layout consists of 4 columns, one for each suit:

```typescript
export interface TrixColumn {
  isOpen: boolean;      // true once the Jack (J, power 11) is placed
  minRank: number | null; // Lowest power placed (descending toward 2)
  maxRank: number | null; // Highest power placed (ascending toward A)
  cards: Card[];        // Cards currently placed in this column
}

export type TrixColumns = Record<Suit, TrixColumn>;
```

#### Legal Trix Card Plays:
1. **Opening a Column:** Any Jack ($J$, power 11) can be placed on an un-opened column.
2. **Extending Down:** A card whose power is exactly `minRank - 1` in that suit.
3. **Extending Up:** A card whose power is exactly `maxRank + 1` in that suit.
4. **Passing:** Permitted **ONLY** if the player holds zero cards that satisfy rules 1, 2, or 3.

---

### 6.4 Call-Off Validation Rules
When the Kingdom Owner chooses a contract, the backend validates all 4 dealt hands before entering `DOUBLING_PHASE` or `TRICK_PLAY`:

1. **King of Hearts Solitary:** Player holds $K\heartsuit$ with 0 other Hearts cards.
2. **King of Hearts with Ace Only:** Player holds $K\heartsuit$ and $A\heartsuit$ with 0 other Hearts cards.
3. **Trix Four Twos:** One player holds all four 2s ($2\heartsuit, 2\diamondsuit, 2\clubsuit, 2\spadesuit$) in Trix contract.
4. **Trix Three Twos & Corresponding Three:** One player holds three 2s and the 3 of the missing 2's suit in Trix contract.

When triggered, the contract is canceled, `call_off_triggered` is broadcast, and the Kingdom Owner picks a new contract.

---

## 7. Frontend Implementation & State Synchronization Guidelines

### 7.1 Authoritative Seat Perspective Rotation Formula
The server identifies players by absolute seats `0, 1, 2, 3`. The Flutter client must always display the local player at the **Bottom** of the screen.

```dart
/// Maps an absolute server seat index (0..3) to a local relative UI position (0..3).
/// Output:
/// 0 = Bottom (Local Player)
/// 1 = Right
/// 2 = Top
/// 3 = Left
int getRelativeSeatPosition(int absoluteSeat, int mySeat) {
  return (absoluteSeat - mySeat + 4) % 4;
}

/// Converts relative UI position back to absolute seat index when dispatching actions.
int getAbsoluteSeat(int relativePosition, int mySeat) {
  return (relativePosition + mySeat) % 4;
}
```

#### Turn Indicator Evaluation:
```dart
// CORRECT highlight evaluation:
final bool isMyTurn = gameState.currentTurnSeat == gameState.mySeat;

// Avatar border highlight check for any seat index:
bool isSeatActive(int absoluteSeat) {
  return gameState.currentTurnSeat == absoluteSeat;
}
```

---

### 7.2 Monotonic Packet Ordering (`roomSequence`)
Network latency can cause older packets to arrive after newer state updates. Guard your store with `roomSequence`:

```dart
class GameStateNotifier extends StateNotifier<SanitizedPlayerGameState?> {
  int _lastRoomSequence = -1;

  void onGameStateReceived(Map<String, dynamic> json) {
    final int sequence = json['roomSequence'] ?? 0;
    if (sequence < _lastRoomSequence) {
      // Stale packet dropped
      return;
    }
    _lastRoomSequence = sequence;
    state = SanitizedPlayerGameState.fromJson(json);
  }
}
```

---

### 7.3 Zero-Drift Timer Synchronization (`deadlineAt`, `serverTime`)
Never rely on a simple local countdown that subtracts 1 every second without reference to the server epoch deadline.

```dart
class AuthoritativeTurnTimer {
  Timer? _ticker;
  int remainingSeconds = 0;

  void syncTimer({
    required int deadlineAt,
    required int serverTime,
  }) {
    _ticker?.cancel();

    final int clientEpochNow = DateTime.now().millisecondsSinceEpoch;
    final int clockSkew = serverTime - clientEpochNow; // Offset between client and server

    _ticker = Timer.periodic(const Duration(milliseconds: 200), (timer) {
      final int currentEstimatedServerTime = DateTime.now().millisecondsSinceEpoch + clockSkew;
      final int msRemaining = deadlineAt - currentEstimatedServerTime;

      if (msRemaining <= 0) {
        remainingSeconds = 0;
        timer.cancel();
      } else {
        remainingSeconds = (msRemaining / 1000).ceil();
      }
      // Notify UI listeners
    });
  }

  void cancel() => _ticker?.cancel();
}
```

---

### 7.4 Action Idempotency & Lock Handling
Generate a UUID `actionId` for every tap. If the client does not receive an immediate response due to network drop, retry with the same `actionId`:

```dart
import 'package:uuid/uuid.dart';

Future<void> submitCardPlay(Card card) async {
  if (isActionPending) return;
  isActionPending = true;

  final String actionId = const Uuid().v4();
  
  socket.emitWithAck('play_card', {
    'roomId': currentRoomId,
    'card': card.toJson(),
    'turnId': currentTurnId,
    'actionId': actionId,
  }, ack: (response) {
    isActionPending = false;
    if (response['success'] == false) {
      showErrorToast(response['message'] ?? 'Illegal Move');
    }
  });
}
```

---

### 7.5 Bot Disguise & Transparency
The backend sets `isBot: false` on all opponents in `game_state` and `player_joined`. Treat all seats uniformly in the UI:
- Render identical avatar card frames.
- Render identical badge styles.
- Do not add "(BOT)" labels.

---

### 7.6 Turn Gate & Card Interaction Safety
Disable card taps in the Flutter hand widget whenever any of the following conditions are true:
1. `currentPhase != 'TRICK_PLAY'` and `currentPhase != 'TRIX_PLAY'`
2. `currentTurnSeat != mySeat`
3. A trick has just completed and the table is in the 1.5s display hold (`displayDurationMs`)
4. An action request is currently awaiting an acknowledgment callback

---

## 8. Complete Error Code & Rejection Matrix

When a command fails, the server acknowledgment returns `{ "success": false, "code": "...", "message": "..." }`.

| Error Code | HTTP / WS Origin | Cause | Client Action |
| :--- | :--- | :--- | :--- |
| `UNAUTHORIZED` | Socket Handshake | Invalid/expired JWT token during connection | Clear stored token and redirect to login |
| `ROOM_NOT_FOUND` | `join_room`, `reconnect_game` | Invalid room ID or room destroyed | Return to lobby; prompt user to create or find room |
| `ROOM_FULL` | `join_room` | Room already contains 4 players | Show dialog: *"Room is full (4/4 players)"* |
| `MATCH_IN_PROGRESS` | `join_room`, `leave_queue` | Room is active (`IN_PROGRESS`); cannot join as new player or drop active seat via `leave_queue` | Keep active match state intact or return to table |
| `INVALID_PASSWORD` | `join_room` | Password does not match private room hash | Prompt user to re-enter room password |
| `UNAUTHORIZED_ROOM` | Inbound game commands | Socket is not registered to this room or seat | Emit `reconnect_game` or return to lobby |
| `NOT_YOUR_TURN` | `play_card`, `pass_trix` | Player submitted move out of turn or with stale `turnId` | Suppress action; wait for `game_state` or `timer_tick` |
| `ACTION_IN_PROGRESS` | `play_card` | Previous card play is still resolving | Drop duplicate tap; await socket acknowledgment |
| `INVALID_PLAY` | `play_card` | Card violates Trix rules (not in hand, didn't follow suit, unbroken Diamonds in Free Mercy, invalid Trix column card) | Shake card animation; show toast with `message` |
| `CANNOT_PASS` | `pass_trix` | Player attempted to pass while holding valid playable card | Keep pass button disabled; highlight playable cards |
| `NOT_KINGDOM_OWNER` | `select_contract` | Non-owner attempted to select contract | Hide contract selector UI for non-owner seats |
| `CONTRACT_ALREADY_USED` | `select_contract` | Contract was already played in this kingdom | Disable used contract buttons in kingdom wheel |
| `DOUBLING_EXPIRED` | `declare_double` | Double declaration submitted after 8s window | Dismiss doubling modal |
| `INVALID_DOUBLE_CARD` | `declare_double` | Card is not a Queen or King of Hearts | Only enable double buttons for eligible cards |

---

## 9. Appendix: Minimal Flutter State Model Snippet

```dart
class SanitizedPlayerGameState {
  final String roomId;
  final String gamePhase;
  final int kingdomIndex;
  final int kingdomOwnerSeat;
  final int currentTurnSeat;
  final List<String> activeContracts;
  final String kingdomType;
  final String gameMode;
  final int mySeat;
  final List<CardModel> myHand;
  final List<OpponentModel> opponents;
  final List<DoubledCardModel> doubledCardsOnTable;
  final List<TrickCardModel> currentTrick;
  final Map<String, TrixColumnModel> trixColumns;
  final Map<int, int> totalScores;
  final int? lastTrickWinner;
  final bool isDoublingPhase;
  final List<CardModel> canDoubleCards;
  final int turnId;
  final int stateVersion;
  final int? deadlineAt;
  final int roomSequence;

  SanitizedPlayerGameState({
    required this.roomId,
    required this.gamePhase,
    required this.kingdomIndex,
    required this.kingdomOwnerSeat,
    required this.currentTurnSeat,
    required this.activeContracts,
    required this.kingdomType,
    required this.gameMode,
    required this.mySeat,
    required this.myHand,
    required this.opponents,
    required this.doubledCardsOnTable,
    required this.currentTrick,
    required this.trixColumns,
    required this.totalScores,
    this.lastTrickWinner,
    required this.isDoublingPhase,
    required this.canDoubleCards,
    required this.turnId,
    required this.stateVersion,
    this.deadlineAt,
    required this.roomSequence,
  });

  factory SanitizedPlayerGameState.fromJson(Map<String, dynamic> json) {
    return SanitizedPlayerGameState(
      roomId: json['roomId'] as String,
      gamePhase: (json['currentPhase'] ?? json['gamePhase']) as String,
      kingdomIndex: json['kingdomIndex'] as int? ?? 1,
      kingdomOwnerSeat: json['kingdomOwnerSeat'] as int? ?? 0,
      currentTurnSeat: json['currentTurnSeat'] as int? ?? 0,
      activeContracts: (json['activeContracts'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          [],
      kingdomType: json['kingdomType'] as String? ?? 'FREE_MERCY',
      gameMode: json['gameMode'] as String? ?? 'SOLO',
      mySeat: json['mySeat'] as int? ?? 0,
      myHand: (json['myHand'] as List<dynamic>?)
              ?.map((e) => CardModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      opponents: (json['opponents'] as List<dynamic>?)
              ?.map((e) => OpponentModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      doubledCardsOnTable: (json['doubledCardsOnTable'] as List<dynamic>?)
              ?.map((e) => DoubledCardModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      currentTrick: (json['currentTrick'] as List<dynamic>?)
              ?.map((e) => TrickCardModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      trixColumns: (json['trixColumns'] as Map<String, dynamic>?)?.map(
            (k, v) => MapEntry(k, TrixColumnModel.fromJson(v as Map<String, dynamic>)),
          ) ??
          {},
      totalScores: (json['scores']?['totalScores'] as Map<String, dynamic>?)?.map(
            (k, v) => MapEntry(int.parse(k), v as int),
          ) ??
          {},
      lastTrickWinner: json['lastTrickWinner'] as int?,
      isDoublingPhase: json['isDoublingPhase'] as bool? ?? false,
      canDoubleCards: (json['canDoubleCards'] as List<dynamic>?)
              ?.map((e) => CardModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      turnId: json['turnId'] as int? ?? 1,
      stateVersion: json['stateVersion'] as int? ?? 1,
      deadlineAt: json['deadlineAt'] as int? ?? json['turnDeadlineTimestamp'] as int?,
      roomSequence: json['roomSequence'] as int? ?? 0,
    );
  }
}
```

