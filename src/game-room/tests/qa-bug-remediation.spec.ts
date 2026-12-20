import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { GameGateway } from '../game.gateway.js';
import {
  GameRoomController,
  InviteController,
  WellKnownController,
} from '../game-room.controller.js';
import { GameRoomService } from '../services/game-room.service.js';
import { RoomTimerService } from '../services/room-timer.service.js';
import { PlayerViewSerializer } from '../serializers/player-view.serializer.js';
import { BotFillService } from '../../bot/bot-fill.service.js';
import { BotActionService } from '../../bot/bot-action.service.js';
import { BotBrainService } from '../../bot/bot-brain.service.js';
import { TrixEngine } from '../../game-engine/trix-engine.js';
import { ScoringEngine } from '../../game-engine/scoring-engine.js';
import { DoublingManager } from '../../game-engine/doubling.js';
import { Card, RANK_POWERS, Suit } from '../../game-engine/types/card.types.js';
import { CollectedTrick } from '../../game-engine/types/engine.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';

function makeCard(suit: Suit, rank: Card['rank'], extras?: Partial<Card>): Card {
  return {
    id: `${suit}_${rank}`,
    suit,
    rank,
    power: RANK_POWERS[rank],
    ...extras,
  };
}

describe('QA Bug Report Remediation Suite (BE-3..BE-23)', () => {
  let gateway: GameGateway;
  let roomService: GameRoomService;
  let timerService: RoomTimerService;
  let botFillService: BotFillService;
  let botActionService: BotActionService;
  let botBrainService: BotBrainService;
  let jwtService: JwtService;
  let emittedEvents: Array<{ target: string; event: string; payload: any }>;

  beforeEach(() => {
    vi.useFakeTimers();
    emittedEvents = [];

    const mockPrisma = {
      matchHistory: { create: vi.fn().mockResolvedValue({ id: 'm1' }) },
      user: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;

    roomService = new GameRoomService(mockPrisma);
    timerService = new RoomTimerService();
    botBrainService = new BotBrainService();
    botFillService = new BotFillService(roomService);
    botActionService = new BotActionService(botBrainService, roomService);
    botActionService.setTestMode(true);
    jwtService = new JwtService({ secret: 'test-secret' });

    gateway = new GameGateway(
      roomService,
      timerService,
      jwtService,
      botActionService,
      botFillService,
    );

    gateway.server = {
      to: vi.fn().mockImplementation((target: string) => ({
        emit: vi.fn().mockImplementation((event: string, payload: any) => {
          emittedEvents.push({ target, event, payload });
        }),
      })),
      emit: vi.fn().mockImplementation((event: string, payload: any) => {
        emittedEvents.push({ target: '*', event, payload });
      }),
    } as any;

    botFillService.setGateway(gateway);
    botActionService.setGateway(gateway);
  });

  afterEach(() => {
    timerService.stopAllTimers();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function createMockSocket(id: string, userId: string, displayName: string): any {
    return {
      id,
      data: {
        user: { id: userId, email: `${userId}@trix.com`, displayName },
      },
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: {}, headers: {}, query: {} },
    };
  }

  it('BE-3: leave_queue preserves bot backfill for remaining human in WAITING room and cleans abandoned room', async () => {
    const sA = createMockSocket('sock-a', 'user-a', 'Player A');
    const sB = createMockSocket('sock-b', 'user-b', 'Player B');

    const resA = await gateway.handleQuickPlay(sA, { allowBots: true });
    const roomId = resA.roomId!;
    gateway.handleJoinRoom(sB, { roomIdOrCode: roomId });

    // Player B leaves queue while Player A remains waiting
    const leaveB = await gateway.handleLeaveQueue(sB);
    expect(leaveB.success).toBe(true);

    const roomAfterB = roomService.getRoom(roomId);
    expect(roomAfterB).not.toBeNull();
    expect(roomAfterB!.players.filter((p) => p && !p.isBot)).toHaveLength(1);

    // Advance timers (+6s backfill start + +6s + +12s + +18s bot stagger) -> match starts for Player A
    vi.advanceTimersByTime(30000);
    expect(roomService.getRoom(roomId)!.status).toBe('IN_PROGRESS');
    expect(emittedEvents.some((e) => e.event === 'match_started' && e.payload.roomId === roomId)).toBe(true);

    // Separate abandoned room: last human leaves -> room destroyed
    const sC = createMockSocket('sock-c', 'user-c', 'Player C');
    const resC = await gateway.handleQuickPlay(sC, { allowBots: true });
    const roomIdC = resC.roomId!;
    await gateway.handleLeaveQueue(sC);
    expect(roomService.getRoom(roomIdC)).toBeNull();
  });

  it('BE-4: server ignores client-sent power overrides and resolves cards strictly from server hand', () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const engine = room.engine!;
    const state = (engine as any).state;
    state.currentPhase = 'TRICK_PLAY';
    state.activeContracts = ['HANDS'];
    state.currentTurnSeat = 0;

    state.hands[0] = [makeCard('HEARTS', '4')];
    state.hands[1] = [makeCard('HEARTS', 'A')];
    state.hands[2] = [makeCard('HEARTS', '2')];
    state.hands[3] = [makeCard('HEARTS', '3')];

    const sockets = [s0, s1, s2, s3];
    // Seat 0 sends forged power=999 on 4♥
    const p0 = gateway.handlePlayCard(sockets[0], {
      roomId: r.roomId,
      card: { id: 'HEARTS_4', suit: 'HEARTS', rank: '4', power: 999 },
    });
    expect(p0.success).toBe(true);
    expect(p0.card?.power).toBe(RANK_POWERS['4']);

    // Counter-clockwise turn order: 0 -> 3 -> 2 -> 1
    gateway.handlePlayCard(sockets[3], { roomId: r.roomId, card: state.hands[3][0] });
    gateway.handlePlayCard(sockets[2], { roomId: r.roomId, card: state.hands[2][0] });
    const p1 = gateway.handlePlayCard(sockets[1], { roomId: r.roomId, card: state.hands[1][0] });

    expect((p1.result as any).trickWinner).toBe(1); // Ace of Hearts beats tampered 4 of Hearts
  });

  it('BE-5: rejects invalid JWTs and ignores query-supplied guest userIds', async () => {
    const rawSocket1: any = {
      id: 'raw-1',
      data: {},
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: { token: 'invalid.jwt.token' }, headers: {}, query: {} },
    };

    await gateway.handleConnection(rawSocket1);
    expect(rawSocket1.emit).toHaveBeenCalledWith(
      'unauthorized',
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    );
    expect(rawSocket1.disconnect).toHaveBeenCalledWith(true);

    // Tokenless socket tries to impersonate another guest via query.userId
    const rawSocket2: any = {
      id: 'raw-2',
      data: {},
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: {}, headers: {}, query: { userId: 'guest-victim-123' } },
    };

    await gateway.handleConnection(rawSocket2);
    expect(rawSocket2.data.userId).toBeDefined();
    expect(rawSocket2.data.userId).not.toBe('guest-victim-123');
    expect(rawSocket2.data.userId.startsWith('guest-')).toBe(true);
    expect(rawSocket2.data.isAuthenticated).toBe(false);
  });

  it('BE-6: room validation, invite, and app-association routes return structured JSON instead of 404', () => {
    const roomController = new GameRoomController(roomService);
    const inviteController = new InviteController(roomService);
    const wellKnownController = new WellKnownController();

    const s0 = createMockSocket('s0', 'u0', 'Host');
    const created = gateway.handleCreateRoom(s0, { isPrivate: true, password: 'secret' });

    const validRes = roomController.validateRoomByPrefix(created.roomCode);
    expect(validRes.exists).toBe(true);
    expect(validRes.valid).toBe(true);
    expect(validRes.roomCode).toBe(created.roomCode);
    expect(validRes.requiresPassword).toBe(true);
    expect(validRes.canJoin).toBe(true);

    const inviteRes = inviteController.validateInvite(created.roomCode);
    expect(inviteRes.exists).toBe(true);

    const unknownRes = roomController.validateRoomByPrefix('NOPE99');
    expect(unknownRes.exists).toBe(false);
    expect(unknownRes.valid).toBe(false);

    const assetLinks = wellKnownController.getAssetLinks();
    expect(Array.isArray(assetLinks)).toBe(true);
    expect(assetLinks[0].target.namespace).toBe('android_app');

    const apple = wellKnownController.getAppleAppSiteAssociation();
    expect(apple.applinks.details[0].paths).toContain('/invite/*');
  });

  it('BE-9: leave_queue refuses to delete an active IN_PROGRESS seat', async () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    expect(roomService.getRoom(r.roomId)!.status).toBe('IN_PROGRESS');

    const res = await gateway.handleLeaveQueue(s1);
    expect(res.success).toBe(false);
    expect(res.code).toBe('MATCH_IN_PROGRESS');

    // Seat remains intact and recoverable
    const recon = gateway.handleReconnectGame(s1, { roomId: r.roomId });
    expect(recon.success).toBe(true);
    expect(recon.seat).toBe(1);
  });

  it('BE-10: finished rooms are marked FINISHED, cleared from activeRooms/reconnect, and expire', () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    state.currentPhase = 'GAME_OVER';

    (gateway as any).handleContractEnd(room, { 0: 0, 1: 0, 2: 0, 3: 0 });

    expect(room.status).toBe('FINISHED');
    expect(roomService.getActiveRoomsCount()).toBe(0);

    const recon = gateway.handleReconnectGame(s0, {});
    expect(recon.success).toBe(false);

    vi.advanceTimersByTime(16000);
    expect(roomService.getRoom(r.roomId)).toBeNull();
  });

  it('BE-11: Free Mercy rejects unknown contract names and duplicates', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    expect(() => engine.selectContracts(['NOT_A_CONTRACT' as any])).toThrow(/Invalid contract type/);
    expect(() => engine.selectContracts(['QUEENS', 'QUEENS'])).toThrow(/Duplicate/);
  });

  it('BE-13 & BE-14: manual pass emits player_passed (not auto_passed) and human one-card emits once', () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    state.currentPhase = 'TRIX_PLAY';
    state.activeContracts = ['TRIX'];
    state.currentTurnSeat = 0;

    // Seat 0 has 2 cards and 1 legal play -> drops to 1 card -> triggers one_card_alert & one_card_announcement
    state.hands[0] = [makeCard('HEARTS', 'J'), makeCard('CLUBS', '2')];
    // Seat 3 (next counter-clockwise) has only 2 of Spades -> must pass
    state.hands[3] = [makeCard('SPADES', '2')];

    emittedEvents = [];
    const playRes = gateway.handlePlayCard(s0, {
      roomId: r.roomId,
      card: state.hands[0][0],
    });
    expect(playRes.success).toBe(true);
    expect(emittedEvents.filter((e) => e.event === 'one_card_announcement')).toHaveLength(1);
    expect(emittedEvents.filter((e) => e.event === 'one_card_alert')).toHaveLength(1);

    // Manual pass by Seat 3
    emittedEvents = [];
    const passRes = gateway.handlePassTrix(s3, { roomId: r.roomId });
    expect(passRes.success).toBe(true);
    expect(emittedEvents.some((e) => e.event === 'player_passed')).toBe(true);
    expect(emittedEvents.some((e) => e.event === 'auto_passed')).toBe(false);
  });

  it('BE-15 & BE-16: quick_play honors requested turnTime and broadcastMaskedState advances roomSequence', async () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const qp1 = await gateway.handleQuickPlay(s0, { turnTime: 10, allowBots: false });
    expect(qp1.turnTime).toBe(10);
    expect(roomService.getRoom(qp1.roomId!)!.turnTime).toBe(10);

    // Different turnTime creates its own compatible room instead of mismatched 10s room
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const qp2 = await gateway.handleQuickPlay(s1, { turnTime: 30, allowBots: false });
    expect(qp2.roomId).not.toBe(qp1.roomId);
    expect(qp2.turnTime).toBe(30);

    // roomSequence monotonically increases across events and broadcastMaskedState
    const room = roomService.getRoom(qp1.roomId!)!;
    room.engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const beforeSeq = room.roomSequence;
    gateway.broadcastMaskedState(qp1.roomId!);
    const gameStateEvt = emittedEvents.find((e) => e.event === 'game_state' && e.target === 's0');
    expect(gameStateEvt?.payload.roomSequence).toBeGreaterThan(beforeSeq);
  });

  it('BE-18 & BE-22: 13-Diamond sweep only rolls back when Diamonds is active, preserves Free Mercy non-Diamond scores, and resets turn seat', () => {
    const diamondRanks: Card['rank'][] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    const tricks: CollectedTrick[] = diamondRanks.map((rank, i) => ({
      seat: 1,
      trick: {
        leadSuit: 'DIAMONDS',
        cards: [
          { seat: 1, card: makeCard('DIAMONDS', rank) },
          { seat: 2, card: makeCard('CLUBS', diamondRanks[i] === 'Q' ? '2' : diamondRanks[i]) },
          { seat: 3, card: makeCard('SPADES', '2') },
          { seat: 0, card: makeCard('HEARTS', '2') },
        ],
      },
    }));

    // 1. No Diamonds active -> isSweepRollback MUST be false
    const nonDiamonds = ScoringEngine.calculateNegativeScores(tricks, ['QUEENS'], 'SOLO', 'FREE_MERCY');
    expect(nonDiamonds.isSweepRollback).toBe(false);

    // 2. Engine with Free Mercy partial combo (DIAMONDS + HANDS) preserves HANDS score, consumes HANDS, replays DIAMONDS, and resets turn seat to owner
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = (engine as any).state;
    const ownerSeat = engine.getActiveKingdom().ownerSeat;
    state.activeContracts = ['DIAMONDS', 'HANDS'];
    state.currentPhase = 'TRICK_PLAY';
    state.currentTurnSeat = (ownerSeat + 2) % 4;
    state.trickHistory = tricks.slice(0, 12);
    state.currentTrick = {
      leadSuit: 'DIAMONDS',
      cards: tricks[12].trick.cards,
    };

    const evaluated = engine.evaluateTrick();
    const advance = engine.clearTrickAndAdvance(evaluated.winnerSeat);
    expect(advance.contractEnded).toBe(true);

    // HANDS (-15 * 13 = -195) preserved for sweeper seat 1; HANDS consumed; DIAMONDS unconsumed for replay!
    expect(state.scores[1]).toBe(-195);
    expect(engine.getActiveKingdom().consumedContracts).toContain('HANDS');
    expect(engine.getActiveKingdom().consumedContracts).not.toContain('DIAMONDS');
    expect(state.currentPhase).toBe('KINGDOM_SELECTION');
    expect(state.currentTurnSeat).toBe(ownerSeat); // BE-22
  });

  it('BE-19: rejected actionId never returns success on retry', () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    state.currentPhase = 'TRICK_PLAY';
    state.activeContracts = ['HANDS'];
    state.currentTurnSeat = 0;

    // Seat 1 acts out of turn with an actionId -> rejected
    const badRes1 = gateway.handlePlayCard(s1, {
      roomId: r.roomId,
      card: state.hands[1][0],
      actionId: 'bad-action-1',
    });
    expect(badRes1.success).toBe(false);

    // Retry same actionId -> MUST NOT succeed
    const badRes2 = gateway.handlePlayCard(s1, {
      roomId: r.roomId,
      card: state.hands[1][0],
      actionId: 'bad-action-1',
    });
    expect(badRes2.success).toBe(false);
  });

  it('BE-20: call-off restarts 15-second selection deadline', () => {
    const s0 = createMockSocket('s0', 'u0', 'P0');
    const s1 = createMockSocket('s1', 'u1', 'P1');
    const s2 = createMockSocket('s2', 'u2', 'P2');
    const s3 = createMockSocket('s3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;
    room.turnDeadlineTimestamp = Date.now() - 5000; // simulate old deadline

    // Give Seat (owner + 1) solitary King of Hearts to force call-off
    const victimSeat = (ownerSeat + 1) % 4;
    state.hands[victimSeat] = [
      makeCard('HEARTS', 'K'),
      ...state.hands[victimSeat].filter((c: Card) => c.suit !== 'HEARTS'),
    ];
    while (state.hands[victimSeat].length < 13) {
      state.hands[victimSeat].push(makeCard('CLUBS', '2'));
    }

    const res = gateway.executeSelectContract(r.roomId, ownerSeat, ['KING_OF_HEARTS']);
    expect(res.isCalledOff).toBe(true);
    expect(room.turnDeadlineTimestamp).toBeGreaterThan(Date.now());
  });

  it('BE-21: Kingdom owner cannot double King of Hearts (engine, serializer, bot)', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = (engine as any).state;
    const ownerSeat = engine.getActiveKingdom().ownerSeat;
    const otherSeat = (ownerSeat + 1) % 4;

    state.currentPhase = 'DOUBLING_PHASE';
    state.activeContracts = ['KING_OF_HEARTS'];
    state.hands[ownerSeat] = [
      makeCard('HEARTS', 'K'),
      makeCard('HEARTS', 'A'),
      makeCard('HEARTS', 'Q'),
      makeCard('HEARTS', 'J'),
      makeCard('HEARTS', '10'),
    ];
    state.hands[otherSeat] = [makeCard('HEARTS', 'K')];

    expect(
      DoublingManager.canPlayerDoubleCard(
        ownerSeat,
        makeCard('HEARTS', 'K'),
        state.hands[ownerSeat],
        ['KING_OF_HEARTS'],
        ownerSeat,
      ),
    ).toBe(false);

    expect(() => engine.doubleCard(ownerSeat, makeCard('HEARTS', 'K'))).toThrow();

    // Serializer excludes K♥ from canDoubleCards for Kingdom Owner
    const ownerView = PlayerViewSerializer.serialize(state, ownerSeat, 'room-1');
    expect(ownerView.canDoubleCards.some((c) => c.suit === 'HEARTS' && c.rank === 'K')).toBe(false);

    // BotBrain skips K♥ doubling when isKingdomOwner = true
    expect(botBrainService.decideDoubling(state.hands[ownerSeat], ['KING_OF_HEARTS'], true)).toHaveLength(0);
    expect(botBrainService.decideDoubling(state.hands[ownerSeat], ['KING_OF_HEARTS'], false)).toHaveLength(1);
  });

  it('BE-23: reconnect/masked snapshot includes public trickHistory and capturedSummaryBySeat without leaking hidden hands', () => {
    const engine = new TrixEngine('SOLO', 'FREE_MERCY');
    const state = (engine as any).state;
    state.currentPhase = 'TRICK_PLAY';
    state.activeContracts = ['QUEENS', 'KING_OF_HEARTS'];
    state.trickHistory = [
      {
        seat: 2,
        trick: {
          leadSuit: 'HEARTS',
          cards: [
            { seat: 0, card: makeCard('HEARTS', '5') },
            { seat: 1, card: makeCard('HEARTS', 'Q') },
            { seat: 2, card: makeCard('HEARTS', 'A') },
            { seat: 3, card: makeCard('HEARTS', 'K') },
          ],
        },
      },
    ];

    const view = PlayerViewSerializer.serialize(state, 0, 'room-1');
    expect(view.trickHistory).toHaveLength(1);
    expect(view.capturedSummaryBySeat[2].tricksWon).toBe(1);
    expect(view.capturedSummaryBySeat[2].capturedQueens).toHaveLength(1);
    expect(view.capturedSummaryBySeat[2].hasKingOfHearts).toBe(true);
    expect((view.opponents[0] as any).cards).toBeUndefined();
  });
});
