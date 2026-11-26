import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../../lib/core/models/game_state_model.dart';
import '../../lib/features/game/presentation/widgets/player_area.dart';
import '../../lib/features/game/presentation/widgets/doubling_dialog.dart';
import '../../lib/features/game/presentation/widgets/call_off_banner.dart';
import '../../lib/features/game/presentation/widgets/score_sheet_modal.dart';
import '../../lib/features/game/presentation/screens/game_table_screen.dart';
import '../../lib/features/leaderboard/presentation/screens/leaderboard_screen.dart';

void main() {
  group('Seat Rotation & Normalization Logic', () {
    test('should normalize 4 seats so local seat is always at the bottom', () {
      // If localSeat is Seat 2:
      // Seat 2 -> Bottom
      // Seat 3 -> Right
      // Seat 0 -> Top
      // Seat 1 -> Left
      expect(PlayerAreaWidget.calculatePosition(2, 2), PlayerPosition.bottom);
      expect(PlayerAreaWidget.calculatePosition(3, 2), PlayerPosition.right);
      expect(PlayerAreaWidget.calculatePosition(0, 2), PlayerPosition.top);
      expect(PlayerAreaWidget.calculatePosition(1, 2), PlayerPosition.left);
    });

    test('should normalize seats when local seat is Seat 0', () {
      expect(PlayerAreaWidget.calculatePosition(0, 0), PlayerPosition.bottom);
      expect(PlayerAreaWidget.calculatePosition(1, 0), PlayerPosition.right);
      expect(PlayerAreaWidget.calculatePosition(2, 0), PlayerPosition.top);
      expect(PlayerAreaWidget.calculatePosition(3, 0), PlayerPosition.left);
    });
  });

  group('GameStateModel JSON Deserialization', () {
    test('should parse numeric currentTurnSeat, mySeat, and phase aliases', () {
      final json = {
        'roomId': 'room-123',
        'gameMode': 'SOLO',
        'kingdomType': 'FREE_MERCY',
        'gamePhase': 'TRICK_PLAY',
        'currentKingdomIndex': 1,
        'kingdomOwnerSeat': 2,
        'currentTurnSeat': 3,
        'mySeat': 1,
        'activeContracts': ['QUEENS'],
        'myHand': [
          {'id': 'HEARTS_Q', 'suit': 'HEARTS', 'rank': 'Q', 'power': 12, 'isDoubled': false},
        ],
        'scores': {'0': 50, '1': -25, '2': 0, '3': 100},
        'seats': {
          '0': {'seat': 0, 'displayName': 'Alice'},
          '1': {'seat': 1, 'displayName': 'Bob'},
          '2': {'seat': 2, 'displayName': 'Charlie'},
          '3': {'seat': 3, 'displayName': 'David'},
        },
      };

      final state = GameStateModel.fromJson(json);

      expect(state.roomId, 'room-123');
      expect(state.currentPhase, 'TRICK_PLAY');
      expect(state.currentTurnSeat, 3);
      expect(state.mySeat, 1);
      expect(state.kingdomOwnerSeat, 2);
      expect(state.myHand.length, 1);
      expect(state.myHand[0].rank, 'Q');
      expect(state.scores[1], -25);
      expect(state.seats[1]?.displayName, 'Bob');
    });
  });

  group('Widget UI Component Verification', () {
    testWidgets('DoublingDialog renders countdown and eligible cards', (tester) async {
      final hand = [
        const CardModel(id: 'HEARTS_Q', suit: 'HEARTS', rank: 'Q', power: 12),
        const CardModel(id: 'CLUBS_2', suit: 'CLUBS', rank: 2, power: 2),
      ];

      CardModel? selectedDoubledCard;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: DoublingDialog(
              hand: hand,
              activeContracts: const ['QUEENS'],
              onDoubleCard: (card) {
                selectedDoubledCard = card;
              },
              onSkip: () {},
            ),
          ),
        ),
      );

      expect(find.text('Doubling Phase (2x Points)'), findsOneWidget);
      expect(find.text('Q'), findsOneWidget);

      await tester.tap(find.text('Q'));
      await tester.pump();

      expect(selectedDoubledCard?.id, 'HEARTS_Q');
    });

    testWidgets('CallOffBanner renders reason and redeal message', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: CallOffBanner(
              reason: 'King of Hearts singleton held by player',
              affectedSeat: 1,
            ),
          ),
        ),
      );

      expect(find.text('Deal Called Off & Redealing!'), findsOneWidget);
      expect(find.text('Seat 1 triggered call-off: King of Hearts singleton held by player'), findsOneWidget);
    });

    testWidgets('ScoreSheetModal renders Solo and Team mode scores', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: ScoreSheetModal(
              scores: {0: 100, 1: -50, 2: 75, 3: 25},
              gameMode: 'TEAM',
              playerNames: ['Alice', 'Bob', 'Charlie', 'David'],
            ),
          ),
        ),
      );

      expect(find.text('Trix Official Score Sheet'), findsOneWidget);
      expect(find.text('Alice'), findsOneWidget);
      expect(find.text('Team Mode Totals'), findsOneWidget);
      expect(find.text('175 pts'), findsOneWidget); // 100 + 75
      expect(find.text('-25 pts'), findsOneWidget); // -50 + 25
    });

    testWidgets('LeaderboardScreen renders Global players with total score and win rate', (tester) async {
      final players = [
        const LeaderboardPlayer(
          rank: 1,
          userId: 'u1',
          displayName: 'Champion',
          totalScore: 540,
          wins: 42,
          winRate: 75.5,
        ),
      ];

      await tester.pumpWidget(
        MaterialApp(
          home: LeaderboardScreen(globalPlayers: players),
        ),
      );

      expect(find.text('Trix Leaderboards'), findsOneWidget);
      expect(find.text('#1'), findsOneWidget);
      expect(find.text('Champion'), findsOneWidget);
      expect(find.text('540 pts'), findsOneWidget);
      expect(find.text('Wins: 42 • Win Rate: 75.5%'), findsOneWidget);
    });
  });
}

