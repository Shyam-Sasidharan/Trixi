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
  final List<CardModel> doubledCards;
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
    this.doubledCards = const [],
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

    final seatHud = Container(
      padding: const EdgeInsets.all(6),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.45),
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
                    mainAxisSize: MainAxisSize.min,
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
                        const Icon(
                          Icons.workspace_premium,
                          key: Key('kingdom_owner_crown'),
                          color: Colors.amber,
                          size: 16,
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 2),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                        decoration: BoxDecoration(
                          color: score >= 0
                              ? Colors.green.shade900.withOpacity(0.75)
                              : Colors.red.shade900.withOpacity(0.75),
                          borderRadius: BorderRadius.circular(6),
                          border: Border.all(
                            color: score >= 0 ? Colors.greenAccent : Colors.redAccent,
                            width: 0.8,
                          ),
                        ),
                        child: Text(
                          'Score: $score',
                          style: TextStyle(
                            color: score >= 0 ? Colors.greenAccent : Colors.redAccent,
                            fontSize: 10.5,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'Cards: $cardCount',
                        style: const TextStyle(color: Colors.white70, fontSize: 10.5),
                      ),
                    ],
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

    if (doubledCards.isEmpty) {
      return seatHud;
    }

    final doubledChipStrip = _buildDoubledChips();

    // Anchor revealed x2 cards directly in front of the doubling seat toward the table center
    switch (position) {
      case PlayerPosition.bottom:
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            doubledChipStrip,
            const SizedBox(height: 4),
            seatHud,
          ],
        );
      case PlayerPosition.top:
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            seatHud,
            const SizedBox(height: 4),
            doubledChipStrip,
          ],
        );
      case PlayerPosition.left:
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            seatHud,
            const SizedBox(width: 6),
            doubledChipStrip,
          ],
        );
      case PlayerPosition.right:
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            doubledChipStrip,
            const SizedBox(width: 6),
            seatHud,
          ],
        );
    }
  }

  Widget _buildDoubledChips() {
    return Container(
      key: Key('doubled_cards_seat_${player?.seat ?? position.name}'),
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.6),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: Colors.amberAccent, width: 1.2),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: doubledCards.map((card) {
          final isRed = card.suit == 'HEARTS' || card.suit == 'DIAMONDS';
          return Padding(
            padding: const EdgeInsets.symmetric(horizontal: 3),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    '${card.rank}${_suitSymbol(card.suit)}',
                    style: TextStyle(
                      color: isRed ? Colors.red.shade700 : Colors.black87,
                      fontWeight: FontWeight.bold,
                      fontSize: 11,
                    ),
                  ),
                ),
                const SizedBox(width: 3),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                  decoration: BoxDecoration(
                    color: Colors.amber,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: const Text(
                    'x2',
                    style: TextStyle(
                      color: Colors.black,
                      fontWeight: FontWeight.bold,
                      fontSize: 10,
                    ),
                  ),
                ),
              ],
            ),
          );
        }).toList(),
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
