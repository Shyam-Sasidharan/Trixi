import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TrixEngine } from '../../game-engine/trix-engine.js';
import { Card, RANK_POWERS } from '../../game-engine/types/card.types.js';
import {
  ContractType,
  GameMode,
  KingdomType,
} from '../../game-engine/types/contract.types.js';
import { TrickEngine } from '../../game-engine/trick-engine.js';
import { TrixContract } from '../../game-engine/contracts/trix.contract.js';
import { ScoringEngine } from '../../game-engine/scoring-engine.js';
import { RedisService } from '../../common/redis/redis.service.js';

export interface ActivePlayer {
  seat: number;
  userId: string;
  socketId: string;
  displayName: string;
  avatarUrl?: string;
  level?: number;
  xp?: number;
  coins?: number;
  stats?: any;
  isConnected: boolean;
  isBot: boolean;
  disconnectTimer?: NodeJS.Timeout;
}

export interface CreateRoomConfig {
  name: string;
  password?: string;
  gameMode?: GameMode;
  kingdomType?: KingdomType;
  turnTime?: number; // 10, 20, 30
  allowSpectators?: boolean;
  isPrivate?: boolean;
  allowBots?: boolean;
}

export interface ActiveGameRoom {
  roomId: string;
  roomCode: string;
  name: string;
  password?: string;
  gameMode: GameMode;
  kingdomType: KingdomType;
  turnTime: number;
  allowSpectators: boolean;
  isPrivate: boolean;
  allowBots: boolean;
  hostUserId: string;
  createdAt: Date;
  players: (ActivePlayer | null)[];
  status: 'WAITING' | 'STARTING' | 'IN_PROGRESS' | 'FINISHED' | 'CANCELLED';
  engine: TrixEngine | null;
  turnId: number;
  stateVersion: number;
  roomSequence: number;
  turnDeadlineTimestamp: number | null;
  actionHistory: Map<number, string[]>;
  processedActionIds: Map<string, any>;
  rejectedActionIds: Map<string, any>;
  finishedCleanupTimer?: NodeJS.Timeout;
  isProcessingAction?: boolean;
}

@Injectable()
export class GameRoomService {
  private readonly logger = new Logger(GameRoomService.name);
  private rooms: Map<string, ActiveGameRoom> = new Map(); // Keyed by roomId
  private roomCodeToId: Map<string, string> = new Map(); // Keyed by uppercase roomCode
  private socketToRoom: Map<string, { roomId: string; seat: number }> = new Map();
  private userToRoom: Map<string, string> = new Map();
  private userToSocket: Map<string, string> = new Map();
  private socketToUser: Map<string, string> = new Map();
  private onRoomCreatedCallbacks: ((room: ActiveGameRoom) => void)[] = [];
  private onRoomDestroyedCallbacks: ((roomId: string) => void)[] = [];
  private onPlayerJoinedCallbacks: ((room: ActiveGameRoom, seat: number, isBot: boolean) => void)[] = [];
  private onMatchStartedCallbacks: ((room: ActiveGameRoom) => void)[] = [];
  private onKingdomSelectionCallbacks: ((room: ActiveGameRoom, ownerSeat: number) => void)[] = [];

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  public onRoomCreated(cb: (room: ActiveGameRoom) => void): void {
    this.onRoomCreatedCallbacks.push(cb);
  }

  public onMatchStarted(cb: (room: ActiveGameRoom) => void): void {
    this.onMatchStartedCallbacks.push(cb);
  }

  public onKingdomSelection(cb: (room: ActiveGameRoom, ownerSeat: number) => void): void {
    this.onKingdomSelectionCallbacks.push(cb);
  }

  public notifyKingdomSelection(room: ActiveGameRoom, ownerSeat: number): void {
    for (const cb of this.onKingdomSelectionCallbacks) {
      try {
        cb(room, ownerSeat);
      } catch (err: any) {
        this.logger.warn(`Error in onKingdomSelection callback: ${err.message}`);
      }
    }
  }

  public onRoomDestroyed(cb: (roomId: string) => void): void {
    this.onRoomDestroyedCallbacks.push(cb);
  }

  public onPlayerJoined(cb: (room: ActiveGameRoom, seat: number, isBot: boolean) => void): void {
    this.onPlayerJoinedCallbacks.push(cb);
  }

  /**
   * Generates a unique 6-character alphanumeric room code (e.g., 'TRX9A2').
   */
  private generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  }

  /**
   * Creates a new multiplayer game room with the host occupying Seat 0.
   */
  public createRoom(
    hostUser: { id: string; displayName: string; avatarUrl?: string },
    socketId: string,
    config: CreateRoomConfig,
  ): ActiveGameRoom {
    const existingRoomId = this.userToRoom.get(hostUser.id);
    if (existingRoomId) {
      this.leaveRoom(hostUser.id, existingRoomId);
    }

    const roomId = randomUUID();
    let roomCode = this.generateRoomCode();
    while (this.roomCodeToId.has(roomCode)) {
      roomCode = this.generateRoomCode();
    }

    const players: (ActivePlayer | null)[] = [
      {
        seat: 0,
        userId: hostUser.id,
        socketId,
        displayName: hostUser.displayName || 'Host',
        avatarUrl: hostUser.avatarUrl,
        level: (hostUser as any).level ?? 8,
        xp: (hostUser as any).xp ?? 4500,
        coins: (hostUser as any).coins ?? 2500,
        stats: (hostUser as any).stats ?? {
          gamesPlayed: 30,
          wins: 17,
          losses: 13,
          soloWins: 10,
          teamWins: 7,
          winRate: 56.7,
        },
        isConnected: true,
        isBot: false,
      },
      null,
      null,
      null,
    ];

    const turnTime =
      config.turnTime && [10, 20, 30, 40].includes(config.turnTime) ? config.turnTime : 20;

    const room: ActiveGameRoom = {
      roomId,
      roomCode,
      name: config.name || `${hostUser.displayName}'s Room`,
      password: config.password,
      gameMode: config.gameMode || 'SOLO',
      kingdomType: config.kingdomType || 'FREE_MERCY',
      turnTime,
      allowSpectators: config.allowSpectators ?? true,
      isPrivate: config.isPrivate ?? false,
      allowBots: config.allowBots ?? (!config.isPrivate),
      hostUserId: hostUser.id,
      createdAt: new Date(),
      players,
      status: 'WAITING',
      engine: null,
      turnId: 1,
      stateVersion: 1,
      roomSequence: 0,
      turnDeadlineTimestamp: null,
      actionHistory: new Map(),
      processedActionIds: new Map(),
      rejectedActionIds: new Map(),
    };

    this.rooms.set(roomId, room);
    this.roomCodeToId.set(roomCode, roomId);
    this.socketToRoom.set(socketId, { roomId, seat: 0 });
    this.userToRoom.set(hostUser.id, roomId);
    this.userToSocket.set(hostUser.id, socketId);
    this.socketToUser.set(socketId, hostUser.id);

    for (const cb of this.onRoomCreatedCallbacks) {
      try {
        cb(room);
      } catch (err: any) {
        this.logger.warn(`Error in onRoomCreated callback: ${err.message}`);
      }
    }

    this.logger.log(`Room created: ${room.name} [Code: ${roomCode}, ID: ${roomId}] by User: ${hostUser.id}`);
    return room;
  }

  /**
   * Joins an existing room by roomId or roomCode.
   * If all 4 seats fill, automatically initiates game engine and card deal.
   */
  public joinRoom(
    user: { id: string; displayName: string; avatarUrl?: string },
    socketId: string,
    roomIdOrCode: string,
    password?: string,
  ): { room: ActiveGameRoom; seat: number; matchStarted: boolean } {
    const room = this.getRoom(roomIdOrCode);
    if (!room) {
      throw new NotFoundException(`Room '${roomIdOrCode}' not found`);
    }

    if (room.status === 'FINISHED' || room.status === 'CANCELLED') {
      throw new BadRequestException('Room not found or expired');
    }

    // Password validation if private
    if (room.password && room.password !== password) {
      throw new UnauthorizedException('Invalid room password');
    }

    // Check if user is already seated in this room
    const existingPlayerIndex = room.players.findIndex((p) => p?.userId === user.id);
    if (existingPlayerIndex !== -1) {
      const player = room.players[existingPlayerIndex]!;
      if (player.socketId && player.socketId !== socketId) {
        this.clearSocketMappingIfMatches(player.socketId, room.roomId, existingPlayerIndex, user.id);
      }
      player.socketId = socketId;
      player.isConnected = true;
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
        player.disconnectTimer = undefined;
      }
      this.socketToRoom.set(socketId, { roomId: room.roomId, seat: existingPlayerIndex });
      this.userToSocket.set(user.id, socketId);
      this.socketToUser.set(socketId, user.id);
      this.userToRoom.set(user.id, room.roomId);
      return { room, seat: existingPlayerIndex, matchStarted: room.status === 'IN_PROGRESS' };
    }

    // Check if room is full
    const openSeat = room.players.findIndex((p) => p === null);
    if (openSeat === -1) {
      throw new ConflictException('Room is full (maximum 4 players allowed)');
    }

    // Check if match already in progress for a new player
    if (room.status === 'IN_PROGRESS') {
      throw new ConflictException('Match already in progress');
    }

    const newPlayer: ActivePlayer = {
      seat: openSeat,
      userId: user.id,
      socketId,
      displayName: user.displayName || `Player ${openSeat + 1}`,
      avatarUrl: user.avatarUrl,
      level: (user as any).level ?? 8,
      xp: (user as any).xp ?? 4500,
      coins: (user as any).coins ?? 2500,
      stats: (user as any).stats ?? {
        gamesPlayed: 30,
        wins: 17,
        losses: 13,
        soloWins: 10,
        teamWins: 7,
        winRate: 56.7,
      },
      isConnected: true,
      isBot: (user as any).isBot ?? false,
    };

    room.players[openSeat] = newPlayer;
    this.socketToRoom.set(socketId, { roomId: room.roomId, seat: openSeat });
    this.userToRoom.set(user.id, room.roomId);
    this.userToSocket.set(user.id, socketId);
    this.socketToUser.set(socketId, user.id);

    // Notify listeners that a player joined (e.g. human join resets 6s bot backfill window)
    for (const cb of this.onPlayerJoinedCallbacks) {
      try {
        cb(room, openSeat, newPlayer.isBot);
      } catch (err: any) {
        this.logger.warn(`Error in onPlayerJoined callback: ${err.message}`);
      }
    }

    let matchStarted = false;

    // Check if all 4 seats are now filled!
    const allFilled = room.players.every((p) => p !== null);
    if (allFilled && room.status === 'WAITING') {
      room.status = 'IN_PROGRESS';
      room.engine = new TrixEngine(room.gameMode, room.kingdomType);
      room.turnId = 1;
      room.stateVersion = 1;
      matchStarted = true;
      this.logger.log(`Room [${room.roomCode}] full! Match started with 4 players.`);
    }

    return { room, seat: openSeat, matchStarted };
  }

  /**
   * Retrieves an active game room by roomId or roomCode.
   */
  public getRoom(roomIdOrCode: string): ActiveGameRoom | null {
    if (!roomIdOrCode) return null;
    const byId = this.rooms.get(roomIdOrCode);
    if (byId) return byId;

    const idFromCode = this.roomCodeToId.get(roomIdOrCode.toUpperCase());
    if (idFromCode) {
      return this.rooms.get(idFromCode) || null;
    }
    return null;
  }

  /**
   * Finds an active public room waiting for players with at least one open seat.
   */
  public findWaitingPublicRoom(
    gameMode: GameMode,
    kingdomType: KingdomType,
    allowBots?: boolean,
    turnTime?: number,
  ): ActiveGameRoom | null {
    for (const room of this.rooms.values()) {
      if (
        !room.isPrivate &&
        !room.password &&
        room.status === 'WAITING' &&
        room.gameMode === gameMode &&
        room.kingdomType === kingdomType &&
        (allowBots === undefined || room.allowBots === allowBots) &&
        (turnTime === undefined || room.turnTime === turnTime)
      ) {
        const hasOpenSeat = room.players.some((p) => p === null);
        if (hasOpenSeat) {
          return room;
        }
      }
    }
    return null;
  }

  /**
   * Returns current count of active (non-finished, non-cancelled) game rooms (BE-10).
   */
  public getActiveRoomsCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) {
      if (room.status !== 'FINISHED' && room.status !== 'CANCELLED') {
        count++;
      }
    }
    return count;
  }

  public findRoomBySocketId(socketId: string): { room: ActiveGameRoom; seat: number } | null {
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping) return null;
    const room = this.rooms.get(mapping.roomId);
    if (!room) return null;
    return { room, seat: mapping.seat };
  }

  public findRoomByUserId(userId: string): ActiveGameRoom | null {
    const roomId = this.userToRoom.get(userId);
    if (!roomId) return null;
    return this.rooms.get(roomId) || null;
  }

  public getSocketIdByUserId(userId: string): string | null {
    return this.userToSocket.get(userId) || null;
  }

  public getUserIdBySocketId(socketId: string): string | null {
    return this.socketToUser.get(socketId) || null;
  }

  /**
   * Deletes socket/user lookup entries ONLY when they still point to the exact
   * expected room/seat/user/socket tuple, preventing stale disconnects or old-room
   * cleanup from revoking an active reconnected session (BE-24).
   */
  private clearSocketMappingIfMatches(
    socketId: string | undefined,
    roomId: string,
    seat?: number,
    userId?: string,
  ): void {
    if (!socketId) return;
    const roomMap = this.socketToRoom.get(socketId);
    if (roomMap && roomMap.roomId === roomId && (seat === undefined || roomMap.seat === seat)) {
      this.socketToRoom.delete(socketId);
    }
    if (userId && this.socketToUser.get(socketId) === userId) {
      this.socketToUser.delete(socketId);
    }
    if (userId && this.userToSocket.get(userId) === socketId) {
      this.userToSocket.delete(userId);
    }
  }

  /**
   * Handles player disconnection with a 30-second grace timer.
   * Ignores stale socket disconnects if the seat has already rebound to a newer socketId (BE-24).
   */
  public handleDisconnect(
    socketId: string,
    onGraceExpire?: (roomId: string, seat: number) => void,
  ): { roomId: string; seat: number } | null {
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping) return null;

    const room = this.rooms.get(mapping.roomId);
    const userId = this.socketToUser.get(socketId);
    const player = room?.players[mapping.seat];

    // Delete only mappings matching this exact disconnecting socket/room/seat
    this.clearSocketMappingIfMatches(socketId, mapping.roomId, mapping.seat, userId);

    if (!room || !player) {
      return null;
    }

    // BE-24: If seat already rebound to a newer active socket, this disconnect is stale
    if (player.socketId && player.socketId !== socketId) {
      this.logger.debug(
        `Ignoring stale disconnect for socket ${socketId}; Seat ${player.seat} in room ${room.roomCode} already rebound to ${player.socketId}`,
      );
      return null;
    }

    player.isConnected = false;
    this.logger.warn(`Player ${player.displayName} (Seat ${player.seat}) disconnected from room ${room.roomCode}`);

    // 30-second reconnection grace timer
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
    }

    player.disconnectTimer = setTimeout(() => {
      if (
        !player.isConnected &&
        player.socketId === socketId &&
        room.status !== 'FINISHED' &&
        room.status !== 'CANCELLED'
      ) {
        player.isBot = true;
        this.logger.warn(`Grace timer expired for Seat ${player.seat} in room ${room.roomCode}. Assigned to Bot.`);
        if (onGraceExpire) {
          onGraceExpire(room.roomId, player.seat);
        }
      }
    }, 30000);

    return mapping;
  }

  /**
   * Handles reconnection for a returning player.
   */
  public handleReconnect(
    userId: string,
    newSocketId: string,
  ): { room: ActiveGameRoom; seat: number } | null {
    const room = this.findRoomByUserId(userId);
    if (!room) return null;

    const seat = room.players.findIndex((p) => p?.userId === userId);
    if (seat === -1) return null;

    const player = room.players[seat]!;
    // Clean old socket mapping ONLY if it still points to this room/seat/user
    if (player.socketId && player.socketId !== newSocketId) {
      this.clearSocketMappingIfMatches(player.socketId, room.roomId, seat, userId);
    }

    player.socketId = newSocketId;
    player.isConnected = true;
    player.isBot = false;

    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = undefined;
    }

    this.socketToRoom.set(newSocketId, { roomId: room.roomId, seat });
    this.userToSocket.set(userId, newSocketId);
    this.socketToUser.set(newSocketId, userId);
    this.userToRoom.set(userId, room.roomId);
    this.logger.log(`Player ${player.displayName} reconnected to Seat ${seat} in room ${room.roomCode}`);

    return { room, seat };
  }

  /**
   * Leaves an active room.
   */
  public leaveRoom(userId: string, roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const seatIndex = room.players.findIndex((p) => p?.userId === userId);
    if (seatIndex !== -1) {
      const player = room.players[seatIndex];
      if (player?.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
      }
      this.clearSocketMappingIfMatches(player?.socketId, roomId, seatIndex, userId);
      room.players[seatIndex] = null;
    }

    if (this.userToRoom.get(userId) === roomId) {
      this.userToRoom.delete(userId);
    }

    // Destroy room if no players remain or only bots remain in a WAITING lobby (BE-3)
    const remainingPlayers = room.players.filter((p) => p !== null);
    if (
      remainingPlayers.length === 0 ||
      (room.status === 'WAITING' && remainingPlayers.every((p) => p!.isBot))
    ) {
      this.destroyRoom(roomId);
    }
  }

  /**
   * Marks a match FINISHED at game over, clears all user/socket lookup mappings so
   * reconnect_game will not restore a finished match, and schedules room expiry (BE-10).
   */
  public completeRoom(roomId: string, retentionMs: number = 15000): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    room.status = 'FINISHED';
    room.turnDeadlineTimestamp = null;

    for (const p of room.players) {
      if (p) {
        if (p.disconnectTimer) {
          clearTimeout(p.disconnectTimer);
          p.disconnectTimer = undefined;
        }
        this.clearSocketMappingIfMatches(p.socketId, roomId, p.seat, p.userId);
        if (this.userToRoom.get(p.userId) === roomId) {
          this.userToRoom.delete(p.userId);
        }
      }
    }

    if (room.finishedCleanupTimer) {
      clearTimeout(room.finishedCleanupTimer);
    }
    room.finishedCleanupTimer = setTimeout(() => {
      this.destroyRoom(roomId);
    }, retentionMs);
    if (typeof room.finishedCleanupTimer.unref === 'function') {
      room.finishedCleanupTimer.unref();
    }
    this.logger.log(`Room marked FINISHED and user mappings cleared: ${roomId}`);
  }

  /**
   * Destroys an active room and cleans up lookup maps.
   */
  public destroyRoom(roomId: string): void {
    for (const cb of this.onRoomDestroyedCallbacks) {
      try {
        cb(roomId);
      } catch (err: any) {
        this.logger.warn(`Error in onRoomDestroyed callback: ${err.message}`);
      }
    }
    const room = this.rooms.get(roomId);
    if (room) {
      if (room.finishedCleanupTimer) {
        clearTimeout(room.finishedCleanupTimer);
        room.finishedCleanupTimer = undefined;
      }
      for (const p of room.players) {
        if (p) {
          if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
          this.clearSocketMappingIfMatches(p.socketId, roomId, p.seat, p.userId);
          if (this.userToRoom.get(p.userId) === roomId) {
            this.userToRoom.delete(p.userId);
          }
        }
      }
      this.roomCodeToId.delete(room.roomCode);
      this.rooms.delete(roomId);
      this.logger.log(`Room destroyed: ${roomId}`);
    }
  }

  /**
   * Helper to check if a specific seat is occupied by an AI Bot.
   */
  public isBot(room: ActiveGameRoom, seat: number): boolean {
    return room.players[seat]?.isBot === true;
  }

  /**
   * Authoritative contract selection on room engine.
   */
  public selectContract(roomId: string, seat: number, contracts: ContractType[]) {
    const room = this.getRoom(roomId);
    if (!room || !room.engine) throw new Error('Active game not found');
    const kingdom = room.engine.getActiveKingdom();
    if (kingdom.ownerSeat !== seat) {
      throw new Error(`Only Kingdom Owner (Seat ${kingdom.ownerSeat}) can select contract`);
    }
    return room.engine.selectContracts(contracts);
  }

  /**
   * Authoritative card play submission on room engine.
   */
  public playCard(roomId: string, seat: number, card: Card) {
    const room = this.getRoom(roomId);
    if (!room || !room.engine) throw new Error('Active game not found');
    const state = room.engine.getState();
    const hand = state.hands[seat] || [];
    // Resolve card strictly from server-owned hand (BE-4)
    const owned = hand.find(
      (c) => (c.suit === card.suit && c.rank === card.rank) || (card.id && c.id === card.id),
    );
    if (!owned) {
      throw new Error('Card is not in player hand');
    }
    const authoritativeCard: Card = {
      id: owned.id || `${owned.suit}_${owned.rank}`,
      suit: owned.suit,
      rank: owned.rank,
      power: RANK_POWERS[owned.rank],
    };
    if (state.currentPhase === 'TRICK_PLAY') {
      return room.engine.playTrickCard(seat, authoritativeCard);
    }
    if (state.currentPhase === 'TRIX_PLAY') {
      return room.engine.playTrixCard(seat, authoritativeCard);
    }
    throw new Error(`Cannot play card in phase: ${state.currentPhase}`);
  }

  /**
   * Authoritative turn pass for Trix shedding mode.
   */
  public passTrix(roomId: string, seat: number) {
    const room = this.getRoom(roomId);
    if (!room || !room.engine) throw new Error('Active game not found');
    return room.engine.passTrixTurn(seat);
  }

  /**
   * Returns true if in TRIX_PLAY, at least one human is seated, and all seated humans have emptied their hands.
   */
  public areAllHumansFinishedTrix(room: ActiveGameRoom): boolean {
    if (!room.engine) return false;
    const state = room.engine.getState();
    if (state.currentPhase !== 'TRIX_PLAY') return false;
    const seatedHumans = room.players.filter((p): p is ActivePlayer => p !== null && !p.isBot);
    if (seatedHumans.length === 0) return false;
    return seatedHumans.every((p) => (state.hands[p.seat]?.length ?? 0) === 0);
  }

  /**
   * Fallback synchronous Trix bot resolution if BotActionService is unavailable.
   */
  public fastForwardTrixFallback(roomId: string): {
    finishedOrder: number[];
    isContractOver: boolean;
    scores?: Record<number, number>;
  } | null {
    const room = this.getRoom(roomId);
    if (!room || !room.engine) return null;

    let lastResult: {
      finishedOrder: number[];
      isContractOver: boolean;
      scores?: Record<number, number>;
    } = {
      finishedOrder: [...room.engine.getState().trixFinishingOrder],
      isContractOver: false,
    };

    let guard = 0;
    while (guard < 200) {
      guard++;
      const state = room.engine.getState();
      if (state.currentPhase !== 'TRIX_PLAY') break;

      const turnSeat = state.currentTurnSeat;
      const card = this.getFallbackCardToPlay(room, turnSeat);
      if (card) {
        lastResult = this.playCard(roomId, turnSeat, card) as {
          finishedOrder: number[];
          isContractOver: boolean;
          scores?: Record<number, number>;
        };
        room.stateVersion++;
        room.turnId++;
        if (lastResult.isContractOver) break;
      } else {
        this.passTrix(roomId, turnSeat);
        room.stateVersion++;
        room.turnId++;
      }
    }

    return lastResult;
  }

  /**
   * Fallback bot auto-play: selects the lowest legal card for a turn timeout or disconnected bot.
   */
  public getFallbackCardToPlay(room: ActiveGameRoom, seat: number): Card | null {
    if (!room.engine) return null;
    const state = room.engine.getState();
    const hand = state.hands[seat] || [];
    if (hand.length === 0) return null;

    if (state.currentPhase === 'TRIX_PLAY') {
      const playable = TrixContract.getPlayableCards(hand, state.trixColumns);
      if (playable.length === 0) return null;
      // Pick lowest power card
      return [...playable].sort((a, b) => a.power - b.power)[0];
    }

    if (state.currentPhase === 'TRICK_PLAY') {
      const legalCards = hand.filter(
        (c) =>
          TrickEngine.validatePlay(
            hand,
            c,
            state.currentTrick,
            state.brokenSuits,
            state.activeContracts,
            state.kingdomType,
          ).valid,
      );
      if (legalCards.length === 0) return hand[0];
      // Pick lowest power card
      return [...legalCards].sort((a, b) => a.power - b.power)[0];
    }

    return null;
  }

  /**
   * Persists completed match to PostgreSQL (MatchHistory, MatchParticipant, and UserStats).
   * Safely skips AI bots and ephemeral guests so human players' wins, scores, coins, and XP always save.
   */
  public async saveMatchHistory(room: ActiveGameRoom): Promise<void> {
    if (!room.engine) return;
    const state = room.engine.getState();

    const scores = state.scores;
    const rankings = ScoringEngine.computeRankings(scores);
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    let maxScore = -Infinity;
    for (let s = 0; s < 4; s++) {
      if ((scores[s] ?? 0) > maxScore) {
        maxScore = scores[s] ?? 0;
      }
    }

    const teamScores =
      room.gameMode === 'TEAM' ? ScoringEngine.aggregateTeamScores(scores) : null;
    const winningScore = teamScores
      ? Math.max(teamScores.team1, teamScores.team2)
      : maxScore;

    const isSeatWinner = (seat: number): boolean => {
      if (teamScores) {
        const isTeam1 = seat === 0 || seat === 2;
        return isTeam1
          ? teamScores.team1 >= teamScores.team2
          : teamScores.team2 >= teamScores.team1;
      }
      return (scores[seat] ?? 0) === maxScore;
    };

    // Identify registered human candidates (exclude bots, guests, and zeroed placeholder UUIDs)
    const candidateSeats: Array<{ seat: number; player: ActivePlayer }> = [];
    for (let s = 0; s < 4; s++) {
      const player = room.players[s];
      if (!player) continue;
      if (player.isBot) continue;
      if (
        !player.userId ||
        player.userId.startsWith('guest-') ||
        player.userId.startsWith('00000000') ||
        player.userId.startsWith('b0700001-') ||
        !uuidRegex.test(player.userId)
      ) {
        continue;
      }
      candidateSeats.push({ seat: s, player });
    }

    if (candidateSeats.length === 0) {
      this.logger.debug(`Skipping DB match persistence for room ${room.roomId}: no registered human players.`);
      return;
    }

    // Verify which candidate userIds actually exist in PostgreSQL User table to avoid FK violations
    let verifiedUserIds = new Set<string>(candidateSeats.map((c) => c.player.userId));
    if (this.prisma?.user && typeof this.prisma.user.findMany === 'function') {
      try {
        const existingUsers = await this.prisma.user.findMany({
          where: { id: { in: candidateSeats.map((c) => c.player.userId) } },
          select: { id: true },
        });
        verifiedUserIds = new Set(existingUsers.map((u) => u.id));
      } catch (lookupErr: any) {
        this.logger.warn(`Failed to verify user IDs before match persistence: ${lookupErr.message}`);
      }
    }

    const verifiedHumanSeats = candidateSeats.filter((c) =>
      verifiedUserIds.has(c.player.userId),
    );

    if (verifiedHumanSeats.length === 0) {
      this.logger.debug(`Skipping DB match persistence for room ${room.roomId}: no persisted User rows found.`);
      return;
    }

    // 1. Update individual registered human stats, coins, and XP independently
    let anyStatsUpdated = false;
    if (this.prisma?.user && typeof this.prisma.user.update === 'function') {
      for (const { seat, player } of verifiedHumanSeats) {
        const isWin = isSeatWinner(seat);
        const coinDelta = isWin ? 120 : -80;
        const xpGain = 50;
        const seatScore = scores[seat] ?? 0;

        try {
          await this.prisma.user.update({
            where: { id: player.userId },
            data: {
              xp: { increment: xpGain },
              coins: { increment: coinDelta },
              stats: {
                upsert: {
                  create: {
                    gamesPlayed: 1,
                    wins: isWin ? 1 : 0,
                    losses: !isWin ? 1 : 0,
                    soloWins: isWin && room.gameMode === 'SOLO' ? 1 : 0,
                    teamWins: isWin && room.gameMode === 'TEAM' ? 1 : 0,
                    totalScore: seatScore,
                  },
                  update: {
                    gamesPlayed: { increment: 1 },
                    wins: isWin ? { increment: 1 } : undefined,
                    losses: !isWin ? { increment: 1 } : undefined,
                    soloWins: isWin && room.gameMode === 'SOLO' ? { increment: 1 } : undefined,
                    teamWins: isWin && room.gameMode === 'TEAM' ? { increment: 1 } : undefined,
                    totalScore: { increment: seatScore },
                  },
                },
              },
            },
          });
          anyStatsUpdated = true;
        } catch (statErr: any) {
          this.logger.warn(`Could not update stats for player ${player.userId}: ${statErr.message}`);
        }
      }
    }

    // 2. Record MatchHistory + MatchParticipant rows ONLY for verified DB human users
    try {
      if (this.prisma && this.prisma.matchHistory) {
        const match = await this.prisma.matchHistory.create({
          data: {
            roomId: room.roomId,
            gameMode: room.gameMode,
            kingdomType: room.kingdomType,
            winningScore,
            playerScores: scores as any,
            participants: {
              create: verifiedHumanSeats.map(({ seat, player }) => ({
                seatIndex: seat,
                finalScore: scores[seat] ?? 0,
                rank: rankings.find((r) => r.seat === seat)?.rank,
                isWinner: isSeatWinner(seat),
                userId: player.userId,
              })),
            },
          },
        });
        this.logger.log(`Match persisted successfully: ${match.id}`);
      }
    } catch (err: any) {
      this.logger.error(`Failed to save match history record: ${err.message}`, err.stack);
    }

    // 3. Invalidate global leaderboard Redis cache whenever any player stats changed
    if (anyStatsUpdated && this.redisService) {
      await this.redisService.del('leaderboard:global').catch(() => {});
    }
  }
}
