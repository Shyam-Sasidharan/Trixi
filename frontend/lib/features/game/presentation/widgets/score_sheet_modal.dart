import 'package:flutter/material.dart';

class ScoreSheetModal extends StatelessWidget {
  final Map<int, int> scores;
  final String gameMode; // 'SOLO' or 'TEAM'
  final List<String> playerNames;

  const ScoreSheetModal({
    Key? key,
    required this.scores,
    this.gameMode = 'SOLO',
    this.playerNames = const ['Player 1', 'Player 2', 'Player 3', 'Player 4'],
  }) : super(key: key);

  @override
  Widget build(BuildContext context) {
    final team1Score = (scores[0] ?? 0) + (scores[2] ?? 0);
    final team2Score = (scores[1] ?? 0) + (scores[3] ?? 0);

    return Dialog(
      backgroundColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
      child: Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: const Color(0xFF0F172A),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: Colors.white24),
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
                  'Trix Official Score Sheet',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close, color: Colors.white70),
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            ),
            const Divider(color: Colors.white24),
            const SizedBox(height: 8),

            // Solo Score Grid
            Table(
              border: TableBorder.all(color: Colors.white24, width: 1),
              columnWidths: const {
                0: FlexColumnWidth(2),
                1: FlexColumnWidth(1.2),
                2: FlexColumnWidth(1.2),
                3: FlexColumnWidth(1.2),
                4: FlexColumnWidth(1.2),
              },
              children: [
                TableRow(
                  decoration: BoxDecoration(color: Colors.blueGrey.shade800),
                  children: [
                    const Padding(
                      padding: EdgeInsets.all(6),
                      child: Text('Player', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 11)),
                    ),
                    for (int s = 0; s < 4; s++)
                      Padding(
                        padding: const EdgeInsets.all(6),
                        child: Text(
                          s < playerNames.length ? playerNames[s] : 'Seat $s',
                          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 11),
                          textAlign: TextAlign.center,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                  ],
                ),
                TableRow(
                  children: [
                    const Padding(
                      padding: EdgeInsets.all(6),
                      child: Text('Total Score', style: TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 12)),
                    ),
                    for (int s = 0; s < 4; s++)
                      Padding(
                        padding: const EdgeInsets.all(6),
                        child: Text(
                          '${scores[s] ?? 0}',
                          style: TextStyle(
                            color: (scores[s] ?? 0) >= 0 ? Colors.greenAccent : Colors.redAccent,
                            fontWeight: FontWeight.bold,
                            fontSize: 12,
                          ),
                          textAlign: TextAlign.center,
                        ),
                      ),
                  ],
                ),
              ],
            ),

            if (gameMode == 'TEAM') ...[
              const SizedBox(height: 16),
              const Text(
                'Team Mode Totals',
                style: TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 13),
              ),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  _buildTeamCard('Team 1 (Seats 0 & 2)', team1Score, Colors.blue),
                  _buildTeamCard('Team 2 (Seats 1 & 3)', team2Score, Colors.purple),
                ],
              ),
            ],
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
  }

  Widget _buildTeamCard(String title, int score, MaterialColor color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: BoxDecoration(
        color: color.shade900.withOpacity(0.5),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: color.shade300, width: 1.5),
      ),
      child: Column(
        children: [
          Text(title, style: const TextStyle(color: Colors.white, fontSize: 11)),
          const SizedBox(height: 4),
          Text(
            '$score pts',
            style: TextStyle(
              color: score >= 0 ? Colors.greenAccent : Colors.redAccent,
              fontWeight: FontWeight.bold,
              fontSize: 15,
            ),
          ),
        ],
      ),
    );
  }
}

