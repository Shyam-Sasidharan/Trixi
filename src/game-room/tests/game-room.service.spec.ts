import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { GameRoomService } from '../services/game-room.service.js';
import { RoomTimerService } from '../services/room-timer.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

describe('GameRoomService & RoomTimerService', () => {
  let roomService: GameRoomService;
  let timerService: RoomTimerService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      matchHistory: { create: vi.fn().mockResolvedValue({ id: 'm1' }) },
      user: { update: vi.fn().mockResolvedValue({}) },
    };

    roomService = new GameRoomService(mockPrisma as PrismaService);
    timerService = new RoomTimerService();
  });

  afterEach(() => {
    timerService.stopAllTimers();
    vi.clearAllTimers();
  });

  it('should create room with host seated at Seat 0 and unique 6-character room code', () => {
    const host = { id: 'host-1', displayName: 'KingHost' };
    const room = roomService.createRoom(host, 'socket-host', {
      name: 'High Rollers',
      gameMode: 'SOLO',
      kingdomType: 'FREE_MERCY',
      turnTime: 20,
    });

    expect(room).toBeDefined();
    expect(room.roomCode.length).toBe(6);
    expect(room.status).toBe('WAITING');
    expect(room.players[0]?.userId).toBe('host-1');
    expect(room.players[0]?.seat).toBe(0);
    expect(room.players[1]).toBeNull();
    expect(room.engine).toBeNull();
  });

  it('should automatically deal cards and start match when 4th player joins', () => {
    const p1 = { id: 'p1', displayName: 'Player 1' };
    const p2 = { id: 'p2', displayName: 'Player 2' };
    const p3 = { id: 'p3', displayName: 'Player 3' };
    const p4 = { id: 'p4', displayName: 'Player 4' };

    const room = roomService.createRoom(p1, 's1', { gameMode: 'SOLO' });
    expect(room.status).toBe('WAITING');

    const res2 = roomService.joinRoom(p2, 's2', room.roomCode);
    expect(res2.seat).toBe(1);
    expect(res2.matchStarted).toBe(false);

    const res3 = roomService.joinRoom(p3, 's3', room.roomCode);
    expect(res3.seat).toBe(2);
    expect(res3.matchStarted).toBe(false);

    const res4 = roomService.joinRoom(p4, 's4', room.roomCode);
    expect(res4.seat).toBe(3);
    expect(res4.matchStarted).toBe(true);

    // Assert match engine initialization
    expect(room.status).toBe('IN_PROGRESS');
    expect(room.engine).toBeDefined();

    // Verify 13 cards dealt to each of the 4 seats
    const state = room.engine!.getState();
    expect(state.hands[0].length).toBe(13);
    expect(state.hands[1].length).toBe(13);
    expect(state.hands[2].length).toBe(13);
    expect(state.hands[3].length).toBe(13);
    expect(state.currentPhase).toBe('KINGDOM_SELECTION');
  });

  it('should reject joining when room already has 4 players', () => {
    const room = roomService.createRoom({ id: 'p1', displayName: 'P1' }, 's1', {});
    roomService.joinRoom({ id: 'p2', displayName: 'P2' }, 's2', room.roomId);
    roomService.joinRoom({ id: 'p3', displayName: 'P3' }, 's3', room.roomId);
    roomService.joinRoom({ id: 'p4', displayName: 'P4' }, 's4', room.roomId);

    expect(() =>
      roomService.joinRoom({ id: 'p5', displayName: 'P5' }, 's5', room.roomId),
    ).toThrow('Room is full');
  });

  it('should handle disconnect and reconnection smoothly', () => {
    const host = { id: 'host-1', displayName: 'Host' };
    const room = roomService.createRoom(host, 'sock-1', {});

    // Disconnect
    const disc = roomService.handleDisconnect('sock-1');
    expect(disc?.roomId).toBe(room.roomId);
    expect(room.players[0]?.isConnected).toBe(false);

    // Reconnect with new socket
    const recon = roomService.handleReconnect('host-1', 'sock-new');
    expect(recon?.seat).toBe(0);
    expect(room.players[0]?.isConnected).toBe(true);
    expect(room.players[0]?.socketId).toBe('sock-new');
  });

  it('should handle turn timer countdown and trigger timeout callback', () => {
    vi.useFakeTimers();

    const ticks: number[] = [];
    let timeoutFired = false;

    timerService.startTurnTimer(
      'room-time',
      0,
      3,
      (tick) => ticks.push(tick.remainingSeconds),
      (roomId, seat) => {
        timeoutFired = true;
      },
    );

    expect(ticks).toEqual([3]);

    // Fast-forward 1 second
    vi.advanceTimersByTime(1000);
    expect(ticks).toEqual([3, 2]);

    // Fast-forward 2 more seconds
    vi.advanceTimersByTime(2000);
    expect(timeoutFired).toBe(true);

    vi.useRealTimers();
  });

  it('should provide fallback card on timeout during TRICK_PLAY', () => {
    const room = roomService.createRoom({ id: 'p1', displayName: 'P1' }, 's1', {});
    roomService.joinRoom({ id: 'p2', displayName: 'P2' }, 's2', room.roomId);
    roomService.joinRoom({ id: 'p3', displayName: 'P3' }, 's3', room.roomId);
    roomService.joinRoom({ id: 'p4', displayName: 'P4' }, 's4', room.roomId);

    const ownerSeat = room.engine!.getActiveKingdom().ownerSeat;
    room.engine!.selectContracts(['HANDS']); // Hands moves directly to TRICK_PLAY

    const fallbackCard = roomService.getFallbackCardToPlay(room, ownerSeat);
    expect(fallbackCard).toBeDefined();
    expect(fallbackCard?.power).toBeGreaterThanOrEqual(2);
  });

  it('should persist human wins, totalScore, coins, XP, and invalidate leaderboard cache even when playing with AI bots or guests', async () => {
    const humanUuid = '11111111-1111-4111-8111-111111111111';
    const botUuid = 'b0700001-0001-4000-8000-000000000001';
    const mockRedis: any = { del: vi.fn().mockResolvedValue(1) };

    const mockPrismaWithFind = {
      matchHistory: { create: vi.fn().mockResolvedValue({ id: 'match-1' }) },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: humanUuid }]),
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const serviceWithDeps = new GameRoomService(
      mockPrismaWithFind as any,
      mockRedis,
    );

    const room = serviceWithDeps.createRoom(
      { id: humanUuid, displayName: 'RealHuman' },
      's0',
      { gameMode: 'SOLO' },
    );
    serviceWithDeps.joinRoom(
      { id: botUuid, displayName: 'Bot 1', isBot: true } as any,
      'bot-s1',
      room.roomId,
    );
    serviceWithDeps.joinRoom(
      { id: 'guest-abc123', displayName: 'Guest Player' },
      's2',
      room.roomId,
    );
    serviceWithDeps.joinRoom(
      { id: 'b0700001-0002-4000-8000-000000000002', displayName: 'Bot 2', isBot: true } as any,
      'bot-s3',
      room.roomId,
    );

    // Simulate final match scores where Seat 0 (human) wins with +240
    const engineState = room.engine!.getState() as any;
    engineState.scores = { 0: 240, 1: 100, 2: -50, 3: 50 };

    await serviceWithDeps.saveMatchHistory(room);

    // 1. Registered human user stats updated via upsert (+120 coins, +50 xp, +1 win, +240 totalScore)
    expect(mockPrismaWithFind.user.update).toHaveBeenCalledTimes(1);
    expect(mockPrismaWithFind.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: humanUuid },
        data: expect.objectContaining({
          xp: { increment: 50 },
          coins: { increment: 120 },
          stats: {
            upsert: expect.objectContaining({
              create: expect.objectContaining({
                gamesPlayed: 1,
                wins: 1,
                losses: 0,
                soloWins: 1,
                totalScore: 240,
              }),
              update: expect.objectContaining({
                gamesPlayed: { increment: 1 },
                wins: { increment: 1 },
                soloWins: { increment: 1 },
                totalScore: { increment: 240 },
              }),
            }),
          },
        }),
      }),
    );

    // 2. MatchHistory participants ONLY include verified registered human (excludes bots & guests)
    expect(mockPrismaWithFind.matchHistory.create).toHaveBeenCalledTimes(1);
    const createArg = mockPrismaWithFind.matchHistory.create.mock.calls[0][0];
    expect(createArg.data.participants.create).toHaveLength(1);
    expect(createArg.data.participants.create[0]).toMatchObject({
      seatIndex: 0,
      userId: humanUuid,
      finalScore: 240,
      isWinner: true,
    });

    // 3. Global leaderboard Redis cache invalidated
    expect(mockRedis.del).toHaveBeenCalledWith('leaderboard:global');
  });

  it('should persist Team Mode wins based on combined team scores and survive matchHistory.create failure', async () => {
    const human0 = '22222222-2222-4222-8222-222222222222';
    const human2 = '33333333-3333-4333-8333-333333333333';
    const mockRedis: any = { del: vi.fn().mockResolvedValue(1) };

    const mockPrismaTeam = {
      matchHistory: { create: vi.fn().mockRejectedValue(new Error('DB constraint error')) },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: human0 }, { id: human2 }]),
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const serviceTeam = new GameRoomService(mockPrismaTeam as any, mockRedis);
    const room = serviceTeam.createRoom(
      { id: human0, displayName: 'Team1_A' },
      's0',
      { gameMode: 'TEAM' },
    );
    serviceTeam.joinRoom({ id: 'guest-opp1', displayName: 'Opp1' }, 's1', room.roomId);
    serviceTeam.joinRoom({ id: human2, displayName: 'Team1_B' }, 's2', room.roomId);
    serviceTeam.joinRoom({ id: 'guest-opp2', displayName: 'Opp2' }, 's3', room.roomId);

    // Team 1 (Seats 0+2 = 120 + 80 = 200) beats Team 2 (Seats 1+3 = 150 + (-20) = 130)
    // Even though Seat 1 has highest individual score (150), Team 1 won!
    const engineState = room.engine!.getState() as any;
    engineState.scores = { 0: 120, 1: 150, 2: 80, 3: -20 };

    await serviceTeam.saveMatchHistory(room);

    // Both Team 1 human members receive a teamWin and +120 coins despite matchHistory.create throwing
    expect(mockPrismaTeam.user.update).toHaveBeenCalledTimes(2);
    expect(mockPrismaTeam.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: human0 },
        data: expect.objectContaining({
          coins: { increment: 120 },
          stats: {
            upsert: expect.objectContaining({
              update: expect.objectContaining({
                wins: { increment: 1 },
                teamWins: { increment: 1 },
                totalScore: { increment: 120 },
              }),
            }),
          },
        }),
      }),
    );
    expect(mockPrismaTeam.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: human2 },
        data: expect.objectContaining({
          coins: { increment: 120 },
          stats: {
            upsert: expect.objectContaining({
              update: expect.objectContaining({
                wins: { increment: 1 },
                teamWins: { increment: 1 },
                totalScore: { increment: 80 },
              }),
            }),
          },
        }),
      }),
    );
    expect(mockRedis.del).toHaveBeenCalledWith('leaderboard:global');
  });
});
