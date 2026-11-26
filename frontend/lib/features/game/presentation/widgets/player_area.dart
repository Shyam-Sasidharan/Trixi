import 'package:flutter/material.dart';
import '../../../../core/models/game_state_model.dart';

enum PlayerPosition { bottom, right, top, left }

class PlayerAreaWidget extends StatelessWidget {
  final PlayerPosition position;
  final PlayerSeatModel? player;
  final bool isTurn;
  final bool isKingdomOwner;
  final int remainingSeconds;
  final int score;
  final List<CardModel> hand;
  final void Function(CardModel card)? onPlayCard;

  const PlayerAreaWidget({
    Key? key,
    required this.position,
    this.player,
    this.isTurn = false,
    this.isKingdomOwner = false,
    this.remainingSeconds = 0,
    this.score = 0,
    this.hand = const [],
    this.onPlayCard,
  }) : super(key: key);

  static PlayerPosition calculatePosition(int seatIndex, int localSeatIndex) {
    final relativeIndex = (seatIndex - localSeatIndex + 4) % 4;
    switch (relativeIndex) {
      case 0:
        return PlayerPosition.bottom;
      case 1:
        return PlayerPosition.right;
      case 2:
        return PlayerPosition.top;
      case 3:
        return PlayerPosition.left;
      default:
        return PlayerPosition.bottom;
    }
  }

  @override
  Widget build(BuildContext context) {
    final displayName = player?.displayName ?? 'Seat';
    final cardCount = position == PlayerPosition.bottom ? hand.length : (player?.cardCount ?? 0);

    return Container(
      padding: const EdgeInsets.all(6),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.4),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: isTurn ? Colors.amberAccent : Colors.white24,
          width: isTurn ? 2.5 : 1.0,
        ),
        boxShadow: isTurn
            ? [
                BoxShadow(
                  color: Colors.amberAccent.withOpacity(0.6),
                  blurRadius: 10,
                  spreadRadius: 2,
                )
              ]
            : [],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Stack(
                alignment: Alignment.center,
                children: [
                  CircleAvatar(
                    radius: 20,
                    backgroundColor: Colors.blueGrey.shade800,
                    backgroundImage: player?.avatarUrl != null
                        ? NetworkImage(player!.avatarUrl!)
                        : null,
                    child: player?.avatarUrl == null
                        ? Text(
                            displayName.isNotEmpty ? displayName[0].toUpperCase() : '?',
                            style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold),
                          )
                        : null,
                  ),
                  if (isTurn && remainingSeconds > 0)
                    Positioned(
                      bottom: 0,
                      right: 0,
                      child: Container(
                        padding: const EdgeInsets.all(2),
                        decoration: const BoxDecoration(
                          color: Colors.redAccent,
                          shape: BoxShape.circle,
                        ),
                        child: Text(
                          '$remainingSeconds',
                          style: const TextStyle(fontSize: 10, color: Colors.white, fontWeight: FontWeight.bold),
                        ),
                      ),
                    ),
                ],
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    children: [
                      Text(
                        displayName,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                      if (isKingdomOwner) ...[
                        const SizedBox(width: 4),
                        const Icon(Icons.star, color: Colors.amber, size: 14),
                      ],
                    ],
                  ),
                  Text(
                    'Score: $score | Cards: $cardCount',
                    style: TextStyle(
                      color: score >= 0 ? Colors.greenAccent : Colors.redAccent,
                      fontSize: 11,
                    ),
                  ),
                ],
              ),
            ],
          ),
          if (position == PlayerPosition.bottom && hand.isNotEmpty) ...[
            const SizedBox(height: 6),
            _buildHandView(context),
          ],
        ],
      ),
    );
  }

  Widget _buildHandView(BuildContext context) {
    return SizedBox(
      height: 70,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        shrinkWrap: true,
        itemCount: hand.length,
        separatorBuilder: (_, __) => const SizedBox(width: 4),
        itemBuilder: (context, index) {
          final card = hand[index];
          final isRed = card.suit == 'HEARTS' || card.suit == 'DIAMONDS';
          return GestureDetector(
            onTap: isTurn && onPlayCard != null ? () => onPlayCard!(card) : null,
            child: Container(
              width: 45,
              height: 65,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(
                  color: card.isDoubled ? Colors.amber : Colors.grey.shade400,
                  width: card.isDoubled ? 2.0 : 1.0,
                ),
                boxShadow: const [
                  BoxShadow(color: Colors.black26, blurRadius: 4, offset: Offset(0, 2)),
                ],
              ),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    '${card.rank}',
                    style: TextStyle(
                      color: isRed ? Colors.red.shade700 : Colors.black87,
                      fontWeight: FontWeight.bold,
                      fontSize: 14,
                    ),
                  ),
                  Text(
                    _suitSymbol(card.suit),
                    style: TextStyle(
                      color: isRed ? Colors.red.shade700 : Colors.black87,
                      fontSize: 16,
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  String _suitSymbol(String suit) {
    switch (suit) {
      case 'HEARTS':
        return '♥';
      case 'DIAMONDS':
        return '♦';
      case 'CLUBS':
        return '♣';
      case 'SPADES':
        return '♠';
      default:
        return '♠';
    }
  }
}

