import { describe, expect, it } from 'vitest';
import { TrixEngine } from '../../game-engine/trix-engine.js';
import { ScoringEngine } from '../../game-engine/scoring-engine.js';
import { Card } from '../../game-engine/types/card.types.js';

describe('Live 4-Kingdom Flow Simulation', () => {
  it('should initialize a match with 4 kingdoms, first owner holding 7♥', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = engine.getState();

    expect(state.kingdoms).toHaveLength(4);
    expect(state.currentKingdomIndex).toBe(0);
    expect(state.currentPhase).toBe('KINGDOM_SELECTION');

    // First kingdom owner must hold 7 of Hearts (numerical rank 7)
    const ownerSeat = state.kingdoms[0].ownerSeat;
    const ownerHand = state.hands[ownerSeat];
    const has7H = ownerHand.some((c) => c.suit === 'HEARTS' && (c.rank === 7 || c.rank === '7'));
    expect(has7H).toBe(true);

    // Each seat has exactly 13 cards dealt
    for (let s = 0; s < 4; s++) {
      expect(state.hands[s]).toHaveLength(13);
    }
  });

  it('should rotate kingdom ownership counter-clockwise across all 4 kingdoms', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = engine.getState();

    const owner0 = state.kingdoms[0].ownerSeat;
    const owner1 = state.kingdoms[1].ownerSeat;
    const owner2 = state.kingdoms[2].ownerSeat;
    const owner3 = state.kingdoms[3].ownerSeat;

    // Counter-clockwise (to player's right in Middle East seating): (s + 3) % 4
    expect(owner1).toBe((owner0 + 3) % 4);
    expect(owner2).toBe((owner1 + 3) % 4);
    expect(owner3).toBe((owner2 + 3) % 4);
  });

  it('should enforce Crazy Complex rule: King can only choose all 4 negatives or Trix alone', () => {
    const engine = new TrixEngine('SOLO', 'CRAZY_COMPLEX');

    // Reject partial negatives in Crazy Complex
    expect(() => {
      engine.selectContracts(['QUEENS', 'HANDS']);
    }).toThrow();

    // Reject Trix combined with anything
    expect(() => {
      engine.selectContracts(['TRIX', 'QUEENS']);
    }).toThrow();

    // Accept all 4 negatives together
    const callOff = engine.selectContracts([
      'QUEENS',
      'KING_OF_HEARTS',
      'DIAMONDS',
      'HANDS',
    ]);
    expect(callOff.isCalledOff).toBe(false);
    expect(engine.getState().currentPhase).toBe('DOUBLING_PHASE');
  });

  it('should complete a negative contract, score tricks, and consume contracts in active kingdom', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');

    engine.selectContracts(['QUEENS']);
    expect(engine.getState().currentPhase).toBe('DOUBLING_PHASE');

    // Start trick play
    engine.startTrickPlay();
    expect(engine.getState().currentPhase).toBe('TRICK_PLAY');

    // Simulate playing all 13 tricks
    for (let trickNum = 0; trickNum < 13; trickNum++) {
      for (let s = 0; s < 4; s++) {
        const currentSeat = engine.getState().currentTurnSeat;
        const hand = engine.getState().hands[currentSeat];
        // Find first legal card
        let playedCard: Card | null = null;
        for (const card of hand) {
          try {
            engine.playTrickCard(currentSeat, card);
            playedCard = card;
            break;
          } catch {
            // keep trying cards until a valid one is found
          }
        }
        expect(playedCard).not.toBeNull();
      }

      // Trick has 4 cards, advance trick
      if (trickNum < 12) {
        const advance = engine.clearTrickAndAdvance(engine.getState().currentTurnSeat);
        expect(advance.contractEnded).toBe(false);
      }
    }

    // After 13th trick, contract ends
    const finalAdvance = engine.clearTrickAndAdvance(engine.getState().currentTurnSeat);
    expect(finalAdvance.contractEnded).toBe(true);

    // Active kingdom consumed QUEENS
    const kingdom = engine.getActiveKingdom();
    expect(kingdom.consumedContracts).toContain('QUEENS');
  });

  it('should terminate KING_OF_HEARTS solo contract immediately on the exact trick where K♥ is captured', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = engine.getState() as any;

    // Set deterministic hands where Seat 0 leads 2♥ and Seat 2 plays K♥ (captured by Seat 3 with A♥)
    // Set deterministic hands where Seat 2 holds K♥ + 4♥ + 4♣ (no call-off since 2 hearts non-Ace)
    // Wait: Seat 2 must NOT trigger K♥ solitary call-off when selectContracts runs!
    const state2 = engine.getState() as any;
    state2.hands[2] = [
      { id: 'HEARTS_K', suit: 'HEARTS', rank: 'K', power: 13 },
      { id: 'HEARTS_4', suit: 'HEARTS', rank: 4, power: 4 },
      { id: 'CLUBS_4', suit: 'CLUBS', rank: 4, power: 4 },
    ];
    expect(engine.checkCallOffs().isCalledOff).toBe(false);
    state.hands = {
      0: [
        { id: 'HEARTS_2', suit: 'HEARTS', rank: 2, power: 2 },
        { id: 'CLUBS_2', suit: 'CLUBS', rank: 2, power: 2 },
      ],
      1: [
        { id: 'HEARTS_5', suit: 'HEARTS', rank: 5, power: 5 },
        { id: 'CLUBS_5', suit: 'CLUBS', rank: 5, power: 5 },
      ],
      2: [
        { id: 'HEARTS_K', suit: 'HEARTS', rank: 'K', power: 13 },
        { id: 'HEARTS_4', suit: 'HEARTS', rank: 4, power: 4 },
        { id: 'CLUBS_4', suit: 'CLUBS', rank: 4, power: 4 },
      ],
      3: [
        { id: 'HEARTS_A', suit: 'HEARTS', rank: 'A', power: 14 },
        { id: 'CLUBS_A', suit: 'CLUBS', rank: 'A', power: 14 },
      ],
    };

    engine.selectContracts(['KING_OF_HEARTS']);
    engine.startTrickPlay();

    // Play 4 cards in Trick 1 starting with ownerSeat
    const turn0 = engine.getState().currentTurnSeat;
    const card0 = engine.getState().hands[turn0].find((c) => c.suit === 'HEARTS')!;
    engine.playTrickCard(turn0, card0);

    const turn1 = engine.getState().currentTurnSeat;
    const card1 = engine.getState().hands[turn1].find((c) => c.suit === 'HEARTS')!;
    engine.playTrickCard(turn1, card1);

    const turn2 = engine.getState().currentTurnSeat;
    const card2 = engine.getState().hands[turn2].find((c) => c.suit === 'HEARTS')!;
    engine.playTrickCard(turn2, card2);

    const turn3 = engine.getState().currentTurnSeat;
    const card3 = engine.getState().hands[turn3].find((c) => c.suit === 'HEARTS')!;
    const evalRes = engine.playTrickCard(turn3, card3);
    expect(evalRes.trickCompleted).toBe(true);

    // Clear Trick 1 -> must immediately end contract after just 1 trick!
    const advance = engine.clearTrickAndAdvance(evalRes.trickWinner!);
    expect(advance.contractEnded).toBe(true);
    expect(advance.scores?.[3]).toBe(-75);
    expect(engine.getActiveKingdom().consumedContracts).toContain('KING_OF_HEARTS');
    expect(engine.getState().currentPhase).toBe('KINGDOM_SELECTION');
  });

  it('should NOT end early when KING_OF_HEARTS is part of a multi-contract combo or Crazy Complex', () => {
    const engine = new TrixEngine('SOLO', 'CRAZY_COMPLEX');
    const state = engine.getState() as any;

    state.hands = {
      0: [
        { id: 'HEARTS_2', suit: 'HEARTS', rank: 2, power: 2 },
        { id: 'CLUBS_2', suit: 'CLUBS', rank: 2, power: 2 },
      ],
      1: [
        { id: 'HEARTS_5', suit: 'HEARTS', rank: 5, power: 5 },
        { id: 'CLUBS_5', suit: 'CLUBS', rank: 5, power: 5 },
      ],
      2: [
        { id: 'HEARTS_K', suit: 'HEARTS', rank: 'K', power: 13 },
        { id: 'HEARTS_4', suit: 'HEARTS', rank: 4, power: 4 },
        { id: 'CLUBS_4', suit: 'CLUBS', rank: 4, power: 4 },
      ],
      3: [
        { id: 'HEARTS_A', suit: 'HEARTS', rank: 'A', power: 14 },
        { id: 'CLUBS_A', suit: 'CLUBS', rank: 'A', power: 14 },
      ],
    };

    engine.selectContracts(['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS']);
    engine.startTrickPlay();

    for (let i = 0; i < 4; i++) {
      const turn = engine.getState().currentTurnSeat;
      const heartCard = engine.getState().hands[turn].find((c) => c.suit === 'HEARTS')!;
      engine.playTrickCard(turn, heartCard);
    }

    const advance = engine.clearTrickAndAdvance(3);
    expect(advance.contractEnded).toBe(false);
    expect(engine.getState().currentPhase).toBe('TRICK_PLAY');
  });

  it('should complete a full 4-kingdom game and reach GAME_OVER with rankings', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');

    // Simulate fast-forwarding all 4 kingdoms by completing contracts
    for (let k = 0; k < 4; k++) {
      expect(engine.getState().currentKingdomIndex).toBe(k);
      const kingdom = engine.getActiveKingdom();

      // Mark contracts consumed directly
      kingdom.consumedContracts = ['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS'];

      // Now select Trix as the 5th contract to finish this kingdom
      engine.selectContracts(['TRIX']);
      expect(engine.getState().currentPhase).toBe('TRIX_PLAY');

      // Emulate Trix finish: seats finish in order [0, 1, 2, 3]
      const state = engine.getState() as any;
      state.trixFinishingOrder = [0, 1, 2, 3];
      const trixScores = ScoringEngine.calculateTrixScores([0, 1, 2, 3]);
      for (let s = 0; s < 4; s++) {
        state.scores[s] += trixScores[s];
      }
      kingdom.consumedContracts.push('TRIX');

      // Trigger kingdom/match advancement logic
      (engine as any).checkKingdomOrMatchEnd();
    }

    // All 4 kingdoms complete -> GAME_OVER
    expect(engine.getState().currentPhase).toBe('GAME_OVER');

    // Compute rankings
    const rankings = ScoringEngine.computeRankings(engine.getState().scores);
    expect(rankings).toHaveLength(4);
    expect(rankings[0].rank).toBe(1);
    expect(rankings[0].score).toBeGreaterThanOrEqual(rankings[1].score);
    expect(rankings[1].score).toBeGreaterThanOrEqual(rankings[2].score);
    expect(rankings[2].score).toBeGreaterThanOrEqual(rankings[3].score);
  });
});
