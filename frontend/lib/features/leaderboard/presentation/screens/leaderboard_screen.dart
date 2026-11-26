import 'package:flutter/material.dart';

class LeaderboardPlayer {
  final int rank;
  final String userId;
  final String displayName;
  final String? avatarUrl;
  final int totalScore;
  final int wins;
  final double winRate;

  const LeaderboardPlayer({
    required this.rank,
    required this.userId,
    required this.displayName,
    this.avatarUrl,
    required this.totalScore,
    required this.wins,
    required this.winRate,
  });

  factory LeaderboardPlayer.fromJson(Map<String, dynamic> json) {
    return LeaderboardPlayer(
      rank: (json['rank'] as num?)?.toInt() ?? 0,
      userId: json['userId'] as String? ?? '',
      displayName: json['displayName'] as String? ?? 'Player',
      avatarUrl: json['avatarUrl'] as String?,
      totalScore: (json['totalScore'] as num?)?.toInt() ?? 0,
      wins: (json['wins'] as num?)?.toInt() ?? 0,
      winRate: (json['winRate'] as num?)?.toDouble() ?? 0.0,
    );
  }
}

class LeaderboardScreen extends StatelessWidget {
  final List<LeaderboardPlayer> globalPlayers;
  final List<LeaderboardPlayer> friendsPlayers;

  const LeaderboardScreen({
    Key? key,
    this.globalPlayers = const [],
    this.friendsPlayers = const [],
  }) : super(key: key);

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        backgroundColor: const Color(0xFF0F172A), // Dark slate
        appBar: AppBar(
          backgroundColor: const Color(0xFF1E293B),
          elevation: 2,
          title: const Text('Trix Leaderboards', style: TextStyle(fontWeight: FontWeight.bold)),
          bottom: const TabBar(
            indicatorColor: Colors.amber,
            tabs: [
              Tab(icon: Icon(Icons.public), text: 'Global Top 100'),
              Tab(icon: Icon(Icons.people), text: 'Friends & Rivals'),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            _buildPlayerList(globalPlayers),
            _buildPlayerList(friendsPlayers),
          ],
        ),
      ),
    );
  }

  Widget _buildPlayerList(List<LeaderboardPlayer> players) {
    if (players.isEmpty) {
      return const Center(
        child: Text(
          'No players found on leaderboard yet.',
          style: TextStyle(color: Colors.white54, fontSize: 14),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      itemCount: players.length,
      separatorBuilder: (_, __) => const SizedBox(height: 8),
      itemBuilder: (context, index) {
        final player = players[index];
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: const Color(0xFF1E293B),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(
              color: player.rank == 1
                  ? Colors.amber
                  : player.rank == 2
                      ? Colors.grey.shade400
                      : player.rank == 3
                          ? Colors.brown.shade400
                          : Colors.white10,
              width: player.rank <= 3 ? 1.5 : 1.0,
            ),
          ),
          child: Row(
            children: [
              // Rank badge
              SizedBox(
                width: 32,
                child: Text(
                  '#${player.rank}',
                  style: TextStyle(
                    color: player.rank == 1
                        ? Colors.amber
                        : player.rank == 2
                            ? Colors.grey.shade300
                            : player.rank == 3
                                ? Colors.brown.shade300
                                : Colors.white60,
                    fontWeight: FontWeight.bold,
                    fontSize: 14,
                  ),
                ),
              ),
              const SizedBox(width: 8),

              // Avatar
              CircleAvatar(
                radius: 18,
                backgroundColor: Colors.blueGrey.shade800,
                backgroundImage: player.avatarUrl != null ? NetworkImage(player.avatarUrl!) : null,
                child: player.avatarUrl == null
                    ? Text(
                        player.displayName.isNotEmpty ? player.displayName[0].toUpperCase() : '?',
                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold),
                      )
                    : null,
              ),
              const SizedBox(width: 12),

              // Name & Stats
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      player.displayName,
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 13),
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Wins: ${player.wins} • Win Rate: ${player.winRate}%',
                      style: const TextStyle(color: Colors.white54, fontSize: 11),
                    ),
                  ],
                ),
              ),

              // Total Score
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    '${player.totalScore} pts',
                    style: TextStyle(
                      color: player.totalScore >= 0 ? Colors.greenAccent : Colors.redAccent,
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                    ),
                  ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }
}

