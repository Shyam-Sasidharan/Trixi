# TRIXI — Scoring, Wins, Coins & Leaderboard Complete Guide (User-Friendly + Technical API Reference)

**Target Audience:** Product Owners, QA Testers, Frontend Engineers, and AI Coding Agents  
**Backend Source Reference:** `src/game-engine/scoring-engine.ts`, `src/game-engine/trix-engine.ts`, `src/game-room/game.gateway.ts`, `src/game-room/services/game-room.service.ts`, `src/leaderboard/*`, `src/users/*`  
**Date:** December 18, 2026  

---

## Part 1: Simple Plain-Language Explanation (How Scoring Works for Everyone)

If you just want to understand **what changes when, and why**, here is the big picture without technical jargon:

### 1.1 Three Different Types of "Points" in TRIXI
1. **In-Game Table Score (Match Score)** — *e.g. `-25`, `-75`, `+200`*
   - This is your score **inside the current match** (shown next to your avatar and in the Score Sheet).
   - It resets to `0` every time you start a brand-new match.
   - **When it updates:** At the end of **every contract** (after all 13 tricks finish, or right when $K\heartsuit$ is caught in solo King of Hearts, or when Trix finishes). It does **not** change card-by-card in the middle of a 13-trick round.
2. **Career Stats & Wins (`Wins`, `Losses`, `Games Played`, `Total Score`)** — *Shown on Profile & Leaderboard*
   - These are your **all-time permanent stats**.
   - **When they update:** **ONLY when an entire 4-Kingdom match finishes completely (`GAME_OVER`)** — i.e. all 4 players have finished their kingdoms (all 20 contracts in Free Mercy, or all 8 rounds in Crazy Complex).
   - Leaving a match early, closing the app mid-game, or playing only 1 round does **not** add a Win or Loss.
3. **Coins & XP (`Level`)** — *Shown in your Header / Profile*
   - **When they update:** Also **ONLY at the end of a full 4-Kingdom match (`GAME_OVER`)** for logged-in accounts:
     - **Match Winner:** `+120` Coins and `+50` XP
     - **Other Players:** `-80` Coins and `+50` XP
   - **Guest players** (not logged in) can play matches, but their Wins, Total Score, Coins, and XP are **never saved** permanently.

### 1.2 Why Does the Leaderboard Show `0` Wins? (Common Reasons)
If a player finished playing and still sees `0` Wins on the Leaderboard screen:
1. **The match didn't reach the end of all 4 Kingdoms:** A single contract or 1 Kingdom isn't a finished match—you must reach the `Game Over` screen after Kingdom 4.
2. **Playing as a Guest:** Only registered, logged-in users have database records.
3. **Calling the wrong API or reading the wrong JSON field:**
   - The correct endpoint is **`GET /leaderboard/global`**, where `wins` is at the top level (`item.wins`).
   - An older endpoint **`GET /users/leaderboard`** puts `wins` inside `item.stats.wins` — if the app calls the old endpoint and looks for `item.wins`, it gets `null` and shows `0`.
4. **Known Backend Caveat with Bot/Guest Matches (See Part 5):** Currently, when a match ends with AI bots or guest IDs at the table, the backend's `saveMatchHistory` database query tries to insert all 4 seats into `MatchParticipant` (which requires real `User` table foreign keys), causing the database write to fail and skip incrementing `wins`, `totalScore`, `coins`, and `xp`. *(See Part 5 for exact details.)*

---

## Part 2: Real-Time Socket.IO Events (In-Game Scoring)

The backend is **100% server-authoritative**. The frontend **never calculates or submits scores** — it only listens to Socket.IO events from the server and displays what the server sends.

### 2.1 Event Timeline Inside a Match

```text
Play Cards (TRICK_PLAY)
   │
   ├─► 4th card played ──► server emits `trick_completed`
   │                       (Shows 4 cards for 1.5s; scores do NOT change yet mid-round)
   │
   ├─► 13th trick clears (or solo K♥ captured, or 3rd player finishes Trix)
   │       │
   │       ├──► Server calculates contract points (`ScoringEngine`)
   │       ├──► Updates `state.scores` and `state.roundScores`
   │       ├──► Emits `contract_ended` (with `roundScores` + new `totalScores`)
   │       └──► Emits `game_state` (with updated `scores.totalScores` & `scores.roundScores`)
   │
   └─► After 4th Kingdom's last contract completes:
           ├──► Emits `contract_ended`
           ├──► Emits `game_over` (with `finalScores`)
           └──► Saves match to PostgreSQL & clears Redis `leaderboard:global` cache
```

---

### 2.2 Exact Socket Event Payloads

#### A. `contract_ended` *(Primary event when match scores increase/decrease)*
Emitted whenever a contract finishes (end of 13 tricks, early capture of solo $K\heartsuit$, or end of Trix).

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "roundScores": {
    "0": 25,
    "1": -50,
    "2": 0,
    "3": -25
  },
  "totalScores": {
    "0": 125,
    "1": -110,
    "2": 80,
    "3": -95
  },
  "finishingOrder": [0, 2, 1, 3],
  "nextPhase": "KINGDOM_SELECTION",
  "turnId": 32,
  "stateVersion": 65,
  "roomSequence": 112
}
```

- **`roundScores`**: Points **won or lost in this contract only** (`seat -> delta`).
- **`totalScores`**: New **cumulative match score** for each seat (`0..3`).
- **`finishingOrder`** *(Trix only)*: Seat indices from 1st place (`+200`) to 4th place (`+50`).
- **`nextPhase`**: Usually `"KINGDOM_SELECTION"` (for next round/kingdom) or `"GAME_OVER"` (match finished).

#### B. `game_state` *(Full Snapshot Carrying Current Match Scores)*
Emitted right after `contract_ended` (when moving to next round/kingdom or `GAME_OVER`), on every move, and on `reconnect_game`.

```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "currentPhase": "KINGDOM_SELECTION",
  "kingdomIndex": 2,
  "kingdomOwnerSeat": 3,
  "mySeat": 0,
  "scores": {
    "totalScores": {
      "0": 125,
      "1": -110,
      "2": 80,
      "3": -95
    },
    "roundScores": [
      { "0": 100, "1": -60, "2": 80, "3": -70 },
      { "0": 25, "1": -50, "2": 0, "3": -25 }
    ]
  },
  "roomSequence": 113
}
```

- **`scores.totalScores`**: Cumulative score for each seat (`"0"`..`"3"`).
- **`scores.roundScores`**: History array of every completed contract's score breakdown (used for the Score Sheet Modal).

#### C. `game_over` *(Emitted When All 4 Kingdoms Finish)*
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "finalScores": {
    "0": 340,
    "1": 180,
    "2": 110,
    "3": -95
  },
  "turnId": 128,
  "stateVersion": 256,
  "roomSequence": 418
}
```

- Immediately triggers asynchronous `saveMatchHistory` on the backend to persist `MatchHistory`, `User.xp`, `User.coins`, `UserStats.gamesPlayed/wins/losses/totalScore`, and clear Redis leaderboard cache.

#### D. `trick_completed` *(Note on Mid-Round Tricks)*
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "trickCards": [...],
  "trickWinnerSeat": 0,
  "winnerSeat": 0,
  "nextTurnSeat": 0,
  "roundScores": { "0": 125, "1": -110, "2": 80, "3": -95 },
  "displayDurationMs": 1500
}
```
- **Important:** `trick_completed` sends `roundScores: room.engine.getState().scores`, which is the cumulative score **before** the current negative contract is finalized. Per-trick mid-round deltas are not applied until the contract ends.

---

### 2.3 Official Point Calculation Rules (`ScoringEngine`)

| Contract | Points Breakdown |
|---|---|
| **Queens (`QUEENS`)** | `-25` per Queen captured.<br>**Doubled (`x2`):** Collector gets `-50`, Doubler gets `+25`.<br>**Backfire (Doubler takes own doubled Queen on opponent's lead):** Doubler gets `-50`, Trick Leader gets `+25`. |
| **King of Hearts (`KING_OF_HEARTS`)** | `-75` to capturer. *(When played solo, deal ends immediately upon capture.)*<br>**Doubled (`x2`):** Collector gets `-150`, Doubler gets `+75`.<br>**Backfire:** Doubler gets `-150`, Trick Leader gets `+75`. |
| **Diamonds (`DIAMONDS`)** | `-10` per Diamond captured (`-130` total).<br>**13-Diamond Sweep:** If 1 seat captures all 13 Diamonds, Diamond score becomes `0` and deal is replayed (`CRAZY_COMPLEX` / All-4-Negatives voids **all 4** contract scores to `0` and redeals). |
| **Hands (`HANDS`)** | `-15` per trick won (`-195` total across 13 tricks). |
| **Trix (`TRIX`)** | Positive shedding race:<br>1st: `+200` \| 2nd: `+150` \| 3rd: `+100` \| 4th: `+50`. |
| **Team Mode (`TEAM`)** | **Team 1** = `Seat 0 + Seat 2` \| **Team 2** = `Seat 1 + Seat 3`. Individual seat points remain in `scores`, and team totals sum opposite partners. |

---

## Part 3: REST APIs — How to Fetch Leaderboards, Stats, Coins & History

There are **no write APIs** for scores/coins/wins (clients cannot send `POST /add-points`—the server prevents cheating by computing everything itself). Clients use these **GET endpoints** to fetch updated data:

### 3.1 `GET /leaderboard/global` *(Primary Leaderboard Screen API)*
- **Auth Required:** No (Public)
- **Query Params:** `?limit=100` (optional, max `100`, default `100`)
- **Caching:** Cached in Redis (`leaderboard:global`) for **60 seconds**; invalidated automatically whenever `saveMatchHistory()` succeeds after a match ends.
- **Sorting Order:** `wins DESC` $\rightarrow$ `totalScore DESC` $\rightarrow$ `xp DESC` $\rightarrow$ `level DESC`.
- **Response (`200 OK`):**
```json
[
  {
    "rank": 1,
    "userId": "7a4e61c1-4d33-4a6f-9981-8b2c4519f3a1",
    "displayName": "TrixMaster",
    "avatarUrl": null,
    "level": 5,
    "xp": 850,
    "coins": 2500,
    "isVip": false,
    "gamesPlayed": 10,
    "wins": 7,
    "losses": 3,
    "soloWins": 4,
    "teamWins": 3,
    "totalScore": 640,
    "winRate": 70,
    "totalQueensCaptured": 8,
    "totalHeartsCaptured": 3,
    "trixFirstPlaceCount": 3
  }
]
```

### 3.2 `GET /leaderboard/friends` *(Friends / Rivals Ranking)*
- **Auth Required:** Yes (`Authorization: Bearer <accessToken>`)
- **Behavior:** Returns the window of ranked entries surrounding the logged-in user (5 ranks above to 5 ranks below), or Top 10 if outside Top 100. Same JSON item shape as `/leaderboard/global`.

### 3.3 `GET /users/me` *(Your Own Coins, XP, Stats & Last 10 Matches)*
- **Auth Required:** Yes (`Authorization: Bearer <accessToken>`)
- **When to call:** On app launch, when opening the **Profile** or **Results** tab, and right after receiving **`game_over`** to refresh `coins`, `xp`, `level`, `stats`, and recent `matches`.
- **Response (`200 OK`):**
```json
{
  "id": "usr-uuid",
  "email": "player1@trix.com",
  "displayName": "TrixMaster",
  "avatarUrl": null,
  "level": 5,
  "xp": 900,
  "coins": 2620,
  "isVip": false,
  "settings": { "appTheme": "DARK", "cardTheme": "CLASSIC", "tableTheme": "GREEN_FELT" },
  "stats": {
    "gamesPlayed": 11,
    "wins": 8,
    "losses": 3,
    "soloWins": 5,
    "teamWins": 3,
    "totalScore": 980,
    "totalQueensCaptured": 8,
    "totalHeartsCaptured": 3,
    "trixFirstPlaceCount": 3
  },
  "matches": [
    {
      "id": "participant-uuid",
      "seatIndex": 0,
      "finalScore": 340,
      "rank": 1,
      "isWinner": true,
      "match": {
        "id": "match-uuid",
        "roomId": "room_39bfa811",
        "gameMode": "SOLO",
        "kingdomType": "FREE_MERCY",
        "winningScore": 340,
        "playerScores": { "0": 340, "1": 180, "2": 110, "3": -95 },
        "createdAt": "2026-12-18T17:10:00.000Z"
      }
    }
  ]
}
```

### 3.4 `GET /users/:id` *(Other Player Profile — When Tapping `>` on Leaderboard)*
- **Auth Required:** No
- **Behavior:** Pass `entry.userId` from `/leaderboard/global` to inspect that player's public profile and `stats`.

### 3.5 Legacy Endpoint Warning: `GET /users/leaderboard`
- Exists for backward compatibility (`?limit=20`).
- **Difference:** Uses `id` instead of `userId`, has **no `rank`** and **no `totalScore`**, and nests `wins` inside `stats.wins` (`json['stats']['wins']`). **Do not use this for the Phase 2 Leaderboard screen — use `GET /leaderboard/global`.**

---

## Part 4: How the Frontend Should Update & Fetch Everything (Step-by-Step)

1. **While Playing a Match (`GameTableScreen`):**
   - Listen to `contract_ended` and `game_state`.
   - Update seat score badges from `gameState.scores` (`scores.totalScores`).
   - Compare previous seat scores vs new seat scores to show floating **`+` / `-` animated score bubbles** near each seat (`+200`, `-75`, `-25`, `+25`, `-50`).
   - Populate the **Score Sheet Modal** using `scores.totalScores` and `scores.roundScores`.
2. **When `game_over` Arrives:**
   - Display final podium (`finalScores`, winner badge, tie check if multiple seats share `maxScore`).
   - Wait ~500ms (since `saveMatchHistory` runs asynchronously on the server) and call **`GET /users/me`** to update your local user state (`coins`, `xp`, `stats`, `matches`).
3. **When Opening the Leaderboard / Results Screen:**
   - Always fetch fresh data via **`GET /leaderboard/global?limit=100`** (do not rely on cached old login response).
   - Map **`json['rank']`**, **`json['userId']`**, **`json['displayName']`**, **`json['wins']`**, **`json['totalScore']`**, **`json['winRate']`**.
   - On tapping any row (`>`), navigate to profile screen and call **`GET /users/${entry.userId}`**.

---

## Part 5: Important Backend Persistence Note (`saveMatchHistory` with Bots / Guests)

During codebase inspection (`src/game-room/services/game-room.service.ts` lines `702–756` and `prisma/schema.prisma` lines `115–126`), a database constraint behavior was identified that explains why `wins` can remain `0` after matches involving bots or guests:

- `saveMatchHistory()` runs `prisma.matchHistory.create(...)` with nested `participants` for **all 4 seats** (`room.players.map(...)`).
- In `prisma/schema.prisma`, `MatchParticipant.userId` is `@db.Uuid` with a strict foreign-key relation to `User.id`.
- **What happens when a match includes AI bots or guest players:**
  - Bot IDs (`b0700001-...`) and guest IDs (`guest-...`) do **not** exist in the `User` table (and guest IDs are not UUIDs).
  - Because of the foreign-key/UUID check, `prisma.matchHistory.create()` throws an error caught at line `758`, **aborting before lines `722–756` execute** — so registered human players in that match do not get their `wins`, `gamesPlayed`, `totalScore`, `coins`, or `xp` incremented, and `leaderboard:global` cache is not cleared.
- **When it succeeds today:** Only when all 4 seats are registered users that exist in PostgreSQL's `User` table.
- **Recommended Backend Fix (if desired):** Filter `participants.create` to only include valid registered DB users (or create bot `User` records / make `MatchParticipant.userId` nullable for bots/guests), and ensure `user.update` runs independently for each registered human seat regardless of bots/guests in the room.
