import { Card } from './types/card.types.js';
import { ContractType, GameMode, KingdomType } from './types/contract.types.js';
import { CollectedTrick } from './types/engine.types.js';
import { DoublingManager } from './doubling.js';

export interface ScoreBreakdown {
  queens: Record<number, number>;
  kingOfHearts: Record<number, number>;
  diamonds: Record<number, number>;
  hands: Record<number, number>;
  trix: Record<number, number>;
  total: Record<number, number>;
}

export interface NegativeScoreCalculationResult {
  scores: Record<number, number>;
  breakdown: ScoreBreakdown;
  isSweepRollback: boolean;
  sweeperSeat?: number;
}

export class ScoringEngine {
  /**
   * Constant base point penalties and awards
   */
  public static readonly POINTS = {
    QUEEN: -25,
    QUEEN_DOUBLED_PENALTY: -50,
    QUEEN_DOUBLED_BONUS: 25,
    KING_OF_HEARTS: -75,
    KING_OF_HEARTS_DOUBLED_PENALTY: -150,
    KING_OF_HEARTS_DOUBLED_BONUS: 75,
    DIAMOND: -10,
    HAND_TRICK: -15,
    TRIX_RANKS: [200, 150, 100, 50],
  } as const;

  /**
   * Checks if a single player captured all 13 Diamonds in the deal.
   */
  public static check13DiamondSweep(collectedTricks: CollectedTrick[]): {
    isSweep: boolean;
    sweeperSeat?: number;
  } {
    const diamondCounts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };

    for (const { seat, trick } of collectedTricks) {
      for (const { card } of trick.cards) {
        if (card.suit === 'DIAMONDS') {
          diamondCounts[seat] = (diamondCounts[seat] || 0) + 1;
        }
      }
    }

    for (let seat = 0; seat < 4; seat++) {
      if (diamondCounts[seat] === 13) {
        return { isSweep: true, sweeperSeat: seat };
      }
    }

    return { isSweep: false };
  }

  /**
   * Evaluates scores for all negative contracts: Queens, King of Hearts, Diamonds, Hands.
   * Handles:
   * - Doubling rewards & backfires (self-capture on opponent lead)
   * - Solo vs Team (Partnership) point routing
   * - 13-Diamond Sweep cancellation
   */
  public static calculateNegativeScores(
    collectedTricks: CollectedTrick[],
    activeContracts: ContractType[],
    gameMode: GameMode,
    kingdomType: KingdomType,
  ): NegativeScoreCalculationResult {
    const sweep = this.check13DiamondSweep(collectedTricks);

    const hasQueens = activeContracts.includes('QUEENS');
    const hasKingOfHearts = activeContracts.includes('KING_OF_HEARTS');
    const hasDiamonds = activeContracts.includes('DIAMONDS');
    const hasHands = activeContracts.includes('HANDS');

    const allFourNegatives = hasQueens && hasKingOfHearts && hasDiamonds && hasHands;

    // Handle 13-Diamond Sweep rule:
    // If a single player captures all 13 diamonds:
    // In Crazy Complex or when all 4 negatives are combined: ALL contract scores are voided and deal is redealt!
    // In Free Mercy single diamond: only diamond score is voided (0 pts).
    if (sweep.isSweep && hasDiamonds) {
      if (kingdomType === 'CRAZY_COMPLEX' || allFourNegatives) {
        return {
          scores: { 0: 0, 1: 0, 2: 0, 3: 0 },
          breakdown: this.createEmptyBreakdown(),
          isSweepRollback: true,
          sweeperSeat: sweep.sweeperSeat,
        };
      }
    }

    const breakdown: ScoreBreakdown = this.createEmptyBreakdown();
    const scores: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };

    for (const { seat: collectorSeat, trick } of collectedTricks) {
      const trickLeadSeat = trick.cards[0].seat;

      // 1. Hands Contract: -15 per trick collected
      if (hasHands) {
        scores[collectorSeat] += this.POINTS.HAND_TRICK;
        breakdown.hands[collectorSeat] += this.POINTS.HAND_TRICK;
      }

      for (const { card } of trick.cards) {
        // 2. Diamonds Contract: -10 per diamond (voided if swept in Free Mercy)
        if (hasDiamonds && card.suit === 'DIAMONDS') {
          if (!sweep.isSweep) {
            scores[collectorSeat] += this.POINTS.DIAMOND;
            breakdown.diamonds[collectorSeat] += this.POINTS.DIAMOND;
          }
        }

        // 3. Queens Contract: -25 each (or doubled)
        if (hasQueens && card.rank === 'Q') {
          if (card.isDoubled && card.doubledBySeat !== undefined) {
            const doublingPoints = DoublingManager.resolveDoubledCard(
              card,
              card.doubledBySeat,
              collectorSeat,
              trickLeadSeat,
              gameMode,
            );
            for (let s = 0; s < 4; s++) {
              scores[s] += doublingPoints[s];
              breakdown.queens[s] += doublingPoints[s];
            }
          } else {
            scores[collectorSeat] += this.POINTS.QUEEN;
            breakdown.queens[collectorSeat] += this.POINTS.QUEEN;
          }
        }

        // 4. King of Hearts Contract: -75 (or doubled)
        if (hasKingOfHearts && card.suit === 'HEARTS' && card.rank === 'K') {
          if (card.isDoubled && card.doubledBySeat !== undefined) {
            const doublingPoints = DoublingManager.resolveDoubledCard(
              card,
              card.doubledBySeat,
              collectorSeat,
              trickLeadSeat,
              gameMode,
            );
            for (let s = 0; s < 4; s++) {
              scores[s] += doublingPoints[s];
              breakdown.kingOfHearts[s] += doublingPoints[s];
            }
          } else {
            scores[collectorSeat] += this.POINTS.KING_OF_HEARTS;
            breakdown.kingOfHearts[collectorSeat] += this.POINTS.KING_OF_HEARTS;
          }
        }
      }
    }

    for (let s = 0; s < 4; s++) {
      breakdown.total[s] = scores[s];
    }

    return {
      scores,
      breakdown,
      // Only roll back/replay Diamonds when DIAMONDS is actually an active contract
      isSweepRollback: sweep.isSweep && hasDiamonds,
      sweeperSeat: sweep.sweeperSeat,
    };
  }

  /**
   * Calculates Trix finish points:
   * 1st place: +200 pts
   * 2nd place: +150 pts
   * 3rd place: +100 pts
   * 4th place: +50 pts
   */
  public static calculateTrixScores(finishingOrder: number[]): Record<number, number> {
    const scores: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };

    finishingOrder.forEach((seat, index) => {
      if (index < this.POINTS.TRIX_RANKS.length) {
        scores[seat] = this.POINTS.TRIX_RANKS[index];
      }
    });

    return scores;
  }

  /**
   * Aggregates individual player scores into Team scores.
   * Team 1 = Seat 0 + Seat 2
   * Team 2 = Seat 1 + Seat 3
   */
  public static aggregateTeamScores(scores: Record<number, number>): {
    team1: number;
    team2: number;
  } {
    return {
      team1: (scores[0] || 0) + (scores[2] || 0),
      team2: (scores[1] || 0) + (scores[3] || 0),
    };
  }

  /**
   * Computes final rankings (1st, 2nd, 3rd, 4th) from total scores.
   * Higher score = higher rank.
   */
  public static computeRankings(scores: Record<number, number>): Array<{
    seat: number;
    score: number;
    rank: number;
  }> {
    const sorted = Object.entries(scores)
      .map(([seatStr, score]) => ({ seat: Number(seatStr), score }))
      .sort((a, b) => b.score - a.score);

    return sorted.map((item, idx) => ({
      ...item,
      rank: idx + 1,
    }));
  }

  private static createEmptyBreakdown(): ScoreBreakdown {
    return {
      queens: { 0: 0, 1: 0, 2: 0, 3: 0 },
      kingOfHearts: { 0: 0, 1: 0, 2: 0, 3: 0 },
      diamonds: { 0: 0, 1: 0, 2: 0, 3: 0 },
      hands: { 0: 0, 1: 0, 2: 0, 3: 0 },
      trix: { 0: 0, 1: 0, 2: 0, 3: 0 },
      total: { 0: 0, 1: 0, 2: 0, 3: 0 },
    };
  }
}

