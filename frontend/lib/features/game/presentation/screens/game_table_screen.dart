import 'package:flutter/material.dart';
import '../../../../core/models/game_state_model.dart';
import '../widgets/player_area.dart';
import '../widgets/doubling_dialog.dart';
import '../widgets/call_off_banner.dart';
import '../widgets/score_sheet_modal.dart';

class GameTableScreen extends StatefulWidget {
  final GameStateModel gameState;
  final void Function(CardModel card)? onPlayCard;
  final void Function(CardModel card)? onDoubleCard;
  final VoidCallback? onPassTrix;

  const GameTableScreen({
    Key? key,
    required this.gameState,
    this.onPlayCard,
    this.onDoubleCard,
    this.onPassTrix,
  }) : super(key: key);

  @override
  State<GameTableScreen> createState() => _GameTableScreenState();
}

class _GameTableScreenState extends State<GameTableScreen> {
  String? _callOffReason;
  int _callOffSeat = 0;

  @override
  Widget build(BuildContext context) {
    final state = widget.gameState;
    final isTrix = state.currentPhase == 'TRIX_PLAY';
    final mySeat = state.mySeat;

    return Scaffold(
      backgroundColor: const Color(0xFF064E3B), // Classic Green Felt
      body: SafeArea(
        child: Stack(
          children: [
            // Top HUD / Header Bar
            Positioned(
              top: 8,
              left: 16,
              right: 16,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    decoration: BoxDecoration(
                      color: Colors.black45,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      'Kingdom ${state.currentKingdomIndex + 1}/4 • ${state.activeContracts.join(", ")}',
                      style: const TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                  ),
                  Row(
                    children: [
                      ElevatedButton.icon(
                        icon: const Icon(Icons.table_chart, size: 16, color: Colors.white),
                        label: const Text('Scores', style: TextStyle(color: Colors.white, fontSize: 12)),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.blueGrey.shade800,
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        ),
                        onPressed: () {
                          showDialog(
                            context: context,
                            builder: (_) => ScoreSheetModal(
                              scores: state.scores,
                              gameMode: state.gameMode,
                              playerNames: List.generate(4, (i) => state.seats[i]?.displayName ?? 'Seat $i'),
                            ),
                          );
                        },
                      ),
                    ],
                  ),
                ],
              ),
            ),

            // Call-Off Banner (if active)
            if (_callOffReason != null)
              Positioned(
                top: 48,
                left: 20,
                right: 20,
                child: CallOffBanner(
                  reason: _callOffReason!,
                  affectedSeat: _callOffSeat,
                  onDismiss: () => setState(() => _callOffReason = null),
                ),
              ),

            // Center Play Surface
            Center(
              child: isTrix ? _buildTrixColumns(state) : _buildTrickFelt(state),
            ),

            // 4 Players positioned around the table
            // 1. Top Player: (mySeat + 2) % 4
            Positioned(
              top: 50,
              left: 0,
              right: 0,
              child: Center(
                child: _buildPlayerSeat((mySeat + 2) % 4, PlayerPosition.top),
              ),
            ),

            // 2. Left Player: (mySeat + 3) % 4
            Positioned(
              left: 16,
              top: 0,
              bottom: 60,
              child: Center(
                child: _buildPlayerSeat((mySeat + 3) % 4, PlayerPosition.left),
              ),
            ),

            // 3. Right Player: (mySeat + 1) % 4
            Positioned(
              right: 16,
              top: 0,
              bottom: 60,
              child: Center(
                child: _buildPlayerSeat((mySeat + 1) % 4, PlayerPosition.right),
              ),
            ),

            // 4. Bottom Player: local player mySeat
            Positioned(
              bottom: 12,
              left: 16,
              right: 16,
              child: Center(
                child: _buildPlayerSeat(mySeat, PlayerPosition.bottom),
              ),
            ),

            // Pass button in Trix play
            if (isTrix && state.currentTurnSeat == mySeat)
              Positioned(
                bottom: 80,
                right: 24,
                child: ElevatedButton(
                  style: ElevatedButton.styleFrom(backgroundColor: Colors.orange.shade800),
                  onPressed: widget.onPassTrix,
                  child: const Text('Pass Turn', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildPlayerSeat(int seatIndex, PlayerPosition position) {
    final state = widget.gameState;
    final isTurn = state.currentTurnSeat == seatIndex;
    final isOwner = state.kingdomOwnerSeat == seatIndex;
    final player = state.seats[seatIndex];
    final score = state.scores[seatIndex] ?? 0;

    return PlayerAreaWidget(
      position: position,
      player: player,
      isTurn: isTurn,
      isKingdomOwner: isOwner,
      score: score,
      hand: position == PlayerPosition.bottom ? state.myHand : const [],
      onPlayCard: widget.onPlayCard,
    );
  }

  Widget _buildTrickFelt(GameStateModel state) {
    return Container(
      width: 220,
      height: 160,
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.2),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white12),
      ),
      child: state.currentTrickCards.isEmpty
          ? const Center(
              child: Text('Table Felt', style: TextStyle(color: Colors.white24, fontSize: 13)),
            )
          : Wrap(
              alignment: WrapAlignment.center,
              runAlignment: WrapAlignment.center,
              spacing: 8,
              runSpacing: 8,
              children: state.currentTrickCards.map((tc) {
                final c = tc.card;
                final isRed = c.suit == 'HEARTS' || c.suit == 'DIAMONDS';
                return Container(
                  width: 42,
                  height: 60,
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(6),
                    boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 4)],
                  ),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Text(
                        '${c.rank}',
                        style: TextStyle(
                          color: isRed ? Colors.red : Colors.black,
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                      Text(
                        c.suit == 'HEARTS'
                            ? '♥'
                            : c.suit == 'DIAMONDS'
                                ? '♦'
                                : c.suit == 'CLUBS'
                                    ? '♣'
                                    : '♠',
                        style: TextStyle(color: isRed ? Colors.red : Colors.black, fontSize: 14),
                      ),
                    ],
                  ),
                );
              }).toList(),
            ),
    );
  }

  Widget _buildTrixColumns(GameStateModel state) {
    const suits = ['DIAMONDS', 'CLUBS', 'HEARTS', 'SPADES'];
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.3),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: suits.map((suit) {
          final col = state.trixColumns[suit];
          final isRed = suit == 'HEARTS' || suit == 'DIAMONDS';
          final symbol = suit == 'HEARTS' ? '♥' : suit == 'DIAMONDS' ? '♦' : suit == 'CLUBS' ? '♣' : '♠';

          return Container(
            margin: const EdgeInsets.symmetric(horizontal: 6),
            width: 48,
            height: 90,
            decoration: BoxDecoration(
              color: Colors.blueGrey.shade900.withOpacity(0.7),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: col?.isOpen == true ? Colors.amberAccent : Colors.white12),
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(symbol, style: TextStyle(color: isRed ? Colors.redAccent : Colors.white, fontSize: 18)),
                const SizedBox(height: 4),
                Text(
                  col?.isOpen == true ? '${col?.minRank ?? ""}-${col?.maxRank ?? ""}' : 'Closed',
                  style: const TextStyle(color: Colors.white70, fontSize: 10),
                ),
              ],
            ),
          );
        }).toList(),
      ),
    );
  }
}

