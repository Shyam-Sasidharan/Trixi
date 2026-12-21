import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { GameRoomModule } from '../game-room.module.js';
import { RedisService } from '../../common/redis/redis.service.js';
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

  it('BE-4 (Trix & Doubling), BE-5 (Prod JWT secret), BE-8 (15s selection timeout), BE-13 (timeout auto_passed), BE-19 (pass_trix retry)', async () => {
    // 1. BE-4 Trix + Doubling ignore forged power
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
    state.currentPhase = 'DOUBLING_PHASE';
    state.activeContracts = ['QUEENS'];
    state.hands[1] = [makeCard('HEARTS', 'Q')];
    const dblRes = gateway.handleDeclareDouble(s1, {
      roomId: r.roomId,
      card: { id: 'HEARTS_Q', suit: 'HEARTS', rank: 'Q', power: 999 },
    });
    expect(dblRes.success).toBe(true);
    expect(state.doubledCards[0].power).toBe(RANK_POWERS['Q']);

    // 2. BE-4 Trix play resolves server power
    state.currentPhase = 'TRIX_PLAY';
    state.activeContracts = ['TRIX'];
    state.currentTurnSeat = 0;
    state.hands[0] = [makeCard('SPADES', 'J'), makeCard('SPADES', '2')];
    const trixPlay = gateway.handlePlayCard(s0, {
      roomId: r.roomId,
      card: { id: 'SPADES_J', suit: 'SPADES', rank: 'J', power: 1 },
    });
    expect(trixPlay.success).toBe(true);
    expect(trixPlay.card?.power).toBe(RANK_POWERS['J']);

    // 3. BE-13 timeout pass emits auto_passed (isAutoPass: true)
    state.currentTurnSeat = 3;
    state.hands[3] = [makeCard('CLUBS', '2')];
    emittedEvents = [];
    gateway.handleTurnTimeout(room, 3);
    const autoPassEvt = emittedEvents.find((e) => e.event === 'auto_passed');
    expect(autoPassEvt?.payload.isAutoPass).toBe(true);

    // 4. BE-19 pass_trix rejected actionId never returns success on retry
    state.currentTurnSeat = 2;
    state.hands[2] = [makeCard('CLUBS', 'J')]; // has legal Jack -> pass forbidden
    const badPass1 = gateway.handlePassTrix(s2, { roomId: r.roomId, actionId: 'bad-pass-1' });
    expect(badPass1.success).toBe(false);
    const badPass2 = gateway.handlePassTrix(s2, { roomId: r.roomId, actionId: 'bad-pass-1' });
    expect(badPass2.success).toBe(false);

    // 5. BE-5 rejects token verification in production when JWT_SECRET is missing
    const prevNodeEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;
      const prodSock: any = {
        id: 'prod-1',
        data: {},
        emit: vi.fn(),
        disconnect: vi.fn(),
        handshake: { auth: { token: 'some.token.here' }, headers: {}, query: {} },
      };
      await gateway.handleConnection(prodSock);
      expect(prodSock.emit).toHaveBeenCalledWith(
        'unauthorized',
        expect.objectContaining({ code: 'UNAUTHORIZED' }),
      );
      expect(prodSock.disconnect).toHaveBeenCalledWith(true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
    }

    // 6. BE-8 15s human selection timer auto-selects when idle
    const r2 = gateway.handleCreateRoom(createMockSocket('h0', 'hu0', 'H0'), { isPrivate: true });
    gateway.handleJoinRoom(createMockSocket('h1', 'hu1', 'H1'), { roomIdOrCode: r2.roomId });
    gateway.handleJoinRoom(createMockSocket('h2', 'hu2', 'H2'), { roomIdOrCode: r2.roomId });
    gateway.handleJoinRoom(createMockSocket('h3', 'hu3', 'H3'), { roomIdOrCode: r2.roomId });
    const room2 = roomService.getRoom(r2.roomId)!;
    expect(room2.engine!.getState().currentPhase).toBe('KINGDOM_SELECTION');
    expect(room2.turnDeadlineTimestamp).toBeGreaterThan(Date.now());
    vi.advanceTimersByTime(15500);
    expect(room2.engine!.getState().currentPhase).not.toBe('KINGDOM_SELECTION');
  });

  it('BE-6 (HTTP E2E): Nest HTTP server serves /rooms/validate, /invite, and /.well-known routes cleanly', async () => {
    vi.useRealTimers();
    const moduleRef = await Test.createTestingModule({
      imports: [GameRoomModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        matchHistory: { create: vi.fn().mockResolvedValue({ id: 'm-http' }) },
        user: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn().mockResolvedValue({}) },
      })
      .overrideProvider(RedisService)
      .useValue({ getClient: vi.fn().mockReturnValue(null) })
      .overrideProvider(JwtService)
      .useValue(new JwtService({ secret: 'test-secret' }))
      .compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const httpRoomService = moduleRef.get(GameRoomService);
    const created = httpRoomService.createRoom({ id: 'http-u0', displayName: 'HTTP Host' }, 'http-s0', {
      name: 'HTTP Room',
      isPrivate: true,
    });

    await request(app.getHttpServer())
      .get(`/rooms/validate/${created.roomCode}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.exists).toBe(true);
        expect(res.body.roomCode).toBe(created.roomCode);
      });

    await request(app.getHttpServer())
      .get('/rooms/validate/UNKNOWN')
      .expect(200)
      .expect((res) => {
        expect(res.body.exists).toBe(false);
        expect(res.body.valid).toBe(false);
      });

    await request(app.getHttpServer())
      .get(`/invite/${created.roomCode}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.exists).toBe(true);
      });

    await request(app.getHttpServer())
      .get('/.well-known/assetlinks.json')
      .expect(200)
      .expect((res) => {
        expect(Array.isArray(res.body)).toBe(true);
      });

    await request(app.getHttpServer())
      .get('/.well-known/apple-app-site-association')
      .expect(200)
      .expect((res) => {
        expect(res.body.applinks).toBeDefined();
      });

    moduleRef.get(RoomTimerService).stopAllTimers();
    await app.close();
  });

  it('Guest Reconnect Resume (21 Dec Priority): original guest resumes seat via signed guestToken while unauthorized guest cannot hijack', async () => {
    const guest1: any = {
      id: 'g-sock-1',
      data: {},
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: {}, headers: {}, query: { displayName: 'GuestOne' } },
    };

    await gateway.handleConnection(guest1);
    const guestSessionCall = guest1.emit.mock.calls.find((c: any[]) => c[0] === 'guest_session');
    expect(guestSessionCall).toBeDefined();
    const { guestId, guestToken } = guestSessionCall[1];
    expect(guestId.startsWith('guest-')).toBe(true);
    expect(typeof guestToken).toBe('string');

    const createRes = gateway.handleCreateRoom(guest1, { isPrivate: true });
    expect((createRes as any).guestToken).toBe(guestToken);
    gateway.handleJoinRoom(createMockSocket('p1', 'u1', 'P1'), { roomIdOrCode: createRes.roomId });
    gateway.handleJoinRoom(createMockSocket('p2', 'u2', 'P2'), { roomIdOrCode: createRes.roomId });
    gateway.handleJoinRoom(createMockSocket('p3', 'u3', 'P3'), { roomIdOrCode: createRes.roomId });

    // Original guest socket drops
    gateway.handleDisconnect(guest1);

    // 1. Unauthorized tokenless attacker spoofing guestId in query CANNOT hijack seat
    const attacker: any = {
      id: 'g-sock-attacker',
      data: {},
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: {}, headers: {}, query: { userId: guestId } },
    };
    await gateway.handleConnection(attacker);
    const attackerRecon = gateway.handleReconnectGame(attacker, { roomId: createRes.roomId });
    expect(attackerRecon.success).toBe(false);

    // 2. Attacker passing tampered guestToken CANNOT hijack seat
    const forgedRes = gateway.handleReconnectGame(attacker, {
      roomId: createRes.roomId,
      guestToken: `${guestToken}tampered`,
    });
    expect(forgedRes.success).toBe(false);
    expect((forgedRes as any).code).toBe('UNAUTHORIZED');

    // 3. Original guest reconnects via handshake auth.guestToken and reclaims Seat 0
    const guest1Reconn: any = {
      id: 'g-sock-2',
      data: {},
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: { guestToken }, headers: {}, query: {} },
    };
    await gateway.handleConnection(guest1Reconn);
    expect(guest1Reconn.data.userId).toBe(guestId);

    const reconOk = gateway.handleReconnectGame(guest1Reconn, { roomId: createRes.roomId });
    expect(reconOk.success).toBe(true);
    expect(reconOk.restored).toBe(true);
    expect(reconOk.seat).toBe(0);

    // 4. Guest reconnect passing guestToken directly inside reconnect_game payload also works
    gateway.handleDisconnect(guest1Reconn);
    const freshSock: any = {
      id: 'g-sock-3',
      data: {},
      join: vi.fn(),
      leave: vi.fn(),
      emit: vi.fn(),
      disconnect: vi.fn(),
      handshake: { auth: {}, headers: {}, query: {} },
    };
    await gateway.handleConnection(freshSock);
    const reconViaPayload = gateway.handleReconnectGame(freshSock, {
      roomId: createRes.roomId,
      guestToken,
    });
    expect(reconViaPayload.success).toBe(true);
    expect(reconViaPayload.seat).toBe(0);
  });

  it('BE-24: stale socket disconnect and old-room cleanup never revoke an active reconnected socketToRoom mapping', () => {
    const s0Old = createMockSocket('sock-old', 'u0', 'P0');
    const s1 = createMockSocket('sock-1', 'u1', 'P1');
    const s2 = createMockSocket('sock-2', 'u2', 'P2');
    const s3 = createMockSocket('sock-3', 'u3', 'P3');

    const r = gateway.handleCreateRoom(s0Old, { isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    state.currentPhase = 'TRICK_PLAY';
    state.activeContracts = ['HANDS'];
    state.currentTurnSeat = 0;
    state.hands[0] = [makeCard('HEARTS', '5'), makeCard('HEARTS', '6')];

    // Concurrent reconnect: new socket S0New binds Seat 0 BEFORE S0Old's disconnect event arrives
    const s0New = createMockSocket('sock-new', 'u0', 'P0');
    const reconRes = gateway.handleReconnectGame(s0New, { roomId: r.roomId });
    expect(reconRes.success).toBe(true);

    // Delayed disconnect fires for stale S0Old
    gateway.handleDisconnect(s0Old);

    // S0New must remain connected, NOT be flipped to bot after 30s, and retain play_card authorization
    expect(room.players[0]!.isConnected).toBe(true);
    expect(room.players[0]!.socketId).toBe('sock-new');
    expect(roomService.findRoomBySocketId('sock-new')?.seat).toBe(0);

    vi.advanceTimersByTime(31000);
    expect(room.players[0]!.isBot).toBe(false);

    const playRes = gateway.handlePlayCard(s0New, {
      roomId: r.roomId,
      card: state.hands[0][0],
    });
    expect(playRes.success).toBe(true);
  });

  it('BE-17 Team Ties: exact team tie sets isTie=true, winnerSeats=[0,1,2,3], and awards shared wins in saveMatchHistory', async () => {
    const u0 = '11111111-1111-4111-8111-111111111111';
    const u1 = '22222222-2222-4222-8222-222222222222';
    const u2 = '33333333-3333-4333-8333-333333333333';
    const u3 = '44444444-4444-4444-8444-444444444444';

    const mockPrismaTie: any = {
      matchHistory: { create: vi.fn().mockResolvedValue({ id: 'tie-match' }) },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: u0 }, { id: u1 }, { id: u2 }, { id: u3 }]),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const tieRoomService = new GameRoomService(mockPrismaTie);
    const tieGateway = new GameGateway(tieRoomService, timerService, jwtService);
    const tieEvents: Array<{ event: string; payload: any }> = [];
    tieGateway.server = {
      to: vi.fn().mockReturnValue({
        emit: vi.fn().mockImplementation((event: string, payload: any) => {
          tieEvents.push({ event, payload });
        }),
      }),
      emit: vi.fn(),
    } as any;

    const r = tieGateway.handleCreateRoom(createMockSocket('t0', u0, 'P0'), {
      gameMode: 'TEAM',
      isPrivate: true,
    });
    tieGateway.handleJoinRoom(createMockSocket('t1', u1, 'P1'), { roomIdOrCode: r.roomId });
    tieGateway.handleJoinRoom(createMockSocket('t2', u2, 'P2'), { roomIdOrCode: r.roomId });
    tieGateway.handleJoinRoom(createMockSocket('t3', u3, 'P3'), { roomIdOrCode: r.roomId });

    const room = tieRoomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    // Team 1 (0+2 = 150 - 50 = 100) === Team 2 (1+3 = 120 - 20 = 100)
    state.scores = { 0: 150, 1: 120, 2: -50, 3: -20 };
    state.currentPhase = 'GAME_OVER';

    (tieGateway as any).handleContractEnd(room, { 0: 0, 1: 0, 2: 0, 3: 0 });
    await vi.waitFor(() => {
      expect(mockPrismaTie.matchHistory.create).toHaveBeenCalledTimes(1);
    });

    const gameOverEvt = tieEvents.find((e) => e.event === 'game_over');
    expect(gameOverEvt?.payload.teamScores).toEqual({ team1: 100, team2: 100 });
    expect(gameOverEvt?.payload.isTie).toBe(true);
    expect(gameOverEvt?.payload.winnerSeats).toEqual([0, 1, 2, 3]);

    const participants = mockPrismaTie.matchHistory.create.mock.calls[0][0].data.participants.create;
    expect(participants).toHaveLength(4);
    expect(participants.every((p: any) => p.isWinner === true)).toBe(true);
  });

  it('BE-18 & BE-22 Controlled Live Sweep: Free Mercy DIAMONDS alone and CRAZY_COMPLEX sweep via Gateway reset owner turn seat cleanly', () => {
    const diamondRanks: Card['rank'][] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    const build13Tricks = (): CollectedTrick[] =>
      diamondRanks.map((rank, i) => ({
        seat: 2,
        trick: {
          leadSuit: 'DIAMONDS',
          cards: [
            { seat: 2, card: makeCard('DIAMONDS', rank) },
            { seat: 1, card: makeCard('CLUBS', diamondRanks[i] === 'Q' ? '2' : diamondRanks[i]) },
            { seat: 0, card: makeCard('SPADES', '2') },
            { seat: 3, card: makeCard('HEARTS', '2') },
          ],
        },
      }));

    // Controlled Gateway sweep in CRAZY_COMPLEX (all 4 negatives cancelled & contract remains unconsumed)
    const s0 = createMockSocket('sw0', 'su0', 'S0');
    const s1 = createMockSocket('sw1', 'su1', 'S1');
    const s2 = createMockSocket('sw2', 'su2', 'S2');
    const s3 = createMockSocket('sw3', 'su3', 'S3');
    const r = gateway.handleCreateRoom(s0, { kingdomType: 'CRAZY_COMPLEX', isPrivate: true });
    gateway.handleJoinRoom(s1, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s2, { roomIdOrCode: r.roomId });
    gateway.handleJoinRoom(s3, { roomIdOrCode: r.roomId });

    const room = roomService.getRoom(r.roomId)!;
    const state = (room.engine as any).state;
    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;
    const tricks = build13Tricks();

    state.activeContracts = ['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS'];
    state.currentPhase = 'TRICK_PLAY';
    state.trickHistory = tricks.slice(0, 12);
    state.scores = { 0: 100, 1: 0, 2: 0, 3: 0 };
    state.currentTurnSeat = 3;
    state.currentTrick = { leadSuit: 'DIAMONDS', cards: tricks[12].trick.cards.slice(0, 3) };
    state.hands[3] = [tricks[12].trick.cards[3].card];

    emittedEvents = [];
    const lastPlay = gateway.handlePlayCard(s3, {
      roomId: r.roomId,
      card: tricks[12].trick.cards[3].card,
    });
    expect(lastPlay.success).toBe(true);

    // After 1500ms trick evaluation display delay, sweep rolls back all scores, leaves contracts unconsumed, and resets turnSeat to ownerSeat
    vi.advanceTimersByTime(1550);
    expect(state.scores[0]).toBe(100);
    expect(state.scores[2]).toBe(0);
    expect(room.engine!.getActiveKingdom().consumedContracts).toEqual([]);
    expect(state.currentPhase).toBe('KINGDOM_SELECTION');
    expect(state.currentTurnSeat).toBe(ownerSeat);
    expect(emittedEvents.some((e) => e.event === 'contract_ended')).toBe(true);
  });
});
