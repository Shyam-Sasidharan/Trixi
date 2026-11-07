import { Card, RANK_POWERS, Suit } from './types/card.types.js';
import { ContractType, GameMode, KingdomType } from './types/contract.types.js';
import { CollectedTrick, Trick } from './types/engine.types.js';
import { DoublingManager } from './doubling.js';
import { ScoringEngine } from './scoring-engine.js';

export class TrickEngine {
  /**
   * Validates whether a card can be legally played to the current trick.
   */
  static validatePlay(
    hand: Card[],
    card: Card,
    currentTrick: Trick,
    brokenSuits: Set<Suit>,
    activeContracts: ContractType[],
    kingdomType: KingdomType,
  ): { valid: boolean; reason?: string } {
    // 1. Must own the card
    const hasCard = hand.some((c) => c.suit === card.suit && c.rank === card.rank);
    if (!hasCard) {
      return { valid: false, reason: 'Card is not in player hand' };
    }

    const isLeading = currentTrick.cards.length === 0;

    if (isLeading) {
      // Leading rules:
      const allFourNegatives =
        activeContracts.includes('QUEENS') &&
        activeContracts.includes('KING_OF_HEARTS') &&
        activeContracts.includes('DIAMONDS') &&
        activeContracts.includes('HANDS');

      // Diamond leading rule:
      if (card.suit === 'DIAMONDS') {
        const isFreeMercyWithDiamond =
          kingdomType === 'FREE_MERCY' &&
          activeContracts.includes('DIAMONDS') &&
          !allFourNegatives;

        if (isFreeMercyWithDiamond && !brokenSuits.has('DIAMONDS')) {
          const onlyDiamonds = hand.every((c) => c.suit === 'DIAMONDS');
          if (!onlyDiamonds) {
            return {
              valid: false,
              reason: 'Cannot lead Diamonds until broken, unless hand holds only Diamonds',
            };
          }
        }
      }

      // Hearts leading rule (when King of Hearts contract is active):
      if (card.suit === 'HEARTS' && activeContracts.includes('KING_OF_HEARTS')) {
        if (!brokenSuits.has('HEARTS')) {
          const onlyHearts = hand.every((c) => c.suit === 'HEARTS');
          if (!onlyHearts) {
            return {
              valid: false,
              reason: 'Cannot lead Hearts until broken, unless hand holds only Hearts',
            };
          }
        }
      }

      return { valid: true };
    }

    // Following rules:
    const leadSuit = currentTrick.leadSuit;
    if (!leadSuit) {
      return { valid: false, reason: 'Invalid trick state: missing lead suit' };
    }

    if (card.suit !== leadSuit) {
      const hasLeadSuit = hand.some((c) => c.suit === leadSuit);
      if (hasLeadSuit) {
        return {
          valid: false,
          reason: `Must follow suit (${leadSuit}) if you hold cards of that suit`,
        };
      }
    }

    return { valid: true };
  }

  /**
   * Determines the winner of a completed 4-card trick.
   * Highest power card of the lead suit wins (no trump suit).
   */
  static determineWinner(trick: Trick): { winnerSeat: number; winningCard: Card } {
    if (trick.cards.length !== 4 || !trick.leadSuit) {
      throw new Error('Trick must have 4 cards and a lead suit to determine winner');
    }

    const leadSuit = trick.leadSuit;
    let winningCard = trick.cards[0].card;
    let winnerSeat = trick.cards[0].seat;
    let maxPower = RANK_POWERS[winningCard.rank] ?? winningCard.power;

    for (let i = 1; i < trick.cards.length; i++) {
      const { seat, card } = trick.cards[i];
      // Server-authoritative card power calculation: never trust client-sent card.power
      const cardPower = RANK_POWERS[card.rank] ?? card.power;
      if (card.suit === leadSuit && cardPower > maxPower) {
        winningCard = card;
        winnerSeat = seat;
        maxPower = cardPower;
      }
    }

    return { winnerSeat, winningCard };
  }

  /**
   * Checks if any single player captured all 13 Diamonds.
   */
  static check13DiamondSweep(collectedTricks: CollectedTrick[]): {
    isSweep: boolean;
    sweeperSeat?: number;
  } {
    return ScoringEngine.check13DiamondSweep(collectedTricks);
  }

  /**
   * Calculates scores for all 4 players based on captured cards and active contracts.
   */
  static calculateNegativeScores(
    collectedTricks: CollectedTrick[],
    activeContracts: ContractType[],
    gameMode: GameMode,
    kingdomType: KingdomType,
  ): {
    scores: Record<number, number>;
    isSweepRollback: boolean;
    sweeperSeat?: number;
  } {
    return ScoringEngine.calculateNegativeScores(
      collectedTricks,
      activeContracts,
      gameMode,
      kingdomType,
    );
  }
}
