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

  factory CardModel.fromJson(Map<String, dynamic> json, {int? overrideDoubledBySeat}) {
    return CardModel(
      id: json['id'] as String? ?? '${json['suit']}_${json['rank']}',
      suit: json['suit'] as String? ?? 'HEARTS',
      rank: json['rank'],
      power: (json['power'] as num?)?.toInt() ?? 0,
      isDoubled: json['isDoubled'] as bool? ?? false,
      doubledBySeat: overrideDoubledBySeat ?? (json['doubledBySeat'] as num?)?.toInt(),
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
      cardCount: ((json['cardCount'] ?? json['remainingCardCount']) as num?)?.toInt() ?? 13,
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
  final List<String> consumedContracts;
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
    this.consumedContracts = const [],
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

  List<CardModel> doubledCardsForSeat(int seatIndex) {
    return doubledCards.where((c) => c.doubledBySeat == seatIndex).toList();
  }

  GameStateModel copyWith({
    String? currentPhase,
    int? currentKingdomIndex,
    int? kingdomOwnerSeat,
    int? currentTurnSeat,
    List<String>? activeContracts,
    List<String>? consumedContracts,
    List<CardModel>? myHand,
    List<CardModel>? doubledCards,
    List<PlayedCardModel>? currentTrickCards,
    Map<String, TrixColumnModel>? trixColumns,
    Map<int, int>? scores,
    int? turnId,
    int? stateVersion,
    int? turnDeadlineTimestamp,
    Map<int, PlayerSeatModel>? seats,
  }) {
    return GameStateModel(
      roomId: roomId,
      gameMode: gameMode,
      kingdomType: kingdomType,
      currentPhase: currentPhase ?? this.currentPhase,
      currentKingdomIndex: currentKingdomIndex ?? this.currentKingdomIndex,
      kingdomOwnerSeat: kingdomOwnerSeat ?? this.kingdomOwnerSeat,
      currentTurnSeat: currentTurnSeat ?? this.currentTurnSeat,
      mySeat: mySeat,
      activeContracts: activeContracts ?? this.activeContracts,
      consumedContracts: consumedContracts ?? this.consumedContracts,
      myHand: myHand ?? this.myHand,
      otherHandCounts: otherHandCounts,
      doubledCards: doubledCards ?? this.doubledCards,
      currentTrickCards: currentTrickCards ?? this.currentTrickCards,
      trixColumns: trixColumns ?? this.trixColumns,
      trixFinishingOrder: trixFinishingOrder,
      scores: scores ?? this.scores,
      turnId: turnId ?? this.turnId,
      stateVersion: stateVersion ?? this.stateVersion,
      turnDeadlineTimestamp: turnDeadlineTimestamp ?? this.turnDeadlineTimestamp,
      seats: seats ?? this.seats,
    );
  }

  factory GameStateModel.fromJson(Map<String, dynamic> json) {
    final rawTurnSeat = json['currentTurnSeat'];
    final parsedTurnSeat = rawTurnSeat != null ? int.tryParse(rawTurnSeat.toString()) : null;

    final rawMySeat = json['mySeat'];
    final parsedMySeat = rawMySeat != null ? (int.tryParse(rawMySeat.toString()) ?? 0) : 0;

    final rawOwnerSeat = json['kingdomOwnerSeat'];
    final parsedOwnerSeat = rawOwnerSeat != null ? (int.tryParse(rawOwnerSeat.toString()) ?? 0) : 0;

    final phase = (json['currentPhase'] ?? json['gamePhase'] ?? 'KINGDOM_SELECTION') as String;

    final rawHand = json['myHand'] as List<dynamic>? ?? [];
    final hand = rawHand.map((c) => CardModel.fromJson(c as Map<String, dynamic>)).toList();

    // Support both List (PlayerViewSerializer) and Map { cards: [...] }
    final rawTrick = json['currentTrick'];
    final List<dynamic> rawTrickCards = rawTrick is List
        ? rawTrick
        : (rawTrick is Map<String, dynamic> ? (rawTrick['cards'] as List<dynamic>? ?? []) : []);
    final trickCards = rawTrickCards.map((c) => PlayedCardModel.fromJson(c as Map<String, dynamic>)).toList();

    final rawCols = json['trixColumns'] as Map<String, dynamic>? ?? {};
    final cols = rawCols.map((k, v) => MapEntry(k, TrixColumnModel.fromJson(v as Map<String, dynamic>)));

    // Support both flat scores map and { totalScores: {...} }
    final rawScoresObj = json['scores'];
    final Map<String, dynamic> rawScores = rawScoresObj is Map<String, dynamic>
        ? (rawScoresObj['totalScores'] is Map<String, dynamic>
            ? rawScoresObj['totalScores'] as Map<String, dynamic>
            : rawScoresObj)
        : {};
    final scoresMap = <int, int>{};
    rawScores.forEach((k, v) {
      final seatKey = int.tryParse(k.toString());
      if (seatKey != null && v is num) {
        scoresMap[seatKey] = v.toInt();
      }
    });

    // Support both seats map and opponents array
    final rawSeats = json['seats'] as Map<String, dynamic>?;
    final Map<int, PlayerSeatModel> seatsMap = {};
    if (rawSeats != null) {
      rawSeats.forEach((k, v) {
        final seatKey = int.tryParse(k.toString());
        if (seatKey != null && v is Map<String, dynamic>) {
          seatsMap[seatKey] = PlayerSeatModel.fromJson(v);
        }
      });
    } else if (json['opponents'] is List) {
      seatsMap[parsedMySeat] = PlayerSeatModel(
        seat: parsedMySeat,
        displayName: 'You',
        cardCount: hand.length,
      );
      for (final opp in json['opponents'] as List<dynamic>) {
        if (opp is Map<String, dynamic>) {
          final model = PlayerSeatModel.fromJson(opp);
          seatsMap[model.seat] = model;
        }
      }
    }

    // Parse doubled cards from either doubledCardsOnTable [{card, declaredBySeat}] or doubledCards [Card]
    final List<CardModel> parsedDoubled = [];
    if (json['doubledCardsOnTable'] is List) {
      for (final item in json['doubledCardsOnTable'] as List<dynamic>) {
        if (item is Map<String, dynamic>) {
          final seat = (item['declaredBySeat'] as num?)?.toInt();
          final cardMap = item['card'] as Map<String, dynamic>? ?? item;
          parsedDoubled.add(CardModel.fromJson(cardMap, overrideDoubledBySeat: seat));
        }
      }
    } else if (json['doubledCards'] is List) {
      for (final item in json['doubledCards'] as List<dynamic>) {
        if (item is Map<String, dynamic>) {
          parsedDoubled.add(CardModel.fromJson(item));
        }
      }
    }

    final rawKingdomIdx = json['currentKingdomIndex'] ?? (json['kingdomIndex'] != null ? (json['kingdomIndex'] as num).toInt() - 1 : 0);

    return GameStateModel(
      roomId: json['roomId'] as String? ?? '',
      gameMode: json['gameMode'] as String? ?? 'SOLO',
      kingdomType: json['kingdomType'] as String? ?? 'FREE_MERCY',
      currentPhase: phase,
      currentKingdomIndex: (rawKingdomIdx as num?)?.toInt() ?? 0,
      kingdomOwnerSeat: parsedOwnerSeat,
      currentTurnSeat: parsedTurnSeat,
      mySeat: parsedMySeat,
      activeContracts: (json['activeContracts'] as List<dynamic>? ?? []).map((e) => e.toString()).toList(),
      consumedContracts: (json['consumedContracts'] as List<dynamic>? ?? []).map((e) => e.toString()).toList(),
      myHand: hand,
      doubledCards: parsedDoubled,
      currentTrickCards: trickCards,
      trixColumns: cols,
      trixFinishingOrder: (json['trixFinishingOrder'] as List<dynamic>? ?? []).map((e) => (e as num).toInt()).toList(),
      scores: scoresMap,
      turnId: (json['turnId'] as num?)?.toInt() ?? 0,
      stateVersion: (json['stateVersion'] as num?)?.toInt() ?? 0,
      turnDeadlineTimestamp: (json['deadlineAt'] ?? json['turnDeadlineTimestamp']) != null
          ? ((json['deadlineAt'] ?? json['turnDeadlineTimestamp']) as num).toInt()
          : null,
      seats: seatsMap,
    );
  }
}
