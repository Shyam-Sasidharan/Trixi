# TRIXI — Frontend Developer Complete Handoff Guide (Social Auth + Gameplay + Leaderboards)

**Target Audience:** Flutter (Android / iOS) Engineers & Autonomous AI Coding Agents  
**Backend Live URL:** `http://157.230.239.31` *(Local: `http://localhost:3000`, Android Emulator: `http://10.0.2.2:3000`)*  
**Backend Release:** `commit b1d9e34` (Live & Verified)  
**Companion Docs:**  
- [FRONTEND_DEVELOPER_INTEGRATION_GUIDE_V2.md](./FRONTEND_DEVELOPER_INTEGRATION_GUIDE_V2.md) (Full REST + Socket.IO Reference)  
- [FRONTEND_UAT_CHANGES_AND_INTEGRATION_GUIDE.md](./FRONTEND_UAT_CHANGES_AND_INTEGRATION_GUIDE.md) (8 UAT Rules & Landscape Table UI Fixes)  
- [SCORING_AND_LEADERBOARD_GUIDE.md](./SCORING_AND_LEADERBOARD_GUIDE.md) (Scoring Lifecycle & Leaderboard Fetching)  

---

## 1. What Is Ready on the Backend

The NestJS backend is deployed and verified with:
1. **Google Sign-In (`POST /auth/google`)** — Verifies Google `idToken` server-side via `google-auth-library`.
2. **Facebook Login (`POST /auth/facebook`)** — Verifies Meta `accessToken` server-side via Meta Graph API (`debug_token` + `/me`).
3. **Automatic Account Linking** — Existing email/password players who log in with Google or Facebook using the same email automatically link to their existing account and keep their `coins`, `xp`, `wins`, and `matchHistory`.
4. **Passwordless Social Guard** — If a social-only user tries `POST /auth/login` with a password, the server cleanly returns `401` (`"This account uses Google/Facebook sign-in. Please continue with that button."`).
5. **Match Stats & Leaderboard Persistence** — Full 4-Kingdom matches (`GAME_OVER`) now save registered human players' `wins`, `losses`, `totalScore`, `coins`, and `xp` even when playing with AI bots or guests.
6. **All 8 UAT Rule & Payload Updates** — Hearts lead allowed on Trick 1, solo $K\heartsuit$ early termination, Trix bot fast-forward, `gameMode` / `kingdomType` on `room_updated`, and `consumedContracts` on `game_state`.

> **IMPORTANT UI EXCLUSION:** **Do NOT implement or show Apple Sign-In.** Remove/hide any Apple Sign-In button on the Login and Sign-Up screens so **only Google and Facebook** social buttons appear.

---

## 2. Public Credentials & Packages Needed in Flutter

*(Never put `FACEBOOK_APP_SECRET`, Google Client Secret, `JWT_SECRET`, or `DATABASE_URL` inside the Flutter app.)*

| Provider | Setting / Key | Value to Use in Dev/QA |
|---|---|---|
| **Backend API / Socket** | Base URL | `http://157.230.239.31` |
| **Google** | Web Client ID (`serverClientId`) | `315206030250-1u9b3gcb89h9m18nm2al1q32h0ng4a0t.apps.googleusercontent.com` |
| **Facebook** | App ID (`facebook_app_id`) | `2256221081623481` |
| **Facebook** | URL Scheme | `fb2256221081623481` |
| **Facebook** | Client Token (`facebook_client_token`) | *(Copy from Meta Console $\rightarrow$ App settings $\rightarrow$ Advanced $\rightarrow$ Security $\rightarrow$ Client token)* |

### `pubspec.yaml` Dependencies
```yaml
dependencies:
  http: ^1.2.0
  socket_io_client: ^3.0.2
  google_sign_in: ^6.2.1
  flutter_facebook_auth: ^7.1.1
```

Reference implementation files already added in this repository:
- [social_auth_service.dart](../frontend/lib/core/services/social_auth_service.dart)
- [auth_storage_service.dart](../frontend/lib/core/services/auth_storage_service.dart)
- [login_screen.dart](../frontend/lib/features/auth/presentation/screens/login_screen.dart)

---

## 3. Google Sign-In Integration (`POST /auth/google`)

### 3.1 Mobile Native Setup Checklist
- **Android:**
  1. Ensure your Flutter Android `applicationId` (in `android/app/build.gradle`) and debug/release **SHA-1** fingerprint are registered as an **Android** OAuth Client inside the Google Cloud project (`trusty-mantra-429321-n0`).
  2. To print your debug SHA-1:
     ```bash
     # Windows PowerShell
     keytool -list -v -keystore "$env:USERPROFILE\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android
     ```
  3. Make sure your QA Gmail addresses are listed under **Google Auth Platform $\rightarrow$ Audience $\rightarrow$ Test users** while in Testing mode.
  4. **Important:** Pass the **Web Client ID** (`315206030250-1u9b3gcb89h9m18nm2al1q32h0ng4a0t.apps.googleusercontent.com`) as `serverClientId` in Dart—otherwise `googleAuth.idToken` will be `null` on Android!
- **iOS (if targeting iOS):**
  - Add an **iOS** OAuth Client ID with your Xcode Bundle ID in Google Cloud Console and put its `REVERSED_CLIENT_ID` scheme in `ios/Runner/Info.plist` (see [Info.plist](../frontend/ios/Runner/Info.plist)).

### 3.2 API Contract: `POST /auth/google`
- **Headers:** `Content-Type: application/json` *(Required!)*
- **Request Body:**
```json
{
  "idToken": "<googleAuth.idToken>"
}
```
- **Success Response (`200 OK`):** *(Same shape as `POST /auth/login` plus convenience top-level token fields)*
```json
{
  "user": {
    "id": "uuid",
    "email": "player@gmail.com",
    "phoneNumber": null,
    "emailVerified": true,
    "phoneVerified": false,
    "displayName": "Player Name",
    "avatarUrl": "https://lh3.googleusercontent.com/...",
    "level": 1,
    "xp": 0,
    "coins": 1000,
    "isVip": false,
    "settings": { "appTheme": "DARK", "cardTheme": "CLASSIC", "tableTheme": "GREEN_FELT" },
    "stats": { "gamesPlayed": 0, "wins": 0, "losses": 0, "totalScore": 0 }
  },
  "tokens": {
    "accessToken": "eyJhbGciOi...",
    "refreshToken": "eyJhbGciOi...",
    "expiresIn": 3600
  },
  "accessToken": "eyJhbGciOi...",
  "refreshToken": "eyJhbGciOi..."
}
```
- **Error Responses:**
  - `400 Bad Request`: Missing or empty `idToken`
  - `401 Unauthorized`: Invalid, expired, tampered token, or audience mismatch

### 3.3 Flutter Code Flow
```dart
final googleSignIn = GoogleSignIn(
  serverClientId: '315206030250-1u9b3gcb89h9m18nm2al1q32h0ng4a0t.apps.googleusercontent.com',
  scopes: const ['email', 'profile'],
);

final account = await googleSignIn.signIn();
if (account == null) {
  // User dismissed the Google popup — return silently without showing an error banner!
  return;
}

final googleAuth = await account.authentication;
final idToken = googleAuth.idToken;
if (idToken == null) throw Exception('Missing Google ID token');

final res = await http.post(
  Uri.parse('http://157.230.239.31/auth/google'),
  headers: {'Content-Type': 'application/json'},
  body: jsonEncode({'idToken': idToken}),
);
```

---

## 4. Facebook Login Integration (`POST /auth/facebook`)

### 4.1 Mobile Native Setup Checklist
- **Android (`android/app/src/main/res/values/strings.xml` & `AndroidManifest.xml`):**
  1. Set `facebook_app_id` = `2256221081623481`, `fb_login_protocol_scheme` = `fb2256221081623481`, and `facebook_client_token` = `<Client Token from Meta Console>`. (See reference [strings.xml](../frontend/android/app/src/main/res/values/strings.xml) and [AndroidManifest.xml](../frontend/android/app/src/main/AndroidManifest.xml).)
  2. Add your Android package name, `MainActivity`, and **Key Hash** in Meta Developer Console (**App settings $\rightarrow$ Basic $\rightarrow$ + Add platform $\rightarrow$ Android**):
     ```bash
     # Windows PowerShell (Debug Keystore):
     keytool -exportcert -alias androiddebugkey -keystore "$env:USERPROFILE\.android\debug.keystore" -storepass android | openssl sha1 -binary | openssl base64
     ```
  3. While Meta App is in **Development** mode, add QA tester Facebook accounts under **App roles $\rightarrow$ Roles $\rightarrow$ Testers**.
- **iOS (`ios/Runner/Info.plist`):**
  - Add `fb2256221081623481` under `CFBundleURLSchemes`, set `FacebookAppID`, `FacebookClientToken`, `FacebookDisplayName`, and `LSApplicationQueriesSchemes` (`fbapi`, `fb-messenger-share-api`). (See [Info.plist](../frontend/ios/Runner/Info.plist).)

### 4.2 API Contract: `POST /auth/facebook`
- **Headers:** `Content-Type: application/json` *(Required!)*
- **Request Body:**
```json
{
  "accessToken": "<result.accessToken!.tokenString>"
}
```
- **Success Response (`200 OK`):** Identical structure to `POST /auth/google` above (`user`, `tokens`, `accessToken`, `refreshToken`).
  - *Note:* Some Facebook accounts registered via phone number return **`"email": null`**. The backend accepts this cleanly and matches by Facebook `providerId`—make sure Flutter UI models treat `user['email']` as nullable (`String?`)!
- **Error Responses:**
  - `400 Bad Request`: Missing or empty `accessToken`
  - `401 Unauthorized`: Invalid, expired, or wrong-app Facebook token

### 4.3 Flutter Code Flow
```dart
final result = await FacebookAuth.instance.login(
  permissions: const ['email', 'public_profile'],
);

if (result.status == LoginStatus.cancelled) {
  // User cancelled dialog — handle gracefully without error toast
  return;
}
if (result.status != LoginStatus.success || result.accessToken == null) {
  throw Exception(result.message ?? 'Facebook login failed');
}

final res = await http.post(
  Uri.parse('http://157.230.239.31/auth/facebook'),
  headers: {'Content-Type': 'application/json'},
  body: jsonEncode({'accessToken': result.accessToken!.tokenString}),
);
```

---

## 5. Post-Login Session, Token Refresh & Socket.IO Setup

After **any** login (`POST /auth/login`, `POST /auth/register`, `POST /auth/google`, `POST /auth/facebook`):
1. **Save Tokens Locally:** Store `tokens.accessToken` (1h TTL) and `tokens.refreshToken` (7d TTL) + `user`.
2. **Connect Socket.IO With Bearer JWT:**
   ```dart
   final socket = IO.io(
     'http://157.230.239.31',
     IO.OptionBuilder()
         .setTransports(['websocket', 'polling'])
         .setAuth({'token': 'Bearer $accessToken'}) // REQUIRED so matches record wins & points!
         .enableAutoConnect()
         .enableReconnection()
         .build(),
   );
   ```
   > **Warning:** If `auth.token` is missing or expired, the server assigns a temporary `guest-...` session, and completed matches will **not** credit `wins`, `totalScore`, `coins`, or `xp` to the user's account.
3. **Token Refresh (`POST /auth/refresh`):** On any `401 Unauthorized` HTTP response, call `POST /auth/refresh` with `{ "refreshToken": "..." }`, save the new token pair, and reconnect Socket.IO with the fresh `accessToken`.
4. **Password Login on Social-Only Accounts:** If a user who signed up via Google/Facebook tries `POST /auth/login` with a password, show the server's `401` message (`"This account uses Google sign-in. Please continue with that button."`).
5. **REST Header Reminder:** Always send `Content-Type: application/json` on every `POST` and `PATCH` request.

---

## 6. Gameplay Rules, Table UI & Leaderboard Checklist

### 6.1 Leaderboard & Profile Refresh Flow
- **Global Leaderboard:** Call **`GET /leaderboard/global?limit=100`** (no auth needed). Map top-level fields: `rank`, `userId`, `displayName`, `avatarUrl`, `wins`, `totalScore`, `winRate`, `level`.
- **Friends Ranking:** Call **`GET /leaderboard/friends`** with `Authorization: Bearer <accessToken>`.
- **Row Tap Profile:** Call **`GET /users/${entry.userId}`**.
- **After Match Ends (`game_over`):**
  1. Wait ~500ms for async DB persistence (`saveMatchHistory`).
  2. Call **`GET /users/me`** (with Bearer token) to update `coins` (`+120` win / `-80` loss), `xp` (`+50`), `stats`, and `matches`.
  3. Call **`GET /leaderboard/global`** when opening the Leaderboard screen.
  - *(Note: Stats and Wins only increment when a full **4-Kingdom** match finishes at `game_over`, not after 1 contract or incomplete matches.)*

### 6.2 UAT Gameplay & UI Requirements Summary
1. **Hearts Can Always Be Led:** Do not block or grey out Heart cards locally when leading a trick (`Diamonds` lead restriction still applies in `FREE_MERCY`).
2. **Solo $K\heartsuit$ Ends Early:** If `activeContracts` is strictly `["KING_OF_HEARTS"]`, expect `contract_ended` immediately after the trick where $K\heartsuit$ is captured.
3. **Trix Bot Fast-Forward:** Once all seated human players empty their hands in `TRIX_PLAY`, `contract_ended` (including `finishingOrder`) arrives immediately without waiting per bot card.
4. **Create Room Screen:** Render both **Game Mode** (`SOLO` vs `TEAM` `P1+P3 vs P2+P4`) and **Kingdom Mode** (`FREE_MERCY` vs `CRAZY_COMPLEX`) selectors and send both in `create_room` (also reflected in `room_updated`).
5. **Contract Selection Visibility:** Keep the Contract Selection modal compact in the upper/center area (`bottom: 138`) with no dark bottom barrier so all 13 local hand cards remain visible at the bottom; disable contracts listed in `game_state.consumedContracts`.
6. **Per-Seat `x2` Doubled Cards:** Parse `game_state.doubledCardsOnTable` (`{ card, declaredBySeat }`) and render revealed `x2` chips directly in front of each doubling player's seat (`bottom`, `top`, `left`, `right`), not in a shared top bar.
7. **Live Scores & Floating `+/-` Bubbles:** Show live cumulative score pills near each seat and trigger animated floating `+` / `-` delta bubbles when `scores.totalScores` changes.
8. **Kingdom Owner Crown:** Display a gold Crown icon (`Icons.workspace_premium`) next to the `kingdomOwnerSeat` player's display name.

---

## 7. Pre-Release Verification Checklist

Run inside `frontend/` on a workstation with the Flutter SDK installed:

```bash
flutter pub get
flutter analyze
flutter test
```

Manually verify on a real Android/iOS device against `http://157.230.239.31`:
- [ ] Login screen displays **Google** and **Facebook** buttons only (no Apple button).
- [ ] Google Sign-In completes cleanly, sends `idToken` to `POST /auth/google`, and cancels silently if dismissed.
- [ ] Facebook Login completes cleanly, sends `accessToken` to `POST /auth/facebook`, and works even when `email` is `null`.
- [ ] Logging in with Google/Facebook using an existing email links to the existing account (`coins`, `xp`, `wins` preserved).
- [ ] Socket.IO connects with `Bearer <accessToken>` (not as a guest).
- [ ] Completing a full 4-Kingdom match (even with 3 AI bots) increments `wins`, `gamesPlayed`, `totalScore`, `coins`, and `xp` on `GET /users/me` and `GET /leaderboard/global`.
