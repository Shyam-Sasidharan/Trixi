# TRIXI Multiplayer — Frontend Developer Changelog & UAT Integration Guide

**Target Audience:** Flutter (iOS / Android) Frontend Developers & AI Coding Agents  
**Backend Milestone:** Post-UAT Release (`commit 65924dc`)  
**Companion Reference:** [FRONTEND_DEVELOPER_INTEGRATION_GUIDE_V2.md](./FRONTEND_DEVELOPER_INTEGRATION_GUIDE_V2.md)  
**Date:** December 15, 2026  

---

## 1. Executive Summary — What Changed & Why

Following UAT feedback on gameplay rules, bot pacing, and landscape table UX, **8 updates** were implemented across the NestJS backend (`src/`) and reference Flutter UI (`frontend/`).

| # | Area | Backend Change | Frontend Change / Action Required |
|---|---|---|---|
| **1** | **King of Hearts ($K\heartsuit$) Lead Rule** | Removed the "Hearts must be broken" lead restriction in `TrickEngine.validatePlay()`. Hearts can be led from Trick 1. | Ensure client hand validation never greys out or blocks Heart cards when leading a trick (`Diamonds` lead restriction in `FREE_MERCY` remains active). |
| **2** | **King of Hearts ($K\heartsuit$) Early End** | When `KING_OF_HEARTS` is played **alone**, the contract ends immediately on the trick where $K\heartsuit$ is captured. | Handle `contract_ended` arriving before Trick 13 when `activeContracts` is strictly `["KING_OF_HEARTS"]`. Combos / `CRAZY_COMPLEX` still play all 13 tricks. |
| **3** | **Trix ($T$) Bot Fast-Forward** | Once all seated human players empty their hands in `TRIX_PLAY`, remaining bot turns resolve synchronously and emit one `contract_ended` + `game_state`. | No timer wait needed after you finish in `TRIX_PLAY`; read `finishingOrder` and `roundScores` immediately from `contract_ended`. |
| **4** | **Create Room Dual Selectors** | Verified `create_room` stores `gameMode` + `kingdomType`, and added both fields to `room_updated` broadcasts. | Render **both** `Game Mode` (`SOLO` vs `TEAM`: `P1+P3 vs P2+P4`) and `Kingdom Mode` (`FREE_MERCY` vs `CRAZY_COMPLEX`) selectors on the Create Room screen. |
| **5** | **Contract Selection Hand Visibility** | Added `consumedContracts: ContractType[]` to `game_state` (`PlayerViewSerializer`). | Position Contract Selection dialog in the upper/center overlay (`bottom: 138`) without an opaque bottom barrier so the local player's 13 cards stay 100% visible. |
| **6** | **Per-Seat Doubled Card Anchoring** | Existing `doubledCardsOnTable: [{ card, declaredBySeat }]` already includes `declaredBySeat`. | Remove any shared top-bar doubled strip. Parse `declaredBySeat` and render revealed `x2` card chips directly in front of the doubling seat (`bottom`, `top`, `left`, `right`). |
| **7** | **Live Seat Scores & `+/-` Bubbles** | Points still update on `contract_ended` & `game_state.scores.totalScores` (`+200`, `-75`, `-25`, etc.). | Display a compact live score badge on every seat and spawn animated `+` / `-` floating delta bubbles near each seat whenever `scores` change. |
| **8** | **Kingdom Owner Crown Icon** | `kingdomOwnerSeat` (int `0..3`) is always sent in `match_started` and `game_state`. | Render a gold Crown icon (`Icons.workspace_premium`) next to the Kingdom Owner's display name instead of a star. |

---

## 2. Backend Rule & Socket Payload Changes (Exact Contracts)

### 2.1 Item 1 — Hearts Can Always Be Led (`TRICK_PLAY`)
- **File Modified:** `src/game-engine/trick-engine.ts` (`TrickEngine.validatePlay`)
- **Rule Change:** Leading a `HEARTS` card is now legal on **any trick** (including Trick 1), even during `KING_OF_HEARTS` or `CRAZY_COMPLEX` before Hearts have been discarded.
- **Unchanged Rules:**
  - **Follow Suit:** If a suit was led, players must still follow that suit if able (`"Must follow suit (<SUIT>) if you hold cards of that suit"`).
  - **Diamonds Lead Rule:** In `FREE_MERCY` (when `DIAMONDS` is active and not all 4 negatives combined), Diamonds still cannot be led until broken unless the player holds only Diamonds. In `CRAZY_COMPLEX` (or all 4 negatives), Diamonds can be led anytime.
- **Frontend Check:** Do not disable Heart cards locally when `currentTrick` is empty.

---

### 2.2 Item 2 — Immediate Early Termination on Solo $K\heartsuit$ Capture
- **File Modified:** `src/game-engine/trix-engine.ts` (`TrixEngine.clearTrickAndAdvance`)
- **Behavior:**
  - When `activeContracts` contains **only** `"KING_OF_HEARTS"` (`activeContracts.length === 1 && activeContracts[0] === 'KING_OF_HEARTS'`), as soon as a completed 4-card trick contains `HEARTS_K`:
    1. `trick_completed` fires and displays the 4 cards for `1500ms` as normal.
    2. Immediately after the 1500ms display hold, the server finalizes the contract (applying `-75`, or `-150` / `+75` if doubled/backfired), marks `KING_OF_HEARTS` as consumed, and emits `contract_ended` + updated `game_state` (or `game_over` if Kingdom 4's last contract just finished).
  - **Exception:** If `KING_OF_HEARTS` is combined with any other contract (`FREE_MERCY` combo or `CRAZY_COMPLEX`), the round continues for all 13 tricks.
- **Frontend Check:** Never hardcode an assumption that negative contracts always play 13 tricks before `contract_ended` arrives.

---

### 2.3 Item 3 — Fast-Forward Bot Resolution in `TRIX_PLAY`
- **Files Modified:**
  - `src/game-room/services/game-room.service.ts` (`areAllHumansFinishedTrix`, `fastForwardTrixFallback`)
  - `src/bot/bot-action.service.ts` (`fastForwardTrixBots`)
  - `src/game-engine/trix-engine.ts` (`playTrixCard` snapshots `trixFinishingOrder` before `redeal()`)
  - `src/game-room/game.gateway.ts` (`executePlayCard`, `handleContractEnd`)
- **Behavior:**
  - In `TRIX_PLAY`, as soon as the last seated human player (`!player.isBot`) plays their final card (`hand.length === 0`) and only bots still hold cards, the server stops turn timers and synchronously resolves all remaining bot plays/passes using `BotBrainService`.
  - The server then emits **one** `contract_ended` summary and **one** `game_state` update (per connected human socket) instead of waiting 800ms–2000ms per bot card.
- **`contract_ended` Payload (Now Includes `finishingOrder` for Trix):**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "roundScores": { "0": 200, "1": 150, "2": 100, "3": 50 },
  "totalScores": { "0": 200, "1": 150, "2": 100, "3": 50 },
  "finishingOrder": [0, 2, 1, 3],
  "nextPhase": "KINGDOM_SELECTION",
  "turnId": 19,
  "stateVersion": 34,
  "roomSequence": 68
}
```
  - `finishingOrder`: Array of seat indices in 1st $\rightarrow$ 4th completion order (`[200, 150, 100, 50]`). Only present when Trix finishing order is populated.

---

### 2.4 Item 4 — `room_updated` Now Includes `gameMode` & `kingdomType`
- **File Modified:** `src/game-room/game.gateway.ts` (`broadcastRoomUpdated`)
- **Updated `room_updated` Broadcast Payload:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "gameMode": "TEAM",
  "kingdomType": "CRAZY_COMPLEX",
  "roomSequence": 2,
  "players": [
    {
      "seat": 0,
      "seatIndex": 0,
      "displayName": "AcePlayer",
      "avatarUrl": null,
      "isHost": true,
      "isReady": true,
      "isBot": false
    }
  ]
}
```
- **Inbound `create_room` Payload:**
```json
{
  "name": "Championship Table",
  "gameMode": "TEAM",
  "kingdomType": "CRAZY_COMPLEX",
  "turnTime": 20,
  "isPrivate": false,
  "allowBots": true
}
```
  - Valid `gameMode`: `"SOLO"` | `"TEAM"` (`Seats 0+2` vs `Seats 1+3`).
  - Valid `kingdomType`: `"FREE_MERCY"` | `"CRAZY_COMPLEX"`.
  - Valid `turnTime`: `10`, `20`, `30` (any other value defaults to `20`).

---

### 2.5 Item 5 — `game_state` Now Includes `consumedContracts`
- **File Modified:** `src/game-room/serializers/player-view.serializer.ts` (`PlayerViewSerializer.serialize`)
- **Added Field in `game_state`:**
```json
{
  "roomId": "room_39bfa811-12c8-477a-b5e1-883a992cb1f2",
  "gamePhase": "KINGDOM_SELECTION",
  "currentPhase": "KINGDOM_SELECTION",
  "kingdomIndex": 1,
  "kingdomOwnerSeat": 0,
  "currentTurnSeat": 0,
  "activeContracts": [],
  "consumedContracts": ["QUEENS", "HANDS"],
  "kingdomType": "FREE_MERCY",
  "gameMode": "SOLO",
  "mySeat": 0,
  "myHand": [ "...13 Card objects..." ],
  "doubledCardsOnTable": [
    {
      "card": { "id": "SPADES_Q", "suit": "SPADES", "rank": "Q", "power": 12, "isDoubled": true },
      "declaredBySeat": 2
    }
  ],
  "scores": {
    "totalScores": { "0": 25, "1": -50, "2": 0, "3": 0 },
    "roundScores": [ { "0": 25, "1": -50, "2": 0, "3": 0 } ]
  }
}
```
- Use `consumedContracts` in your Contract Selection UI to grey out / disable contracts already played in the active kingdom.

---

### 2.6 Note on Score Updates & Point Bubbles (Item 7 Backend Behavior)
- Currently, `state.scores` (and `scores.totalScores`) updates at **`contract_ended`** and the accompanying **`game_state`** snapshot:
  - **Negative Contracts (`QUEENS`, `KING_OF_HEARTS`, `DIAMONDS`, `HANDS`):** Finalized when the 13th trick completes — or immediately on the trick where $K\heartsuit$ is captured when playing solo `KING_OF_HEARTS`.
  - **Trix Contract (`TRIX`):** Finalized when the 3rd player empties their hand (or immediately via fast-forward when all humans finish).
- **Important:** `trick_completed` currently carries `roundScores: room.engine.getState().scores` (cumulative scores prior to contract finalization), **not** per-trick mid-round deltas. Point delta bubbles should therefore react to changes in `gameState.scores` / `contract_ended.roundScores` (and if per-trick live point deltas are added later on `trick_completed`, `didUpdateWidget` will pick them up automatically).

---

## 3. Flutter Frontend Reference Implementation Details

All reference Flutter updates are implemented in `frontend/` and tested in `frontend/test/live/live_game_flow_test.dart`:

### 3.1 `GameStateModel` Resilient Parsing (`frontend/lib/core/models/game_state_model.dart`)
Updated `GameStateModel.fromJson()` so the Flutter client cleanly handles **both** live `PlayerViewSerializer` payloads and mock/test JSON:
- `consumedContracts`: Parsed from `json['consumedContracts']`.
- `doubledCards`: Parses `json['doubledCardsOnTable']` (`{ card, declaredBySeat }`, mapping `declaredBySeat` onto `CardModel.doubledBySeat`) as well as legacy `json['doubledCards']`.
- Helper method: `state.doubledCardsForSeat(seatIndex)` returns only the doubled cards declared by that exact seat.
- `currentTrick`: Supports both `List` (`PlayerViewSerializer`) and `Map { cards: [...] }`.
- `scores`: Supports both `{ totalScores: {...} }` (`PlayerViewSerializer`) and flat `{ "0": ... }`.
- `seats`: Built from `json['seats']` or synthesized from `mySeat` + `opponents` array (`remainingCardCount` / `cardCount`).
- `currentKingdomIndex`: Normalized to `0..3` from `currentKingdomIndex` or `kingdomIndex - 1`.

### 3.2 Create Room Screen (`frontend/lib/features/lobby/presentation/screens/create_room_screen.dart`)
Implements both required selectors on the room creation screen:
- **Game Mode Selector:**
  - `Solo` (`SOLO`, Key `game_mode_solo`)
  - `Team` (`TEAM` — `P1+P3 vs P2+P4`, Key `game_mode_team`)
- **Kingdom Mode Selector:**
  - `Free Mercy` (`FREE_MERCY`, Key `kingdom_mode_free_mercy`)
  - `Crazy Complex` (`CRAZY_COMPLEX`, Key `kingdom_mode_crazy_complex`)
- Also configures `name`, `turnTime` (`10s`, `20s`, `30s`), `isPrivate` (+ optional `password`), and `allowBots`.
- Submits all fields in the outbound `create_room` payload.

### 3.3 Non-Obscuring Contract Selection (`frontend/lib/features/game/presentation/widgets/contract_selection_dialog.dart` & `game_table_screen.dart`)
- Rendered inside the upper/center `Stack` bounds (`top: 46, left: 24, right: 24, bottom: 138`) when `currentPhase == 'KINGDOM_SELECTION' && kingdomOwnerSeat == mySeat`.
- **No full-screen dark modal barrier** — the bottom `PlayerAreaWidget` holding the local player's 13 fanned cards stays 100% visible and readable while picking a contract.
- Supports:
  - `FREE_MERCY`: Multi-select 1–4 negatives OR `TRIX` alone (selecting `TRIX` clears negatives and vice versa).
  - `CRAZY_COMPLEX`: Two buttons — `Complex (All 4 Negatives)` (`['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS']`) or `Trix (+200)` (`['TRIX']`).
  - Disables/hides contracts present in `consumedContracts`.

### 3.4 Per-Seat Doubled Card Indicators (`frontend/lib/features/game/presentation/widgets/player_area.dart`)
- Removed any global/top-bar doubled card strip.
- `GameTableScreen` passes `doubledCards: state.doubledCardsForSeat(seatIndex)` per seat into `PlayerAreaWidget`.
- `PlayerAreaWidget` anchors miniature face-up card chips (rank + suit + amber **`x2`** badge, keyed `doubled_cards_seat_<seat>`) directly toward the table center from the doubling player's seat:
  - **Bottom:** Directly above local seat HUD.
  - **Top:** Directly below top seat HUD.
  - **Left:** Directly to the right of left seat HUD.
  - **Right:** Directly to the left of right seat HUD.

### 3.5 Live Seat Score Badges & Animated `+/-` Point Bubbles (`player_area.dart` & `game_table_screen.dart`)
- **Static Score Pill:** Each seat renders a color-coded badge (`Score: <score>`, green if `>= 0`, red if `< 0`) next to `Cards: <count>`.
- **Floating Delta Bubbles:** `_GameTableScreenState` stores `_previousScores` and compares against `widget.gameState.scores` in `didUpdateWidget`. For any seat whose `delta = newScore - oldScore != 0`, it spawns a `TweenAnimationBuilder<double>` (`1500ms`) at that seat's rotated position (`(seat - mySeat + 4) % 4`) displaying `+25` (green) or `-50` (red), floating upward `-34px` while fading smoothly from `1.0` to `0.0`.

### 3.6 Kingdom Owner Crown Icon (`player_area.dart`)
- Replaced `Icons.star` with a gold Crown icon (`Icons.workspace_premium`, `Key('kingdom_owner_crown')`, `Colors.amber`, size `16`) immediately beside `displayName` whenever `isKingdomOwner == true` (`gameState.kingdomOwnerSeat == seatIndex`).

---

## 4. Files Modified / Added

| Side | File Path | Summary |
|---|---|---|
| **Backend** | `src/game-engine/trick-engine.ts` | Removed unbroken Hearts lead restriction |
| **Backend** | `src/game-engine/trix-engine.ts` | Early solo $K\heartsuit$ termination; `trixFinishingOrder` snapshot before `redeal()` |
| **Backend** | `src/game-room/services/game-room.service.ts` | `areAllHumansFinishedTrix()`, `fastForwardTrixFallback()` |
| **Backend** | `src/bot/bot-action.service.ts` | `fastForwardTrixBots()` synchronous Trix solver |
| **Backend** | `src/game-room/game.gateway.ts` | Fast-forward trigger on `TRIX_PLAY`, `finishingOrder` in `contract_ended`, `gameMode`/`kingdomType` in `room_updated` |
| **Backend** | `src/game-room/serializers/player-view.serializer.ts` | Added `consumedContracts` to `game_state` |
| **Backend Tests** | `src/game-engine/tests/trick-engine.spec.ts` | Trick 1 Hearts lead tests (`KING_OF_HEARTS` & `CRAZY_COMPLEX`) |
| **Backend Tests** | `src/game-room/tests/live-game-flow.spec.ts` | Solo $K\heartsuit$ early end vs combo continuation tests |
| **Backend Tests** | `src/game-room/tests/bot-execution.spec.ts` | Trix bot fast-forward integration test |
| **Frontend** | `frontend/lib/core/models/game_state_model.dart` | `doubledCardsOnTable`, `consumedContracts`, `currentTrick` list, `scores.totalScores`, `opponents` parsing |
| **Frontend** | `frontend/lib/features/lobby/presentation/screens/create_room_screen.dart` | New Create Room screen with Game Mode + Kingdom Mode selectors |
| **Frontend** | `frontend/lib/features/game/presentation/widgets/contract_selection_dialog.dart` | New compact non-obscuring Contract Selection widget |
| **Frontend** | `frontend/lib/features/game/presentation/widgets/player_area.dart` | Gold crown icon, live score badge, per-seat `x2` doubled card chips |
| **Frontend** | `frontend/lib/features/game/presentation/screens/game_table_screen.dart` | Bottom-visible contract selector, per-seat doubled cards, animated `+/-` score delta bubbles |
| **Frontend Tests** | `frontend/test/live/live_game_flow_test.dart` | Widget tests for `CreateRoomScreen`, `GameTableScreen`, crown, `x2` chips, and `+/-` bubbles |

---

## 5. Verification Checklist for Frontend Team

On a workstation with the **Flutter SDK** installed, run:

```bash
cd frontend
flutter pub get
flutter analyze
flutter test
```

*(Note: Backend verification — `npm run build` and `npm test` across 23 Vitest files / 146 tests — has already passed on `commit 65924dc`.)*
