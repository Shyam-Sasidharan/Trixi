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
