import 'dart:async';
import 'package:flutter/material.dart';
import '../../../../core/models/game_state_model.dart';

class DoublingDialog extends StatefulWidget {
  final List<CardModel> hand;
  final List<String> activeContracts;
  final void Function(CardModel card) onDoubleCard;
  final VoidCallback onSkip;

  const DoublingDialog({
    Key? key,
    required this.hand,
    required this.activeContracts,
    required this.onDoubleCard,
    required this.onSkip,
  }) : super(key: key);

  @override
  State<DoublingDialog> createState() => _DoublingDialogState();
}

class _DoublingDialogState extends State<DoublingDialog> {
  int _secondsLeft = 8;
  Timer? _timer;
  final Set<String> _doubledCardIds = {};

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (mounted) {
        setState(() {
          if (_secondsLeft > 1) {
            _secondsLeft--;
          } else {
            _timer?.cancel();
            widget.onSkip();
          }
        });
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  List<CardModel> _getEligibleCards() {
    final hasQueens = widget.activeContracts.contains('QUEENS');
    final hasKingOfHearts = widget.activeContracts.contains('KING_OF_HEARTS');

    return widget.hand.where((card) {
      if (hasQueens && card.rank == 'Q') return true;
      if (hasKingOfHearts && card.suit == 'HEARTS' && card.rank == 'K') return true;
      return false;
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final eligible = _getEligibleCards();

    return Dialog(
      backgroundColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
      child: Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: const Color(0xFF1E293B),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: Colors.amber, width: 2),
          boxShadow: const [
            BoxShadow(color: Colors.black54, blurRadius: 16, offset: Offset(0, 6)),
          ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Doubling Phase (2x Points)',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: Colors.redAccent,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Text(
                    '$_secondsLeft s',
                    style: const TextStyle(
                      color: Colors.white,
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (eligible.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 16),
                child: Text(
                  'No eligible cards to double in your hand.',
                  style: TextStyle(color: Colors.white70),
                ),
              )
            else ...[
              const Text(
                'Tap an eligible Queen or King of Hearts to declare double:',
                style: TextStyle(color: Colors.white70, fontSize: 13),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                children: eligible.map((card) {
                  final isRed = card.suit == 'HEARTS' || card.suit == 'DIAMONDS';
                  final isDoubled = _doubledCardIds.contains(card.id);

                  return GestureDetector(
                    onTap: isDoubled
                        ? null
                        : () {
                            setState(() {
                              _doubledCardIds.add(card.id);
                            });
                            widget.onDoubleCard(card);
                          },
                    child: Container(
                      width: 55,
                      height: 80,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: isDoubled ? Colors.greenAccent : Colors.amber,
                          width: 2.5,
                        ),
                      ),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Text(
                            '${card.rank}',
                            style: TextStyle(
                              color: isRed ? Colors.red.shade700 : Colors.black87,
                              fontWeight: FontWeight.bold,
                              fontSize: 16,
                            ),
                          ),
                          Text(
                            card.suit == 'HEARTS'
                                ? '♥'
                                : card.suit == 'DIAMONDS'
                                    ? '♦'
                                    : card.suit == 'CLUBS'
                                        ? '♣'
                                        : '♠',
                            style: TextStyle(
                              color: isRed ? Colors.red.shade700 : Colors.black87,
                              fontSize: 18,
                            ),
                          ),
                          if (isDoubled)
                            const Text(
                              'DOUBLED',
                              style: TextStyle(
                                color: Colors.green,
                                fontSize: 8,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                        ],
                      ),
                    ),
                  );
                }).toList(),
              ),
            ],
            const SizedBox(height: 16),
            ElevatedButton(
              onPressed: widget.onSkip,
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.blueGrey.shade700,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
              ),
              child: const Text('Continue / Skip', style: TextStyle(color: Colors.white)),
            ),
          ],
        ),
      ),
    );
  }
}

