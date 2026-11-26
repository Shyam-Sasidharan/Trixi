import { describe, expect, it } from 'vitest';
import { ScoringEngine } from '../scoring-engine.js';
import { Card } from '../types/card.types.js';
import { CollectedTrick } from '../types/engine.types.js';

describe('ScoringEngine', () => {
  const makeCard = (
    suit: 'HEARTS' | 'DIAMONDS' | 'CLUBS' | 'SPADES',
    rank: any,
    power: number,
    isDoubled = false,
    doubledBySeat?: number,
  ): Card => ({
    id: `${suit}_${rank}`,
    suit,
    rank,
    power,
    isDoubled,
    doubledBySeat,
  });

  const makeTrick = (
    collectorSeat: number,
    cards: { seat: number; card: Card }[],
  ): CollectedTrick => ({
    seat: collectorSeat,
    trick: {
      leadSuit: cards[0]?.card.suit || null,
      cards,
    },
  });

  describe('Point Constants', () => {
    it('should adhere to official Trix rule point values', () => {
      expect(ScoringEngine.POINTS.QUEEN).toBe(-25);
      expect(ScoringEngine.POINTS.QUEEN_DOUBLED_PENALTY).toBe(-50);
      expect(ScoringEngine.POINTS.QUEEN_DOUBLED_BONUS).toBe(25);
      expect(ScoringEngine.POINTS.KING_OF_HEARTS).toBe(-75);
      expect(ScoringEngine.POINTS.KING_OF_HEARTS_DOUBLED_PENALTY).toBe(-150);
      expect(ScoringEngine.POINTS.KING_OF_HEARTS_DOUBLED_BONUS).toBe(75);
      expect(ScoringEngine.POINTS.DIAMOND).toBe(-10);
      expect(ScoringEngine.POINTS.HAND_TRICK).toBe(-15);
      expect(ScoringEngine.POINTS.TRIX_RANKS).toEqual([200, 150, 100, 50]);
    });
  });

  describe('Negative Contracts - Normal Scoring', () => {
    it('should correctly score Queens contract (-25 each)', () => {
      const qClubs = makeCard('CLUBS', 'Q', 12);
      const qSpades = makeCard('SPADES', 'Q', 12);

      const tricks: CollectedTrick[] = [
        makeTrick(0, [
          { seat: 1, card: makeCard('CLUBS', '2', 2) },
          { seat: 2, card: makeCard('CLUBS', '3', 3) },
          { seat: 3, card: qClubs },
          { seat: 0, card: makeCard('CLUBS', 'A', 14) },
        ]),
        makeTrick(1, [
          { seat: 0, card: makeCard('SPADES', '2', 2) },
          { seat: 1, card: makeCard('SPADES', 'A', 14) },
          { seat: 2, card: qSpades },
          { seat: 3, card: makeCard('SPADES', '3', 3) },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['QUEENS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[0]).toBe(-25);
      expect(result.scores[1]).toBe(-25);
      expect(result.scores[2]).toBe(0);
      expect(result.scores[3]).toBe(0);
      expect(result.breakdown.queens[0]).toBe(-25);
      expect(result.breakdown.queens[1]).toBe(-25);
    });

    it('should correctly score King of Hearts contract (-75)', () => {
      const kingOfHearts = makeCard('HEARTS', 'K', 13);
      const tricks: CollectedTrick[] = [
        makeTrick(2, [
          { seat: 1, card: makeCard('HEARTS', '2', 2) },
          { seat: 2, card: makeCard('HEARTS', 'A', 14) },
          { seat: 3, card: kingOfHearts },
          { seat: 0, card: makeCard('HEARTS', '3', 3) },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['KING_OF_HEARTS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[2]).toBe(-75);
      expect(result.breakdown.kingOfHearts[2]).toBe(-75);
      expect(result.scores[0]).toBe(0);
      expect(result.scores[1]).toBe(0);
      expect(result.scores[3]).toBe(0);
    });

    it('should correctly score Diamonds contract (-10 per diamond)', () => {
      const tricks: CollectedTrick[] = [
        makeTrick(3, [
          { seat: 0, card: makeCard('DIAMONDS', '2', 2) },
          { seat: 1, card: makeCard('DIAMONDS', '5', 5) },
          { seat: 2, card: makeCard('DIAMONDS', '9', 9) },
          { seat: 3, card: makeCard('DIAMONDS', 'A', 14) },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['DIAMONDS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[3]).toBe(-40); // 4 diamonds
      expect(result.breakdown.diamonds[3]).toBe(-40);
    });

    it('should correctly score Hands contract (-15 per trick collected)', () => {
      const tricks: CollectedTrick[] = [
        makeTrick(0, [
          { seat: 0, card: makeCard('CLUBS', 'A', 14) },
          { seat: 1, card: makeCard('CLUBS', '2', 2) },
          { seat: 2, card: makeCard('CLUBS', '3', 3) },
          { seat: 3, card: makeCard('CLUBS', '4', 4) },
        ]),
        makeTrick(0, [
          { seat: 0, card: makeCard('SPADES', 'A', 14) },
          { seat: 1, card: makeCard('SPADES', '2', 2) },
          { seat: 2, card: makeCard('SPADES', '3', 3) },
          { seat: 3, card: makeCard('SPADES', '4', 4) },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['HANDS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[0]).toBe(-30); // 2 tricks * -15
      expect(result.breakdown.hands[0]).toBe(-30);
    });
  });

  describe('Doubling Scoring & Backfire', () => {
    it('should award +25 to doubler and penalize -50 to opponent collector for Queen', () => {
      const doubledQueen = makeCard('HEARTS', 'Q', 12, true, 0); // Doubled by seat 0
      const tricks: CollectedTrick[] = [
        makeTrick(2, [ // Collected by seat 2
          { seat: 1, card: makeCard('HEARTS', '2', 2) },
          { seat: 2, card: makeCard('HEARTS', 'A', 14) },
          { seat: 3, card: makeCard('HEARTS', '3', 3) },
          { seat: 0, card: doubledQueen },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['QUEENS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[0]).toBe(25); // doubler gets +25
      expect(result.scores[2]).toBe(-50); // collector gets -50
    });

    it('should trigger backfire when doubler collects their own card on opponent lead', () => {
      const doubledQueen = makeCard('CLUBS', 'Q', 12, true, 1); // Doubled by seat 1
      const tricks: CollectedTrick[] = [
        makeTrick(1, [ // Seat 1 collected own doubled card
          { seat: 3, card: makeCard('CLUBS', '2', 2) }, // Lead was seat 3 (opponent!)
          { seat: 0, card: makeCard('CLUBS', '3', 3) },
          { seat: 1, card: doubledQueen },
          { seat: 2, card: makeCard('CLUBS', '4', 4) },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['QUEENS'],
        'SOLO',
        'FREE_MERCY',
      );

      // Backfire rule: doubler receives -50, trick lead receives +25!
      expect(result.scores[1]).toBe(-50);
      expect(result.scores[3]).toBe(25);
    });

    it('should award +75 to doubler and penalize -150 to collector for King of Hearts', () => {
      const doubledKing = makeCard('HEARTS', 'K', 13, true, 3); // Doubled by seat 3
      const tricks: CollectedTrick[] = [
        makeTrick(1, [ // Collected by seat 1
          { seat: 0, card: makeCard('HEARTS', '2', 2) },
          { seat: 1, card: makeCard('HEARTS', 'A', 14) },
          { seat: 2, card: makeCard('HEARTS', '3', 3) },
          { seat: 3, card: doubledKing },
        ]),
      ];

      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['KING_OF_HEARTS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.scores[3]).toBe(75);
      expect(result.scores[1]).toBe(-150);
    });
  });

  describe('13-Diamond Sweep Rule', () => {
    const make13DiamondTricks = (sweeperSeat: number): CollectedTrick[] => {
      const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
      const tricks: CollectedTrick[] = [];

      for (let i = 0; i < 13; i++) {
        tricks.push(
          makeTrick(sweeperSeat, [
            { seat: sweeperSeat, card: makeCard('DIAMONDS', ranks[i], i + 2) },
            { seat: (sweeperSeat + 1) % 4, card: makeCard('CLUBS', '2', 2) },
            { seat: (sweeperSeat + 2) % 4, card: makeCard('CLUBS', '3', 3) },
            { seat: (sweeperSeat + 3) % 4, card: makeCard('CLUBS', '4', 4) },
          ]),
        );
      }
      return tricks;
    };

    it('should detect 13-Diamond sweep correctly', () => {
      const tricks = make13DiamondTricks(1);
      const sweep = ScoringEngine.check13DiamondSweep(tricks);
      expect(sweep.isSweep).toBe(true);
      expect(sweep.sweeperSeat).toBe(1);
    });

    it('should void diamonds score in Free Mercy when Diamonds is swept', () => {
      const tricks = make13DiamondTricks(0);
      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['DIAMONDS'],
        'SOLO',
        'FREE_MERCY',
      );

      expect(result.isSweepRollback).toBe(true);
      expect(result.scores[0]).toBe(0);
    });

    it('should void all scores and trigger redeal in Crazy Complex when Diamonds is swept', () => {
      const tricks = make13DiamondTricks(2);
      const result = ScoringEngine.calculateNegativeScores(
        tricks,
        ['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS'],
        'SOLO',
        'CRAZY_COMPLEX',
      );

      expect(result.isSweepRollback).toBe(true);
      expect(result.sweeperSeat).toBe(2);
      expect(result.scores).toEqual({ 0: 0, 1: 0, 2: 0, 3: 0 });
    });
  });

  describe('Trix Contract Scoring', () => {
    it('should award +200, +150, +100, +50 based on finish order', () => {
      const finishingOrder = [3, 1, 0, 2];
      const scores = ScoringEngine.calculateTrixScores(finishingOrder);

      expect(scores[3]).toBe(200);
      expect(scores[1]).toBe(150);
      expect(scores[0]).toBe(100);
      expect(scores[2]).toBe(50);
    });
  });

  describe('Team Scores & Rankings', () => {
    it('should accurately aggregate team scores (Team 1 = Seats 0+2, Team 2 = Seats 1+3)', () => {
      const scores = { 0: 150, 1: -50, 2: 50, 3: 100 };
      const teamScores = ScoringEngine.aggregateTeamScores(scores);

      expect(teamScores.team1).toBe(200); // 150 + 50
      expect(teamScores.team2).toBe(50);  // -50 + 100
    });

    it('should rank players from highest to lowest score', () => {
      const scores = { 0: 75, 1: 200, 2: -150, 3: 120 };
      const rankings = ScoringEngine.computeRankings(scores);

      expect(rankings).toEqual([
        { seat: 1, score: 200, rank: 1 },
        { seat: 3, score: 120, rank: 2 },
        { seat: 0, score: 75, rank: 3 },
        { seat: 2, score: -150, rank: 4 },
      ]);
    });
  });
});

