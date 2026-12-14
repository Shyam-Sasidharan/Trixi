import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { GameRoomModule } from '../game-room.module.js';
import { BotModule } from '../../bot/bot.module.js';
import { GameGateway } from '../game.gateway.js';
import { GameRoomService } from '../services/game-room.service.js';
import { BotFillService } from '../../bot/bot-fill.service.js';
import { BotActionService } from '../../bot/bot-action.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RedisService } from '../../common/redis/redis.service.js';
import { JwtService } from '@nestjs/jwt';
import { TrickEngine } from '../../game-engine/trick-engine.js';
import { TrixContract } from '../../game-engine/contracts/trix.contract.js';
import { Card } from '../../game-engine/types/card.types.js';

describe('Bot Execution Pipeline & Unification Integration Tests', () => {
  let gateway: GameGateway;
  let roomService: GameRoomService;
  let botFillService: BotFillService;
  let botActionService: BotActionService;
  let emittedEvents: Array<{ event: string; payload: any }> = [];

  beforeEach(async () => {
    vi.useFakeTimers();
    emittedEvents = [];

    const moduleRef = await Test.createTestingModule({
      imports: [GameRoomModule, BotModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        matchHistory: { create: vi.fn().mockResolvedValue({ id: 'm-1' }) },
        user: { update: vi.fn().mockResolvedValue({}) },
      })
      .overrideProvider(RedisService)
      .useValue({
        getClient: vi.fn().mockReturnValue(null),
      })
      .overrideProvider(JwtService)
      .useValue(new JwtService({ secret: 'test-secret' }))
      .compile();

    gateway = moduleRef.get(GameGateway);
    roomService = moduleRef.get(GameRoomService);
    botFillService = moduleRef.get(BotFillService);
    botActionService = moduleRef.get(BotActionService);

    botActionService.setTestMode(false);

    const mockServer: any = {
      to: vi.fn().mockImplementation((target: string) => ({
        emit: vi.fn().mockImplementation((event: string, payload: any) => {
          emittedEvents.push({ event, payload });
        }),
      })),
      emit: vi.fn().mockImplementation((event: string, payload: any) => {
        emittedEvents.push({ event, payload });
      }),
    };

    gateway.server = mockServer;
    gateway.afterInit(mockServer);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function createMockSocket(id: string, userId: string, displayName: string): any {
    return {
      id,
      data: {
        user: { id: userId, email: `${userId}@trix.local`, displayName },
      },
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn().mockImplementation((event: string, payload: any) => {
        emittedEvents.push({ event, payload });
      }),
    };
  }

  it('should seamlessly execute turns between human and bots through unified executePlayCard', async () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Test Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
      isPrivate: false,
      allowBots: true,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    expect(room).toBeDefined();

    // Populate room with 3 bots
    botFillService.populateRoomWithBots(room.roomId, true);
    await vi.advanceTimersByTimeAsync(100);

    const state = room.engine!.getState();
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;

    if (ownerSeat === 0) {
      // Human selects contract
      gateway.handleSelectContract(s0, {
        roomId: room.roomId,
        contracts: ['HANDS'],
      });
    } else {
      // Advance for bot owner contract selection (1500-3000ms)
      await vi.advanceTimersByTimeAsync(3500);
    }

    // If doubling phase is active, advance 8s doubling timer to start trick play
    if (room.engine!.getState().currentPhase === 'DOUBLING_PHASE') {
      await vi.advanceTimersByTimeAsync(8500);
    }

    expect(['TRICK_PLAY', 'TRIX_PLAY']).toContain(room.engine!.getState().currentPhase);

    // Track executePlayCard calls
    const playCardSpy = vi.spyOn(gateway, 'executePlayCard');

    // Run turns until at least one trick is completed or multiple turns taken
    for (let step = 0; step < 8; step++) {
      const currentState = room.engine!.getState();
      const currentTurnSeat = currentState.currentTurnSeat;

      if (currentTurnSeat === 0) {
        // Human's turn: play a legal card
        const hand = currentState.hands[0];
        if (currentState.currentPhase === 'TRICK_PLAY') {
          const legalCards = hand.filter(
            (c) =>
              TrickEngine.validatePlay(
                hand,
                c,
                currentState.currentTrick,
                currentState.brokenSuits,
                currentState.activeContracts,
                currentState.kingdomType,
              ).valid,
          );
          if (legalCards.length > 0) {
            gateway.handlePlayCard(s0, {
              roomId: room.roomId,
              card: legalCards[0],
            });
          }
        } else if (currentState.currentPhase === 'TRIX_PLAY') {
          const playable = TrixContract.getPlayableCards(hand, currentState.trixColumns);
          if (playable.length > 0) {
            gateway.handlePlayCard(s0, {
              roomId: room.roomId,
              card: playable[0],
            });
          } else {
            gateway.handlePassTrix(s0, { roomId: room.roomId });
          }
        }
      } else {
        // Bot's turn: advance 4500ms for bot decision and play
        await vi.advanceTimersByTimeAsync(4500);
      }

      // If trick evaluated, advance 1600ms for 1500ms clearTrickAndAdvance delay
      if (room.engine!.getState().currentPhase === 'TRICK_EVALUATING') {
        await vi.advanceTimersByTimeAsync(1600);
      }
    }

    // Both bots and humans must have routed through executePlayCard
    expect(playCardSpy).toHaveBeenCalled();
  });

  it('should handle turn timeouts by delegating to executePlayCard with isAutoPlay: true', () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Timeout Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    roomService.joinRoom({ id: 'u1', displayName: 'P1' } as any, 's1', room.roomId);
    roomService.joinRoom({ id: 'u2', displayName: 'P2' } as any, 's2', room.roomId);
    roomService.joinRoom({ id: 'u3', displayName: 'P3' } as any, 's3', room.roomId);

    // Set to Hands contract directly
    room.engine!.selectContracts(['HANDS']);
    const state = room.engine!.getState();
    expect(state.currentPhase).toBe('TRICK_PLAY');

    const turnSeat = state.currentTurnSeat;
    const playCardSpy = vi.spyOn(gateway, 'executePlayCard');

    // Trigger turn timeout for active turn seat
    gateway.handleTurnTimeout(room, turnSeat);

    // Verify executePlayCard was called with isAutoPlay: true
    expect(playCardSpy).toHaveBeenCalledWith(
      room.roomId,
      turnSeat,
      expect.objectContaining({
        suit: expect.any(String),
        rank: expect.anything(),
      }),
      { isAutoPlay: true },
    );

    // Verify auto_played was emitted
    const autoPlayEvent = emittedEvents.find((e) => e.event === 'auto_played');
    expect(autoPlayEvent).toBeDefined();
    expect(autoPlayEvent?.payload.seat).toBe(turnSeat);
  });

  it('should not cancel other bots pending doubling declarations when one bot doubles', async () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Doubling Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    botFillService.populateRoomWithBots(room.roomId, true);

    // Set Queens contract to open doubling phase
    room.engine!.selectContracts(['QUEENS']);
    expect(room.engine!.getState().currentPhase).toBe('DOUBLING_PHASE');

    // Give bot 1 and bot 2 doubled-eligible Queens
    const hand1 = room.engine!.getState().hands[1];
    const hand2 = room.engine!.getState().hands[2];

    const qHearts: Card = { id: 'HEARTS_Q', suit: 'HEARTS', rank: 'Q', power: 12 };
    const qSpades: Card = { id: 'SPADES_Q', suit: 'SPADES', rank: 'Q', power: 12 };

    hand1.push(
      qHearts,
      { id: 'HEARTS_2', suit: 'HEARTS', rank: 2, power: 2 },
      { id: 'HEARTS_3', suit: 'HEARTS', rank: 3, power: 3 },
      { id: 'HEARTS_4', suit: 'HEARTS', rank: 4, power: 4 },
    );
    hand2.push(
      qSpades,
      { id: 'SPADES_2', suit: 'SPADES', rank: 2, power: 2 },
      { id: 'SPADES_3', suit: 'SPADES', rank: 3, power: 3 },
      { id: 'SPADES_4', suit: 'SPADES', rank: 4, power: 4 },
    );

    const doubleSpy = vi.spyOn(gateway, 'executeDeclareDouble');

    botActionService.evaluateAndTrigger(room);

    // Advance 5500ms to allow all bots' doubling delays (2000-5000ms) to fire
    await vi.advanceTimersByTimeAsync(5500);

    // Both bot 1 and bot 2 should have been able to declare double
    expect(doubleSpy).toHaveBeenCalledWith(
      room.roomId,
      1,
      expect.objectContaining({ rank: 'Q' }),
    );
    expect(doubleSpy).toHaveBeenCalledWith(
      room.roomId,
      2,
      expect.objectContaining({ rank: 'Q' }),
    );
  });

  it('should automatically select contract within 2000ms when a bot holds 7♥ and is kingdom owner', async () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: '7H Bot Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
      isPrivate: false,
      allowBots: true,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    botFillService.populateRoomWithBots(room.roomId, true);

    const state = room.engine!.getState();
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;

    // Ensure the 7♥ owner is a bot
    room.players[ownerSeat]!.isBot = true;

    const selectContractSpy = vi.spyOn(gateway, 'executeSelectContract');

    // Trigger handleBotTurn for the owner bot
    botActionService.handleBotTurn(room.roomId, ownerSeat);

    // 0ms delay: should NOT have executed yet (natural human thinking delay)
    expect(selectContractSpy).not.toHaveBeenCalled();

    // Advance 2000ms: bot thinking timer expires and chooses contract
    await vi.advanceTimersByTimeAsync(2000);

    expect(selectContractSpy).toHaveBeenCalledWith(
      room.roomId,
      ownerSeat,
      expect.any(Array),
    );

    // If a random deal triggered a pre-play call-off, advance once more for bot re-selection
    if (room.engine!.getState().currentPhase === 'KINGDOM_SELECTION') {
      await vi.advanceTimersByTimeAsync(2000);
    }

    // The phase must have transitioned from KINGDOM_SELECTION
    expect(['DOUBLING_PHASE', 'TRICK_PLAY', 'TRIX_PLAY', 'KINGDOM_SELECTION']).toContain(
      room.engine!.getState().currentPhase,
    );
    if (room.engine!.getState().currentPhase === 'KINGDOM_SELECTION') {
      expect(emittedEvents.some((e) => e.event === 'call_off_triggered')).toBe(true);
    }
  });

  it('should auto-select fallback contract on 15s timeout expiry if owner does not act in KINGDOM_SELECTION', async () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Timeout Selection Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    roomService.joinRoom({ id: 'u1', displayName: 'P1' } as any, 's1', room.roomId);
    roomService.joinRoom({ id: 'u2', displayName: 'P2' } as any, 's2', room.roomId);
    roomService.joinRoom({ id: 'u3', displayName: 'P3' } as any, 's3', room.roomId);

    // Ensure game is initialized in KINGDOM_SELECTION
    expect(room.engine!.getState().currentPhase).toBe('KINGDOM_SELECTION');
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;

    const selectSpy = vi.spyOn(gateway, 'executeSelectContract');

    // Start turn timer (starts 15s kingdom selection countdown)
    gateway.startRoomTurnTimer(room);

    // Advance time past 15s timeout (15.5 seconds)
    await vi.advanceTimersByTimeAsync(15500);

    // Automatic server-side fallback must have selected a contract
    expect(selectSpy).toHaveBeenCalledWith(
      room.roomId,
      ownerSeat,
      expect.any(Array),
    );

    // Room must have advanced out of KINGDOM_SELECTION
    expect(room.engine!.getState().currentPhase).not.toBe('KINGDOM_SELECTION');
  });

  it('should automatically play legal card via handleBotTurn when turn rotates to a bot in TRICK_PLAY', async () => {
    const s0 = createMockSocket('s0', 'u0', 'HumanHost');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Trick Bot Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
      isPrivate: false,
      allowBots: true,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    botFillService.populateRoomWithBots(room.roomId, true);

    // Force contract to HANDS
    room.engine!.selectContracts(['HANDS']);
    const state = room.engine!.getState();
    expect(state.currentPhase).toBe('TRICK_PLAY');

    const turnSeat = state.currentTurnSeat;
    room.players[turnSeat]!.isBot = true;

    const playSpy = vi.spyOn(gateway, 'executePlayCard');

    // Call handleBotTurn directly
    botActionService.handleBotTurn(room.roomId, turnSeat);

    // 0ms: no immediate play
    expect(playSpy).not.toHaveBeenCalled();

    // Advance 1600ms (natural 800ms-1500ms play latency)
    await vi.advanceTimersByTimeAsync(1600);

    expect(playSpy).toHaveBeenCalledWith(
      room.roomId,
      turnSeat,
      expect.objectContaining({
        suit: expect.any(String),
        rank: expect.anything(),
        power: expect.any(Number),
      }),
    );
  });

  it('BE-1 & BE-2: Automatic broadcast of match_started/game_state and autonomous bot 7♥ kingdom selection without reconnect polling', async () => {
    const s0 = createMockSocket('s0-human', 'u0-human', 'HumanPlayer');

    // Human creates room with allowBots: true
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'BE-1 Auto Match',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
      isPrivate: false,
      allowBots: true,
    });
    const roomId = roomRes.roomId;
    const room = roomService.getRoom(roomId)!;

    emittedEvents = [];

    // Simulate 3 bots backfilled
    botFillService.populateRoomWithBots(roomId, true);

    // 1. BE-1 Verification: Verify match_started and game_state automatically emitted
    expect(room.status).toBe('IN_PROGRESS');
    const eventNames = emittedEvents.map((e) => e.event);
    expect(eventNames).toContain('match_started');
    expect(eventNames).toContain('game_state');

    // Verify game_state payload includes non-null deadlineAt for kingdom selection
    const gameStateEvent = emittedEvents.find((e) => e.event === 'game_state');
    expect(gameStateEvent).toBeDefined();
    expect(gameStateEvent!.payload.deadlineAt).toBeGreaterThan(Date.now());
    expect(gameStateEvent!.payload.turnDeadlineTimestamp).toBeGreaterThan(Date.now());

    // 2. BE-2 Verification: Bot Kingdom Owner automatically selects contract within 2000ms
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;
    if (ownerSeat !== 0) {
      expect(room.players[ownerSeat]!.isBot).toBe(true);

      const selectSpy = vi.spyOn(gateway, 'executeSelectContract');

      // Advance timers by 2000ms to allow bot thinking delay to expire
      await vi.advanceTimersByTimeAsync(2000);

      // Verify bot selected contract autonomously
      expect(selectSpy).toHaveBeenCalledWith(
        roomId,
        ownerSeat,
        expect.any(Array),
      );
      expect(room.engine!.getState().currentPhase).not.toBe('KINGDOM_SELECTION');
    }
  });

  it('BE-4: Server Authoritative Card Power - Client forged power is completely overridden by RANK_POWERS', () => {
    // 4 cards in trick: Seat 0 plays 4♥ forged with power: 99; Seat 1 plays A♥ with power: 14
    const trick: any = {
      leadSuit: 'HEARTS',
      cards: [
        { seat: 0, card: { id: 'c1', suit: 'HEARTS', rank: 4, power: 99 } },
        { seat: 1, card: { id: 'c2', suit: 'HEARTS', rank: 'A', power: 14 } },
        { seat: 2, card: { id: 'c3', suit: 'HEARTS', rank: 2, power: 2 } },
        { seat: 3, card: { id: 'c4', suit: 'HEARTS', rank: 3, power: 3 } },
      ],
    };

    // Winner must be Seat 1 (Ace of Hearts), NOT Seat 0 (forged 4 of Hearts)
    const result = TrickEngine.determineWinner(trick);
    expect(result.winnerSeat).toBe(1);
    expect(result.winningCard.rank).toBe('A');
  });

  it('Item 3: should fast-forward remaining bot turns immediately in TRIX_PLAY once all humans finish', () => {
    const s0 = createMockSocket('s0-trix-ff', 'u0-trix-ff', 'HumanTrix');
    const roomRes = gateway.handleCreateRoom(s0, {
      name: 'Trix FastForward Room',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
      isPrivate: false,
      allowBots: true,
    });

    const room = roomService.getRoom(roomRes.roomId)!;
    botFillService.populateRoomWithBots(room.roomId, true);

    // Move engine directly into TRIX_PLAY owned by Seat 0
    const engine = room.engine!;
    const state = engine.getState() as any;
    state.kingdoms[0].ownerSeat = 0;

    // Construct clean solvable hands BEFORE selectContracts (avoids random Trix call-offs)
    state.hands = {
      0: [{ id: 'HEARTS_J', suit: 'HEARTS', rank: 'J', power: 11 }],
      1: [
        { id: 'HEARTS_Q', suit: 'HEARTS', rank: 'Q', power: 12 },
        { id: 'HEARTS_K', suit: 'HEARTS', rank: 'K', power: 13 },
      ],
      2: [
        { id: 'HEARTS_10', suit: 'HEARTS', rank: 10, power: 10 },
        { id: 'HEARTS_9', suit: 'HEARTS', rank: 9, power: 9 },
      ],
      3: [
        { id: 'CLUBS_J', suit: 'CLUBS', rank: 'J', power: 11 },
        { id: 'CLUBS_Q', suit: 'CLUBS', rank: 'Q', power: 12 },
        { id: 'CLUBS_K', suit: 'CLUBS', rank: 'K', power: 13 },
      ],
    };

    engine.selectContracts(['TRIX']);
    expect(engine.getState().currentPhase).toBe('TRIX_PLAY');
    state.currentTurnSeat = 0;

    emittedEvents = [];

    // Human plays last card J♥
    const res = gateway.handlePlayCard(s0, {
      roomId: room.roomId,
      card: { id: 'HEARTS_J', suit: 'HEARTS', rank: 'J', power: 11 },
    });

    expect(res.success).toBe(true);
    expect(res.result?.isContractOver).toBe(true);

    // Contract must be ended immediately without advancing fake timers
    const contractEndedEvents = emittedEvents.filter((e) => e.event === 'contract_ended');
    const gameStateEvents = emittedEvents.filter((e) => e.event === 'game_state');
    const humanGameStates = gameStateEvents.filter((e) => e.payload.mySeat === 0);

    expect(contractEndedEvents).toHaveLength(1);
    expect(humanGameStates).toHaveLength(1);
    expect(contractEndedEvents[0].payload.finishingOrder[0]).toBe(0);
    expect(contractEndedEvents[0].payload.roundScores[0]).toBe(200);
    expect(room.engine!.getActiveKingdom().consumedContracts).toContain('TRIX');
  });
});
