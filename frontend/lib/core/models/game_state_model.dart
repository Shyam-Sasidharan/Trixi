class CardModel {
  final String id;
  final String suit;
  final dynamic rank;
  final int power;
  final bool isDoubled;
  final int? doubledBySeat;

  const CardModel({
    required this.id,
    required this.suit,
    required this.rank,
    required this.power,
    this.isDoubled = false,
    this.doubledBySeat,
  });

  factory CardModel.fromJson(Map<String, dynamic> json) {
    return CardModel(
      id: json['id'] as String? ?? '${json['suit']}_${json['rank']}',
      suit: json['suit'] as String? ?? 'HEARTS',
      rank: json['rank'],
      power: (json['power'] as num?)?.toInt() ?? 0,
      isDoubled: json['isDoubled'] as bool? ?? false,
      doubledBySeat: (json['doubledBySeat'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'suit': suit,
    'rank': rank,
    'power': power,
    'isDoubled': isDoubled,
    if (doubledBySeat != null) 'doubledBySeat': doubledBySeat,
  };
}

class PlayedCardModel {
  final int seat;
  final CardModel card;

  const PlayedCardModel({required this.seat, required this.card});

  factory PlayedCardModel.fromJson(Map<String, dynamic> json) {
    return PlayedCardModel(
      seat: (json['seat'] as num?)?.toInt() ?? 0,
      card: CardModel.fromJson(json['card'] as Map<String, dynamic>? ?? {}),
    );
  }
}

class TrixColumnModel {
  final int? minRank;
  final int? maxRank;
  final bool isOpen;
  final List<CardModel> cards;

  const TrixColumnModel({
    this.minRank,
    this.maxRank,
    this.isOpen = false,
    this.cards = const [],
  });

  factory TrixColumnModel.fromJson(Map<String, dynamic> json) {
    return TrixColumnModel(
      minRank: (json['minRank'] as num?)?.toInt(),
      maxRank: (json['maxRank'] as num?)?.toInt(),
      isOpen: json['isOpen'] as bool? ?? false,
      cards: (json['cards'] as List<dynamic>? ?? [])
          .map((c) => CardModel.fromJson(c as Map<String, dynamic>))
          .toList(),
    );
  }
}

class PlayerSeatModel {
  final int seat;
  final String? userId;
  final String displayName;
  final String? avatarUrl;
  final int level;
  final int coins;
  final bool isConnected;
  final int cardCount;

  const PlayerSeatModel({
    required this.seat,
    this.userId,
    required this.displayName,
    this.avatarUrl,
    this.level = 1,
    this.coins = 0,
    this.isConnected = true,
    this.cardCount = 13,
  });

  factory PlayerSeatModel.fromJson(Map<String, dynamic> json) {
    return PlayerSeatModel(
      seat: (json['seat'] as num?)?.toInt() ?? 0,
      userId: json['userId'] as String?,
      displayName: json['displayName'] as String? ?? 'Player',
      avatarUrl: json['avatarUrl'] as String?,
      level: (json['level'] as num?)?.toInt() ?? 1,
      coins: (json['coins'] as num?)?.toInt() ?? 0,
      isConnected: json['isConnected'] as bool? ?? true,
      cardCount: (json['cardCount'] as num?)?.toInt() ?? 13,
    );
  }
}

class GameStateModel {
  final String roomId;
  final String gameMode;
  final String kingdomType;
  final String currentPhase;
  final int currentKingdomIndex;
  final int kingdomOwnerSeat;
  final int? currentTurnSeat;
  final int mySeat;
  final List<String> activeContracts;
  final List<CardModel> myHand;
  final Map<int, int> otherHandCounts;
  final List<CardModel> doubledCards;
  final List<PlayedCardModel> currentTrickCards;
  final Map<String, TrixColumnModel> trixColumns;
  final List<int> trixFinishingOrder;
  final Map<int, int> scores;
  final int turnId;
  final int stateVersion;
  final int? turnDeadlineTimestamp;
  final Map<int, PlayerSeatModel> seats;

  const GameStateModel({
    required this.roomId,
    this.gameMode = 'SOLO',
    this.kingdomType = 'FREE_MERCY',
    required this.currentPhase,
    this.currentKingdomIndex = 0,
    this.kingdomOwnerSeat = 0,
    this.currentTurnSeat,
    required this.mySeat,
    this.activeContracts = const [],
    this.myHand = const [],
    this.otherHandCounts = const {},
    this.doubledCards = const [],
    this.currentTrickCards = const [],
    this.trixColumns = const {},
    this.trixFinishingOrder = const [],
    this.scores = const {},
    this.turnId = 0,
    this.stateVersion = 0,
    this.turnDeadlineTimestamp,
    this.seats = const {},
  });

  factory GameStateModel.fromJson(Map<String, dynamic> json) {
    final rawTurnSeat = json['currentTurnSeat'];
    final parsedTurnSeat = rawTurnSeat != null ? (rawTurnSeat as num).toInt() : null;

    final rawMySeat = json['mySeat'];
    final parsedMySeat = rawMySeat != null ? (rawMySeat as num).toInt() : 0;

    final rawOwnerSeat = json['kingdomOwnerSeat'];
    final parsedOwnerSeat = rawOwnerSeat != null ? (rawOwnerSeat as num).toInt() : 0;

    final phase = (json['currentPhase'] ?? json['gamePhase'] ?? 'KINGDOM_SELECTION') as String;

    final rawHand = json['myHand'] as List<dynamic>? ?? [];
    final hand = rawHand.map((c) => CardModel.fromJson(c as Map<String, dynamic>)).toList();

    final rawTrick = json['currentTrick'] as Map<String, dynamic>?;
    final rawTrickCards = rawTrick?['cards'] as List<dynamic>? ?? [];
    final trickCards = rawTrickCards.map((c) => PlayedCardModel.fromJson(c as Map<String, dynamic>)).toList();

    final rawCols = json['trixColumns'] as Map<String, dynamic>? ?? {};
    final cols = rawCols.map((k, v) => MapEntry(k, TrixColumnModel.fromJson(v as Map<String, dynamic>)));

    final rawScores = json['scores'] as Map<String, dynamic>? ?? {};
    final scoresMap = rawScores.map((k, v) => MapEntry(int.parse(k.toString()), (v as num).toInt()));

    final rawSeats = json['seats'] as Map<String, dynamic>? ?? {};
    final seatsMap = rawSeats.map((k, v) => MapEntry(int.parse(k.toString()), PlayerSeatModel.fromJson(v as Map<String, dynamic>)));

    return GameStateModel(
      roomId: json['roomId'] as String? ?? '',
      gameMode: json['gameMode'] as String? ?? 'SOLO',
      kingdomType: json['kingdomType'] as String? ?? 'FREE_MERCY',
      currentPhase: phase,
      currentKingdomIndex: (json['currentKingdomIndex'] as num?)?.toInt() ?? 0,
      kingdomOwnerSeat: parsedOwnerSeat,
      currentTurnSeat: parsedTurnSeat,
      mySeat: parsedMySeat,
      activeContracts: (json['activeContracts'] as List<dynamic>? ?? []).map((e) => e.toString()).toList(),
      myHand: hand,
      doubledCards: (json['doubledCards'] as List<dynamic>? ?? []).map((c) => CardModel.fromJson(c as Map<String, dynamic>)).toList(),
      currentTrickCards: trickCards,
      trixColumns: cols,
      trixFinishingOrder: (json['trixFinishingOrder'] as List<dynamic>? ?? []).map((e) => (e as num).toInt()).toList(),
      scores: scoresMap,
      turnId: (json['turnId'] as num?)?.toInt() ?? 0,
      stateVersion: (json['stateVersion'] as num?)?.toInt() ?? 0,
      turnDeadlineTimestamp: (json['turnDeadlineTimestamp'] as num?)?.toInt(),
      seats: seatsMap,
    );
  }
}

