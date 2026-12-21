import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  forwardRef,
  Inject,
  Logger,
  Optional,
  NotFoundException,
  ConflictException,
  UnauthorizedException,
  OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { GameRoomService, ActiveGameRoom, ActivePlayer } from './services/game-room.service.js';
import { RoomTimerService, TimerTickEvent } from './services/room-timer.service.js';
import { PlayerViewSerializer, PlayerSeatInfo } from './serializers/player-view.serializer.js';
import { ALL_CONTRACTS, ContractType, GameMode, KingdomType } from '../game-engine/types/contract.types.js';
import { Card, RANK_POWERS } from '../game-engine/types/card.types.js';
import { ScoringEngine } from '../game-engine/scoring-engine.js';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { TrickEngine } from '../game-engine/trick-engine.js';
import { TrixContract } from '../game-engine/contracts/trix.contract.js';
import { BotActionService } from '../bot/bot-action.service.js';
import { BotFillService } from '../bot/bot-fill.service.js';
import { MatchmakingService } from '../matchmaking/matchmaking.service.js';

interface SocketUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  level?: number;
  coins?: number;
  stats?: any;
}

@WebSocketGateway({
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  allowUpgrades: true,
  pingTimeout: 30000,
  pingInterval: 10000,
  connectTimeout: 20000,
  maxHttpBufferSize: 1e6,
})
export class GameGateway implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, OnModuleInit {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(GameGateway.name);
  private roomLocks: Map<string, Promise<any>> = new Map();
  private socketToRooms: Map<string, Set<string>> = new Map();

  constructor(
    public readonly gameRoomService: GameRoomService,
    private readonly roomTimerService: RoomTimerService,
    private readonly jwtService: JwtService,
    @Optional()
    @Inject(forwardRef(() => BotActionService))
    private botActionService?: BotActionService,
    @Optional()
    @Inject(forwardRef(() => BotFillService))
    private botFillService?: BotFillService,
    @Optional()
    @Inject(forwardRef(() => MatchmakingService))
    private readonly matchmakingService?: MatchmakingService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    if (this.botActionService && typeof this.botActionService.setGateway === 'function') {
      this.botActionService.setGateway(this);
    }
    if (this.botFillService && typeof this.botFillService.setGateway === 'function') {
      this.botFillService.setGateway(this);
    }
    if (this.matchmakingService && typeof this.matchmakingService.setGateway === 'function') {
      this.matchmakingService.setGateway(this);
    }

    if (this.gameRoomService && typeof this.gameRoomService.onRoomDestroyed === 'function') {
      this.gameRoomService.onRoomDestroyed((roomId) => {
        this.roomTimerService.stopTimer(roomId);
        this.getBotActionService()?.cancelPendingActions(roomId);
      });
    }
  }

  public getBotActionService(): BotActionService | undefined {
    if ((!this.botActionService || typeof this.botActionService.handleBotTurn !== 'function') && this.moduleRef) {
      try {
        const resolved = this.moduleRef.get(BotActionService, { strict: false });
        if (resolved) this.botActionService = resolved;
      } catch {}
    }
    return this.botActionService;
  }

  public getBotFillService(): BotFillService | undefined {
    if ((!this.botFillService || typeof this.botFillService.populateRoomWithBots !== 'function') && this.moduleRef) {
      try {
        const resolved = this.moduleRef.get(BotFillService, { strict: false });
        if (resolved) this.botFillService = resolved;
      } catch {}
    }
    return this.botFillService;
  }

  onModuleInit() {
    const bas = this.getBotActionService();
    if (bas) bas.setGateway(this);
    const bfs = this.getBotFillService();
    if (bfs) bfs.setGateway(this);
    if (this.matchmakingService) this.matchmakingService.setGateway(this);

    if (this.gameRoomService && typeof this.gameRoomService.onKingdomSelection === 'function') {
      this.gameRoomService.onKingdomSelection((room, ownerSeat) => {
        if (room.players[ownerSeat]?.isBot) {
          this.getBotActionService()?.handleKingdomSelection(room.roomId, ownerSeat);
        }
      });
    }
  }

  afterInit(server: Server) {
    const bas = this.getBotActionService();
    if (bas) bas.setGateway(this);
    const bfs = this.getBotFillService();
    if (bfs) bfs.setGateway(this);
    if (this.matchmakingService) this.matchmakingService.setGateway(this);
  }

  public trackSocketRoom(client: Socket, roomId: string): void {
    client.join(roomId);
    let rooms = this.socketToRooms.get(client.id);
    if (!rooms) {
      rooms = new Set();
      this.socketToRooms.set(client.id, rooms);
    }
    rooms.add(roomId);
  }

  public leaveAllRoomsForSocket(
    client: Socket,
    userId?: string,
    keepRoomId?: string,
    onlyWaiting: boolean = false,
  ): void {
    const rooms = this.socketToRooms.get(client.id);
    if (rooms) {
      for (const rId of Array.from(rooms)) {
        if (keepRoomId && (rId === keepRoomId || rId.toUpperCase() === keepRoomId.toUpperCase())) continue;
        const trackedRoom = this.gameRoomService.getRoom(rId);
        if (onlyWaiting && trackedRoom && trackedRoom.status !== 'WAITING') {
          continue;
        }
        client.leave(rId);
        if (userId) {
          this.gameRoomService.leaveRoom(userId, rId);
        }
        rooms.delete(rId);
      }
      if (rooms.size === 0) {
        this.socketToRooms.delete(client.id);
      }
    }

    const mapping = this.gameRoomService.findRoomBySocketId(client.id);
    if (
      mapping &&
      (!onlyWaiting || mapping.room.status === 'WAITING') &&
      (!keepRoomId || (mapping.room.roomId !== keepRoomId && mapping.room.roomCode !== keepRoomId.toUpperCase()))
    ) {
      client.leave(mapping.room.roomId);
      if (userId) {
        this.gameRoomService.leaveRoom(userId, mapping.room.roomId);
      }
    }
  }

  public leaveAllSocketChannels(client: Socket, keepRoomId?: string): void {
    const rooms = this.socketToRooms.get(client.id);
    if (rooms) {
      for (const rId of rooms) {
        if (keepRoomId && (rId === keepRoomId || rId.toUpperCase() === keepRoomId.toUpperCase())) continue;
        client.leave(rId);
        rooms.delete(rId);
      }
      if (rooms.size === 0) {
        this.socketToRooms.delete(client.id);
      }
    }
  }

  /**
   * Broadcasts strictly sequential join sequence:
   * player_joined -> room_updated -> match_started (if matchStarted) -> game_state
   */
  public broadcastLobbyJoinSequence(
    room: ActiveGameRoom,
    seat: number,
    user: any,
    matchStarted: boolean,
  ): void {
    if (!this.server) return;

    // 1. player_joined (for every seat, including Seat 3 / 4th player)
    this.server.to(room.roomId).emit('player_joined', {
      roomId: room.roomId,
      seat,
      roomSequence: ++room.roomSequence,
      user: {
        id: user.id,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        level: user.level ?? 8,
        coins: user.coins ?? 2500,
        stats: user.stats ?? {
          gamesPlayed: 30,
          wins: 17,
          losses: 13,
          soloWins: 10,
          teamWins: 7,
          winRate: 56.7,
        },
      },
    });

    // 2. room_updated (complete 4-seat snapshot)
    this.broadcastRoomUpdated(room.roomId);

    // 3. If matchStarted: emit match_started -> game_state
    if (matchStarted) {
      this.triggerMatchStart(room);
    }
  }

  /**
   * Automatically triggers match start, deals cards, starts turn timer, and broadcasts masked state.
   */
  public triggerMatchStart(room: ActiveGameRoom): void {
    if (!this.server) return;

    this.server.to(room.roomId).emit('match_started', {
      roomId: room.roomId,
      gameMode: room.gameMode,
      kingdomType: room.kingdomType,
      firstTurnSeat: room.engine ? room.engine.getState().currentTurnSeat : 0,
      currentTurnSeat: room.engine ? room.engine.getState().currentTurnSeat : 0,
      kingdomIndex: 1,
      kingdomOwnerSeat: room.engine ? room.engine.getActiveKingdom().ownerSeat : 0,
      roomSequence: ++room.roomSequence,
    });

    this.startRoomTurnTimer(room);
    this.broadcastMaskedState(room.roomId);
  }

  /**
   * Serializes operations per room to prevent race conditions during rapid card plays.
   */
  private async runWithRoomLock<T>(roomId: string, fn: () => Promise<T> | T): Promise<T> {
    const prevLock = this.roomLocks.get(roomId) || Promise.resolve();
    let release: () => void;
    const currentLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.roomLocks.set(roomId, prevLock.then(() => currentLock));

    try {
      await prevLock;
      return await fn();
    } finally {
      release!();
    }
  }

  private getJwtSecret(): string {
    const envSecret = process.env.JWT_SECRET;
    if (!envSecret && process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET must be configured in production');
    }
    return envSecret || 'trix-secret-key-change-in-production';
  }

  private signGuestToken(guestId: string, displayName: string): string {
    const secret = this.getJwtSecret();
    if (this.jwtService) {
      return this.jwtService.sign(
        { sub: guestId, type: 'guest', displayName },
        { secret, expiresIn: '24h' },
      );
    }
    const payload = Buffer.from(
      JSON.stringify({ sub: guestId, type: 'guest', displayName, exp: Date.now() + 86400_000 }),
    ).toString('base64url');
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyGuestTokenSync(token: string): { guestId: string; displayName?: string } {
    const secret = this.getJwtSecret();
    if (this.jwtService) {
      const payload = this.jwtService.verify(token, { secret });
      if (
        payload?.type !== 'guest' ||
        typeof payload?.sub !== 'string' ||
        !payload.sub.startsWith('guest-')
      ) {
        throw new UnauthorizedException('Invalid guest session token');
      }
      return { guestId: payload.sub, displayName: payload.displayName };
    }
    const [payloadB64, sig] = token.split('.');
    if (!payloadB64 || !sig) {
      throw new UnauthorizedException('Malformed guest session token');
    }
    const expected = createHmac('sha256', secret).update(payloadB64).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new UnauthorizedException('Invalid guest session signature');
    }
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      parsed?.type !== 'guest' ||
      typeof parsed?.sub !== 'string' ||
      !parsed.sub.startsWith('guest-') ||
      parsed.exp < Date.now()
    ) {
      throw new UnauthorizedException('Expired or invalid guest session token');
    }
    return { guestId: parsed.sub, displayName: parsed.displayName };
  }

  private async verifyGuestToken(token: string): Promise<{ guestId: string; displayName?: string }> {
    return this.verifyGuestTokenSync(token);
  }

  /**
   * Validates JWT token or signed guest resume token from handshake auth/headers, attaching user to socket.
   * Rejects invalid tokens and always generates fresh guest IDs server-side (BE-5 + Guest Resume).
   */
  async handleConnection(client: Socket) {
    try {
      const authHeader =
        client.handshake?.auth?.token ||
        client.handshake?.headers?.authorization;

      let token: string | undefined;
      if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
        token = authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : authHeader.trim();
      }

      if (token) {
        if (!this.jwtService) {
          throw new UnauthorizedException('JWT verification service unavailable');
        }
        const secret = this.getJwtSecret();
        const payload = await this.jwtService.verifyAsync(token, { secret });
        const verifiedUserId = payload?.sub || payload?.id;
        if (!verifiedUserId) {
          throw new UnauthorizedException('Token missing subject claim');
        }
        client.data.user = {
          id: verifiedUserId,
          email: payload.email || `${payload.phoneNumber || verifiedUserId}@trix.local`,
          displayName:
            payload.displayName ||
            (payload.email ? payload.email.split('@')[0] : payload.phoneNumber) ||
            'Player',
          avatarUrl: payload.avatarUrl,
        } as SocketUser;
        client.data.userId = verifiedUserId;
        client.data.isAuthenticated = true;
        client.data.isGuest = false;
      } else {
        const rawGuestToken =
          client.handshake?.auth?.guestToken ||
          client.handshake?.headers?.['x-guest-token'] ||
          client.handshake?.query?.guestToken;

        let guestId: string;
        let guestName: string;
        let guestToken: string;

        if (typeof rawGuestToken === 'string' && rawGuestToken.trim().length > 0) {
          const verified = await this.verifyGuestToken(rawGuestToken.trim());
          guestId = verified.guestId;
          guestName =
            (typeof client.handshake?.query?.displayName === 'string' &&
              client.handshake.query.displayName.trim().slice(0, 32)) ||
            verified.displayName ||
            `Guest ${guestId.slice(-4).toUpperCase()}`;
          guestToken = rawGuestToken.trim();
        } else {
          // Fresh guest: generate guest ID server-side; never trust query-supplied userId (BE-5)
          guestId = client.data?.user?.id || `guest-${randomUUID()}`;
          guestName =
            (typeof client.handshake?.query?.displayName === 'string' &&
              client.handshake.query.displayName.trim().slice(0, 32)) ||
            client.data?.user?.displayName ||
            `Guest ${guestId.slice(-4).toUpperCase()}`;
          guestToken = this.signGuestToken(guestId, guestName);
        }

        if (!client.data.user) {
          client.data.user = {
            id: guestId,
            email: `${guestId}@trix.local`,
            displayName: guestName,
          } as SocketUser;
        }
        client.data.userId = client.data.user.id;
        client.data.guestToken = guestToken;
        client.data.isAuthenticated = false;
        client.data.isGuest = true;

        client.emit?.('guest_session', {
          guestId,
          guestToken,
          displayName: client.data.user.displayName,
        });
      }

      this.logger.log(`Socket connected: ${client.id} [User: ${client.data.user.displayName}]`);
    } catch (err: any) {
      this.logger.warn(`Auth handshake rejected for socket ${client.id}: ${err.message}`);
      client.emit?.('unauthorized', {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired authentication token',
      });
      client.disconnect?.(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Socket disconnected: ${client.id}`);
    if (this.matchmakingService && client.data?.user?.id) {
      this.matchmakingService.dequeue(client.data.user.id).catch(() => {});
    }
    const disconnected = this.gameRoomService.handleDisconnect(client.id, (roomId, seat) => {
      // Called when 30s grace timer expires and seat becomes bot
      this.broadcastMaskedState(roomId);
    });

    if (disconnected) {
      this.broadcastRoomUpdated(disconnected.roomId);
      this.broadcastMaskedState(disconnected.roomId);
    }

    this.leaveAllSocketChannels(client);
    this.socketToRooms.delete(client.id);
  }

  public broadcastRoomUpdated(roomId: string): void {
    const room = this.gameRoomService.getRoom(roomId);
    if (!room) return;

    this.server.to(roomId).emit('room_updated', {
      roomId,
      gameMode: room.gameMode,
      kingdomType: room.kingdomType,
      roomSequence: ++room.roomSequence,
      players: room.players
        .filter((p): p is ActivePlayer => p !== null)
        .map((p) => ({
          seat: p.seat,
          seatIndex: p.seat,
          displayName: p.displayName,
          avatarUrl: p.avatarUrl,
          isHost: p.seat === 0,
          isReady: true,
          isBot: false,
        })),
    });
  }

  private getUserFromSocket(client: Socket): SocketUser {
    if (client.data?.user) {
      if (client.data?.userId) {
        client.data.user.id = client.data.userId;
      }
      return client.data.user;
    }
    const fallbackId = `guest-${client.id.slice(0, 6)}`;
    return {
      id: fallbackId,
      email: `${fallbackId}@trix.local`,
      displayName: `Guest ${client.id.slice(0, 4)}`,
    };
  }

  @SubscribeMessage('create_room')
  handleCreateRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      name?: string;
      password?: string;
      gameMode?: GameMode;
      kingdomType?: KingdomType;
      turnTime?: number;
      allowSpectators?: boolean;
      isPrivate?: boolean;
      allowBots?: boolean;
    },
  ) {
    const user = this.getUserFromSocket(client);
    const gameMode = data?.gameMode || 'SOLO';
    const kingdomType = data?.kingdomType || 'FREE_MERCY';
    const allowBots = data?.allowBots ?? (!data?.isPrivate);

    // Leave any old room channel
    this.leaveAllRoomsForSocket(client, user.id);

    // If public room without password, check if there is an existing waiting public room matching criteria
    if (!data?.isPrivate && !data?.password) {
      const existingRoom = this.gameRoomService.findWaitingPublicRoom(gameMode, kingdomType, allowBots);
      if (existingRoom) {
        const result = this.gameRoomService.joinRoom(user, client.id, existingRoom.roomId);
        this.trackSocketRoom(client, existingRoom.roomId);

        // BE-07 Strict sequential join emission
        this.broadcastLobbyJoinSequence(existingRoom, result.seat, user, result.matchStarted);

        return {
          success: true,
          roomId: existingRoom.roomId,
          roomCode: existingRoom.roomCode,
          name: existingRoom.name,
          gameMode: existingRoom.gameMode,
          kingdomType: existingRoom.kingdomType,
          seat: result.seat,
          matchStarted: result.matchStarted,
          ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
        };
      }
    }

    const room = this.gameRoomService.createRoom(user, client.id, {
      name: data?.name || `${user.displayName}'s Room`,
      password: data?.password,
      gameMode,
      kingdomType,
      turnTime: data?.turnTime || 20,
      allowSpectators: data?.allowSpectators ?? true,
      isPrivate: data?.isPrivate ?? false,
      allowBots,
    });

    this.trackSocketRoom(client, room.roomId);

    // Immediately broadcast room_updated to the host so the lobby initializes
    this.broadcastRoomUpdated(room.roomId);

    return {
      success: true,
      roomId: room.roomId,
      roomCode: room.roomCode,
      name: room.name,
      gameMode: room.gameMode,
      kingdomType: room.kingdomType,
      seat: 0,
      matchStarted: false,
      ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
    };
  }

  @SubscribeMessage('join_room')
  handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomIdOrCode: string; password?: string },
  ) {
    try {
      if (!data?.roomIdOrCode) {
        return {
          success: false,
          message: 'Room not found or expired',
          code: 'ROOM_NOT_FOUND',
        };
      }

      const user = this.getUserFromSocket(client);

      // Leave any old room channel
      this.leaveAllRoomsForSocket(client, user.id, data.roomIdOrCode);

      const result = this.gameRoomService.joinRoom(
        user,
        client.id,
        data.roomIdOrCode,
        data.password,
      );

      this.trackSocketRoom(client, result.room.roomId);

      // BE-07 Strict sequential join sequence: player_joined -> room_updated -> match_started -> game_state
      this.broadcastLobbyJoinSequence(result.room, result.seat, user, result.matchStarted);

      return {
        success: true,
        roomId: result.room.roomId,
        seat: result.seat,
        matchStarted: result.matchStarted,
        ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
      };
    } catch (err: any) {
      const msg = err.message || '';
      let code = 'JOIN_ROOM_ERROR';
      let message = msg;

      if (err instanceof NotFoundException || msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('expired')) {
        code = 'ROOM_NOT_FOUND';
        message = 'Room not found or expired';
      } else if (msg.toLowerCase().includes('full') || err instanceof ConflictException && msg.toLowerCase().includes('full')) {
        code = 'ROOM_FULL';
        message = 'Room is already full (4/4 players)';
      } else if (msg.toLowerCase().includes('progress') || msg.toLowerCase().includes('already started') || msg.toLowerCase().includes('active')) {
        code = 'MATCH_IN_PROGRESS';
        message = 'Match already in progress';
      } else if (msg.toLowerCase().includes('password') || err instanceof UnauthorizedException) {
        code = 'INVALID_PASSWORD';
        message = 'Invalid room password';
      }

      return {
        success: false,
        message,
        code,
      };
    }
  }

  @SubscribeMessage('quick_play')
  async handleQuickPlay(
    @ConnectedSocket() client: Socket,
    @MessageBody() data?: { gameMode?: GameMode; kingdomType?: KingdomType; allowBots?: boolean; turnTime?: number },
  ) {
    try {
      const user = this.getUserFromSocket(client);
      const gameMode = data?.gameMode || 'SOLO';
      const kingdomType = data?.kingdomType || 'FREE_MERCY';
      const allowBots = data?.allowBots ?? true;
      const requestedTurnTime =
        data?.turnTime !== undefined && [10, 20, 30, 40].includes(Number(data.turnTime))
          ? Number(data.turnTime)
          : undefined;
      const turnTime = requestedTurnTime ?? 20;

      // Leave any old room channel
      this.leaveAllRoomsForSocket(client, user.id);

      // 1. Check for an open, non-private waiting room matching criteria (including turnTime if specified - BE-15)
      const existingRoom = this.gameRoomService.findWaitingPublicRoom(
        gameMode,
        kingdomType,
        allowBots,
        turnTime,
      );
      if (existingRoom) {
        const result = this.gameRoomService.joinRoom(user, client.id, existingRoom.roomId);
        this.trackSocketRoom(client, existingRoom.roomId);

        // BE-07 Strict sequential join emission
        this.broadcastLobbyJoinSequence(existingRoom, result.seat, user, result.matchStarted);

        return {
          success: true,
          status: 'MATCHED',
          roomId: existingRoom.roomId,
          roomCode: existingRoom.roomCode,
          turnTime: existingRoom.turnTime,
          seat: result.seat,
          matchStarted: result.matchStarted,
          ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
        };
      }

      // 2. If no matching open room exists, spawn a default public room
      const room = this.gameRoomService.createRoom(user, client.id, {
        name: `${user.displayName}'s Room`,
        gameMode,
        kingdomType,
        turnTime,
        isPrivate: false,
        allowBots,
      });

      this.trackSocketRoom(client, room.roomId);
      this.broadcastRoomUpdated(room.roomId);

      return {
        success: true,
        status: 'QUEUED',
        roomId: room.roomId,
        roomCode: room.roomCode,
        turnTime: room.turnTime,
        seat: 0,
        matchStarted: false,
        ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
      };
    } catch (err: any) {
      this.logger.error(`quick_play failed: ${err.message}`, err.stack);
      return {
        success: false,
        message: err.message || 'Quick play failed',
      };
    }
  }

  @SubscribeMessage('join_queue')
  async handleJoinQueue(
    @ConnectedSocket() client: Socket,
    @MessageBody() data?: { gameMode?: GameMode; kingdomType?: KingdomType },
  ) {
    try {
      const user = this.getUserFromSocket(client);
      const gameMode = data?.gameMode || 'SOLO';
      const kingdomType = data?.kingdomType || 'FREE_MERCY';

      this.leaveAllRoomsForSocket(client, user.id);

      let queueLength = 1;
      if (this.matchmakingService) {
        await this.matchmakingService.enqueue(user, client.id, gameMode, kingdomType);
        const queueKey = this.matchmakingService.getQueueKey(gameMode, kingdomType);
        queueLength = await this.matchmakingService.getQueueLength(queueKey);
      } else {
        const existingRoom = this.gameRoomService.findWaitingPublicRoom(gameMode, kingdomType);
        if (existingRoom) {
          queueLength = existingRoom.players.filter((p) => p !== null).length + 1;
          const result = this.gameRoomService.joinRoom(user, client.id, existingRoom.roomId);
          this.trackSocketRoom(client, existingRoom.roomId);
          this.broadcastLobbyJoinSequence(existingRoom, result.seat, user, result.matchStarted);
        } else {
          const room = this.gameRoomService.createRoom(user, client.id, {
            name: `${user.displayName}'s Queue`,
            gameMode,
            kingdomType,
            turnTime: 20,
            isPrivate: false,
            allowBots: true,
          });
          this.trackSocketRoom(client, room.roomId);
          queueLength = 1;
        }
      }

      return { success: true, queueLength };
    } catch (err: any) {
      this.logger.error(`join_queue failed: ${err.message}`, err.stack);
      return { success: false, message: err.message || 'Failed to join queue' };
    }
  }

  @SubscribeMessage('leave_queue')
  async handleLeaveQueue(@ConnectedSocket() client: Socket) {
    try {
      const user = this.getUserFromSocket(client);

      if (this.matchmakingService) {
        await this.matchmakingService.dequeue(user.id);
      }

      const mapping = this.gameRoomService.findRoomBySocketId(client.id);
      if (mapping && mapping.room.status !== 'WAITING') {
        // BE-9: Never delete an active match seat on leave_queue
        return {
          success: false,
          code: 'MATCH_IN_PROGRESS',
          message: 'Cannot leave queue while an active match is in progress',
        };
      }

      if (mapping && mapping.room.status === 'WAITING') {
        const leftRoomId = mapping.room.roomId;
        const leftSeat = mapping.seat;
        this.gameRoomService.leaveRoom(user.id, leftRoomId);
        client.leave(leftRoomId);
        this.socketToRooms.get(client.id)?.delete(leftRoomId);

        const remainingRoom = this.gameRoomService.getRoom(leftRoomId);
        if (remainingRoom) {
          const remainingHumans = remainingRoom.players.filter((p) => p !== null && !p.isBot);
          if (remainingHumans.length === 0) {
            // BE-3: Cancel backfill & clean up abandoned waiting room when zero humans remain
            this.botFillService?.cancelBackfill(leftRoomId);
            this.gameRoomService.destroyRoom(leftRoomId);
          } else {
            this.server?.to(leftRoomId).emit('player_left', {
              roomId: leftRoomId,
              seat: leftSeat,
              userId: user.id,
              roomSequence: ++remainingRoom.roomSequence,
            });
            this.broadcastRoomUpdated(leftRoomId);
            // BE-3: Preserve/reschedule bot backfill for remaining humans
            if (!remainingRoom.isPrivate && remainingRoom.allowBots) {
              this.botFillService?.scheduleBackfill(remainingRoom, {
                backfillDelayMs: 6000,
                staggerDelayMs: 6000,
              });
            }
          }
        }
      }

      this.leaveAllRoomsForSocket(client, user.id, undefined, true);

      return { success: true, message: 'Queue left successfully' };
    } catch (err: any) {
      this.logger.error(`leave_queue failed: ${err.message}`, err.stack);
      return { success: false, message: err.message || 'Failed to leave queue' };
    }
  }

  @SubscribeMessage('reconnect_game')
  handleReconnectGame(
    @ConnectedSocket() client: Socket,
    @MessageBody() data?: { roomId?: string; guestToken?: string },
  ) {
    if (data?.guestToken && !client.data?.isAuthenticated) {
      try {
        const verified = this.verifyGuestTokenSync(data.guestToken);
        if (!client.data) client.data = {};
        const guestName =
          verified.displayName ||
          client.data?.user?.displayName ||
          `Guest ${verified.guestId.slice(-4).toUpperCase()}`;
        client.data.user = {
          id: verified.guestId,
          email: `${verified.guestId}@trix.local`,
          displayName: guestName,
        } as SocketUser;
        client.data.userId = verified.guestId;
        client.data.guestToken = data.guestToken;
        client.data.isAuthenticated = false;
        client.data.isGuest = true;
      } catch {
        return {
          success: false,
          restored: false,
          code: 'UNAUTHORIZED',
          message: 'Invalid or expired guest session token',
        };
      }
    }

    const user = this.getUserFromSocket(client);
    const room = data?.roomId
      ? this.gameRoomService.getRoom(data.roomId)
      : this.gameRoomService.findRoomByUserId(user.id);

    if (!room || room.status === 'FINISHED' || room.status === 'CANCELLED') {
      return { success: false, restored: false, message: 'No active match found for user' };
    }

    const result = this.gameRoomService.handleReconnect(user.id, client.id);
    if (!result) {
      return { success: false, restored: false, message: 'No active seat found in room' };
    }

    this.trackSocketRoom(client, room.roomId);

    // Broadcast room_updated to other players showing opponent is back online
    this.broadcastRoomUpdated(room.roomId);

    // Send full, authoritative, anti-cheat masked state snapshot directly to client socket
    if (room.engine) {
      const state = room.engine.getState();
      const seatsInfo: Record<number, PlayerSeatInfo> = {};
      for (let s = 0; s < 4; s++) {
        const p = room.players[s];
        seatsInfo[s] = {
          seat: s,
          userId: p?.userId,
          socketId: p?.socketId,
          displayName: p?.displayName || `Seat ${s + 1}`,
          avatarUrl: p?.avatarUrl,
          level: p?.level ?? 8,
          coins: p?.coins ?? 2500,
          stats: p?.stats ?? {
            gamesPlayed: 30,
            wins: 17,
            losses: 13,
            soloWins: 10,
            teamWins: 7,
            winRate: 56.7,
          },
          isConnected: p?.isConnected ?? false,
          isBot: false,
        };
      }

      const snapshotSequence = ++room.roomSequence;
      const snapshot = PlayerViewSerializer.serialize(state, result.seat, room.roomId, {
        turnTimeLimit: room.turnTime,
        seatsInfo,
        turnId: room.turnId,
        stateVersion: room.stateVersion,
        turnDeadlineTimestamp: room.turnDeadlineTimestamp,
        roomSequence: snapshotSequence,
        serverTime: Date.now(),
        deadlineAt: room.turnDeadlineTimestamp,
      });

      this.server.to(client.id).emit('game_state', snapshot);

      // BE-2: Ensure pending bot kingdom selection is active and deadline is non-null
      if (state.currentPhase === 'KINGDOM_SELECTION') {
        const ownerSeat = room.engine.getActiveKingdom().ownerSeat;
        if (room.players[ownerSeat]?.isBot) {
          this.getBotActionService()?.handleKingdomSelection(room.roomId, ownerSeat);
        }
        if (!room.turnDeadlineTimestamp) {
          this.startRoomTurnTimer(room);
        }
      }
    }

    return {
      success: true,
      restored: true,
      roomId: room.roomId,
      seat: result.seat,
      stateVersion: room.stateVersion,
      turnId: room.turnId,
      roomSequence: room.roomSequence,
      deadlineAt: room.turnDeadlineTimestamp ?? null,
      ...(client.data?.guestToken ? { guestToken: client.data.guestToken } : {}),
    };
  }

  @SubscribeMessage('select_contract')
  handleSelectContract(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { roomId: string; contracts?: ContractType[]; contract?: ContractType; actionId?: string },
  ) {
    const mapping = this.gameRoomService.findRoomBySocketId(client.id);
    if (!mapping || mapping.room.roomId !== data?.roomId) {
      return { success: false, code: 'UNAUTHORIZED_ROOM', message: 'Unauthorized room or seat' };
    }

    const contracts = data.contracts || (data.contract ? [data.contract] : []);
    return this.executeSelectContract(data.roomId, mapping.seat, contracts, data.actionId);
  }

  public executeSelectContract(
    roomId: string,
    seat: number,
    contracts: ContractType[],
    actionId?: string,
  ) {
    const room = this.gameRoomService.getRoom(roomId);
    if (!room || !room.engine) {
      return { success: false, message: 'Active game not found' };
    }

    if (actionId) {
      if (!room.processedActionIds) room.processedActionIds = new Map();
      if (room.processedActionIds.has(actionId)) {
        return {
          success: true,
          duplicate: true,
          actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          ...room.processedActionIds.get(actionId),
        };
      }
    }

    const ownerSeat = room.engine.getActiveKingdom().ownerSeat;
    if (seat !== ownerSeat) {
      return {
        success: false,
        message: `Only the active Kingdom Owner (Seat ${ownerSeat}) can choose contracts`,
      };
    }

    try {
      const callOff = this.gameRoomService.selectContract(room.roomId, seat, contracts);
      room.stateVersion++;
      room.turnId++;

      if (callOff.isCalledOff) {
        this.server.to(room.roomId).emit('call_off_triggered', {
          roomId: room.roomId,
          reason: callOff.reason,
          affectedSeat: callOff.affectedSeat,
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
        });
        this.server.to(room.roomId).emit('contract_called_off', {
          roomId: room.roomId,
          reason: callOff.reason,
          affectedSeat: callOff.affectedSeat,
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
        });
        // BE-20: Restart the 15-second selection timer after call-off & redeal
        room.turnDeadlineTimestamp = null;
        this.startRoomTurnTimer(room);
        this.broadcastMaskedState(room.roomId);
        return {
          success: true,
          isCalledOff: true,
          reason: callOff.reason,
          deadlineAt: room.turnDeadlineTimestamp,
        };
      }

      const updatedState = room.engine.getState();

      if (actionId) {
        if (room.processedActionIds.size >= 50) {
          const oldest = room.processedActionIds.keys().next().value;
          if (oldest) room.processedActionIds.delete(oldest);
        }
        room.processedActionIds.set(actionId, { phase: updatedState.currentPhase });
      }

      if (updatedState.currentPhase === 'DOUBLING_PHASE') {
        const durationSeconds = 8;
        const deadlineTimestamp = Date.now() + durationSeconds * 1000;
        room.turnDeadlineTimestamp = deadlineTimestamp;

        this.server.to(room.roomId).emit('doubling_phase_started', {
          roomId: room.roomId,
          durationSeconds: 8,
          deadlineTimestamp,
          deadlineAt: deadlineTimestamp,
          activeContracts: updatedState.activeContracts,
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
        });

        // 8-second doubling countdown timer
        this.roomTimerService.startDoublingTimer(
          room.roomId,
          8,
          (tick) => {
            this.server.to(room.roomId).emit('timer_tick', {
              ...tick,
              phase: 'DOUBLING_PHASE',
              currentPhase: 'DOUBLING_PHASE',
              currentTurnSeat: null,
              seat: null,
              turnId: room.turnId,
              stateVersion: room.stateVersion,
              roomSequence: ++room.roomSequence,
              serverTime: Date.now(),
              deadlineAt: tick.deadlineTimestamp,
            });
          },
          (doublingRoomId) => {
            // Doubling timeout -> start trick play
            if (room.engine && room.engine.getState().currentPhase === 'DOUBLING_PHASE') {
              room.engine.startTrickPlay();
              room.turnId++;
              room.stateVersion++;
              this.startRoomTurnTimer(room);
              this.broadcastMaskedState(room.roomId);
            }
          },
        );
      } else {
        // Trix play or Hands/Diamonds
        this.startRoomTurnTimer(room);
      }

      this.broadcastMaskedState(room.roomId);
      return {
        success: true,
        phase: updatedState.currentPhase,
        version: room.stateVersion,
        actionId,
        roomSequence: room.roomSequence,
      };
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  }

  @SubscribeMessage('declare_double')
  handleDeclareDouble(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId: string; card?: Card; cardId?: string; actionId?: string },
  ) {
    const mapping = this.gameRoomService.findRoomBySocketId(client.id);
    if (!mapping || mapping.room.roomId !== data?.roomId) {
      return { success: false, code: 'UNAUTHORIZED_ROOM', message: 'Unauthorized room or seat' };
    }

    const hand = mapping.room.engine?.getState().hands[mapping.seat] || [];
    // Resolve strictly from server-owned hand (BE-4)
    const card = hand.find((c) =>
      (data.card && c.suit === data.card.suit && c.rank === data.card.rank) ||
      (data.cardId && (c.id === data.cardId || `${c.suit}_${c.rank}` === data.cardId)),
    );
    if (!card) {
      return { success: false, message: 'Card not specified or not in hand' };
    }

    return this.executeDeclareDouble(data.roomId, mapping.seat, card, data.actionId);
  }

  public executeDeclareDouble(roomId: string, seat: number, card: Card, actionId?: string) {
    const room = this.gameRoomService.getRoom(roomId);
    if (!room || !room.engine) {
      return { success: false, message: 'Active game not found' };
    }

    if (actionId) {
      if (!room.processedActionIds) room.processedActionIds = new Map();
      if (room.processedActionIds.has(actionId)) {
        return {
          success: true,
          duplicate: true,
          actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          ...room.processedActionIds.get(actionId),
        };
      }
    }

    try {
      room.engine.doubleCard(seat, card);
      room.stateVersion++;

      if (actionId) {
        if (room.processedActionIds.size >= 50) {
          const oldest = room.processedActionIds.keys().next().value;
          if (oldest) room.processedActionIds.delete(oldest);
        }
        room.processedActionIds.set(actionId, { card });
      }

      const cardId = card.id || `${card.suit}_${card.rank}`;
      this.server.to(room.roomId).emit('card_doubled', {
        roomId: room.roomId,
        seat,
        card,
        cardId,
        turnId: room.turnId,
        stateVersion: room.stateVersion,
        roomSequence: ++room.roomSequence,
      });

      this.broadcastMaskedState(room.roomId);
      return { success: true, version: room.stateVersion, actionId, roomSequence: room.roomSequence };
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  }

  private recordSuccessfulAction(room: ActiveGameRoom, seat: number, actionId: string | undefined, payload: Record<string, any>): void {
    if (!actionId) return;
    if (!room.processedActionIds) room.processedActionIds = new Map();
    if (room.processedActionIds.size >= 50) {
      const oldest = room.processedActionIds.keys().next().value;
      if (oldest) room.processedActionIds.delete(oldest);
    }
    room.processedActionIds.set(actionId, payload);

    const seatActions = room.actionHistory.get(seat) || [];
    if (!seatActions.includes(actionId)) {
      seatActions.push(actionId);
      if (seatActions.length > 10) {
        seatActions.shift();
      }
      room.actionHistory.set(seat, seatActions);
    }
  }

  private recordRejectedAction<T extends Record<string, any>>(room: ActiveGameRoom, actionId: string | undefined, rejection: T): T {
    if (!actionId) return rejection;
    if (!room.rejectedActionIds) room.rejectedActionIds = new Map();
    if (room.rejectedActionIds.size >= 50) {
      const oldest = room.rejectedActionIds.keys().next().value;
      if (oldest) room.rejectedActionIds.delete(oldest);
    }
    room.rejectedActionIds.set(actionId, rejection);
    return rejection;
  }

  @SubscribeMessage('play_card')
  handlePlayCard(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      roomId: string;
      card: Card;
      actionId?: string;
      clientVersion?: number;
      turnId?: number;
    },
  ) {
    const mapping = this.gameRoomService.findRoomBySocketId(client.id);
    if (!mapping || mapping.room.roomId !== data?.roomId) {
      return { success: false, code: 'UNAUTHORIZED_ROOM', message: 'Unauthorized room or seat' };
    }

    return this.executePlayCard(data.roomId, mapping.seat, data.card, {
      actionId: data.actionId,
      clientVersion: data.clientVersion,
      turnId: data.turnId,
    });
  }

  public executePlayCard(
    roomId: string,
    seat: number,
    card: Card,
    options?: { actionId?: string; clientVersion?: number; turnId?: number; isAutoPlay?: boolean },
  ) {
    const actionStart = Date.now();
    const room = this.gameRoomService.getRoom(roomId);
    if (!room || !room.engine) {
      return { success: false, message: 'Active game not found' };
    }

    if (room.isProcessingAction) {
      return {
        success: false,
        code: 'ACTION_IN_PROGRESS',
        message: 'Action currently in progress for this room',
        turnId: room.turnId,
        version: room.stateVersion,
      };
    }

    room.isProcessingAction = true;
    try {
      // Idempotency check: check rejected actions first, then processed successful actions (BE-19)
      if (options?.actionId) {
        if (room.rejectedActionIds?.has(options.actionId)) {
          return {
            ...room.rejectedActionIds.get(options.actionId),
            duplicate: true,
            actionId: options.actionId,
          };
        }

        if (!room.processedActionIds) room.processedActionIds = new Map();
        if (room.processedActionIds.has(options.actionId)) {
          this.logger.log(
            `Duplicate actionId ${options.actionId} for seat ${seat} in room ${roomId}. Returning cached ack.`,
          );
          return {
            success: true,
            duplicate: true,
            actionId: options.actionId,
            roomSequence: room.roomSequence,
            version: room.stateVersion,
            turnId: room.turnId,
            ...room.processedActionIds.get(options.actionId),
          };
        }

        const seatActions = room.actionHistory.get(seat) || [];
        if (seatActions.includes(options.actionId)) {
          this.logger.log(
            `Duplicate actionId ${options.actionId} for seat ${seat} in room ${roomId}. Returning cached ack.`,
          );
          return {
            success: true,
            duplicate: true,
            actionId: options.actionId,
            roomSequence: room.roomSequence,
            version: room.stateVersion,
            turnId: room.turnId,
          };
        }
      }

      const state = room.engine.getState();

      // Sequence versioning check: reject stale turn actions
      if (options?.turnId !== undefined && options.turnId !== room.turnId) {
        return this.recordRejectedAction(room, options?.actionId, {
          success: false,
          code: 'NOT_YOUR_TURN',
          message: `Stale turn. Current turnId: ${room.turnId}, received: ${options.turnId}`,
          currentTurn: state.currentTurnSeat,
          turnId: room.turnId,
          version: room.stateVersion,
        });
      }

      // Turn check
      if (state.currentTurnSeat !== seat) {
        return this.recordRejectedAction(room, options?.actionId, {
          success: false,
          code: 'NOT_YOUR_TURN',
          message: `Not your turn. Current turn: Seat ${state.currentTurnSeat}`,
          currentTurn: state.currentTurnSeat,
          turnId: room.turnId,
          version: room.stateVersion,
        });
      }

      this.logger.log(
        `[ACTION_RECEIVED] Room: ${roomId}, Turn: ${room.turnId}, Version: ${room.stateVersion}, Action: play_card, Seat: ${seat}`,
      );

      // Resolve authoritative card strictly from server-owned hand before validation (BE-4)
      const hand = state.hands[seat] || [];
      const ownedCard = hand.find(
        (c) => (c.suit === card?.suit && c.rank === card?.rank) || (card?.id && c.id === card.id),
      );
      if (!ownedCard) {
        return this.recordRejectedAction(room, options?.actionId, {
          success: false,
          code: 'INVALID_PLAY',
          message: 'Card is not in player hand',
        });
      }
      const serverCard: Card = {
        id: ownedCard.id || `${ownedCard.suit}_${ownedCard.rank}`,
        suit: ownedCard.suit,
        rank: ownedCard.rank,
        power: RANK_POWERS[ownedCard.rank],
      };

      if (state.currentPhase === 'TRICK_PLAY') {
        // Synchronous validation using TrickEngine.validatePlay
        const validation = TrickEngine.validatePlay(
          hand,
          serverCard,
          state.currentTrick,
          state.brokenSuits,
          state.activeContracts,
          state.kingdomType,
        );
        if (!validation.valid) {
          return this.recordRejectedAction(room, options?.actionId, {
            success: false,
            code: 'INVALID_PLAY',
            message: validation.reason || 'Illegal card play',
          });
        }

        const validateDuration = Date.now() - actionStart;
        this.logger.log(
          `[VALIDATED] Room: ${roomId}, Turn: ${room.turnId}, Version: ${room.stateVersion}, Duration: ${validateDuration}ms, Card: ${serverCard.rank}${serverCard.suit}`,
        );

        // Update authoritative state immediately
        const result = this.gameRoomService.playCard(room.roomId, seat, serverCard) as {
          trickCompleted: boolean;
          trickWinner?: number;
          contractEnded?: boolean;
          scores?: Record<number, number>;
          winningCard?: Card;
          trickCards?: { seat: number; card: Card }[];
        };
        room.stateVersion++;

        // BE-19: Only record actionId after successful state mutation
        this.recordSuccessfulAction(room, seat, options?.actionId, { card: serverCard, seat });

        if (options?.isAutoPlay) {
          this.server.to(room.roomId).emit('auto_played', {
            roomId: room.roomId,
            seat,
            card: serverCard,
            phase: 'TRICK_PLAY',
            turnId: room.turnId,
            stateVersion: room.stateVersion,
            roomSequence: ++room.roomSequence,
          });
        }

        if (result.trickCompleted) {
          this.roomTimerService.stopTimer(room.roomId);
          const trickDuration = Date.now() - actionStart;
          this.logger.log(
            `[TRICK_EVALUATED] Room: ${roomId}, Turn: ${room.turnId}, Version: ${room.stateVersion}, WinnerSeat: ${result.trickWinner}, Duration: ${trickDuration}ms`,
          );

          // Emit trick_completed immediately to entire room
          this.server.to(room.roomId).emit('trick_completed', {
            roomId: room.roomId,
            trickCards: result.trickCards,
            trickWinnerSeat: result.trickWinner,
            winnerSeat: result.trickWinner,
            nextTurnSeat: result.trickWinner,
            roundScores: room.engine.getState().scores,
            displayDurationMs: 1500,
            turnId: room.turnId,
            stateVersion: room.stateVersion,
            roomSequence: ++room.roomSequence,
          });

          // Release action lock before broadcasting state so downstream handlers aren't blocked
          room.isProcessingAction = false;

          // Broadcast masked state with the 4 cards on the table
          this.broadcastMaskedState(room.roomId);

          // Server-authoritative delay of exactly 1500ms before starting Trick N+1
          setTimeout(() => {
            if (!room.engine) return;
            const advance = room.engine.clearTrickAndAdvance(result.trickWinner!);
            room.turnId++;
            room.stateVersion++;

            if (advance.contractEnded) {
              this.handleContractEnd(room, advance.scores);
            } else {
              this.startRoomTurnTimer(room);
            }
            this.broadcastMaskedState(room.roomId);
          }, 1500);

        return {
          success: true,
          card: serverCard,
          actionId: options?.actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          turnId: room.turnId,
          result,
        };
      } else {
        // Pass turn to next player in trick
        room.turnId++;
        this.startRoomTurnTimer(room);

        // Release action lock before broadcasting state
        room.isProcessingAction = false;

        this.broadcastMaskedState(room.roomId);
        return {
          success: true,
          card: serverCard,
          actionId: options?.actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          turnId: room.turnId,
          result,
        };
      }
    }

    if (state.currentPhase === 'TRIX_PLAY') {
      const validation = TrixContract.validatePlay(serverCard, hand, state.trixColumns);
      if (!validation.valid) {
        return this.recordRejectedAction(room, options?.actionId, {
          success: false,
          code: 'INVALID_PLAY',
          message: validation.reason || 'Illegal Trix card play',
        });
      }

      const validateDuration = Date.now() - actionStart;
      this.logger.log(
        `[VALIDATED] Room: ${roomId}, Turn: ${room.turnId}, Version: ${room.stateVersion}, Duration: ${validateDuration}ms, Card: ${serverCard.rank}${serverCard.suit}`,
      );

      const result = this.gameRoomService.playCard(room.roomId, seat, serverCard) as {
        finishedOrder: number[];
        isContractOver: boolean;
        scores?: Record<number, number>;
      };
      room.stateVersion++;

      // BE-19: Record actionId only after successful state mutation
      this.recordSuccessfulAction(room, seat, options?.actionId, { card: serverCard, seat });

      if (options?.isAutoPlay) {
        this.server.to(room.roomId).emit('auto_played', {
          roomId: room.roomId,
          seat,
          card: serverCard,
          phase: 'TRIX_PLAY',
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
        });
      }

      const remainingCards = room.engine.getState().hands[seat].length;
      if (remainingCards === 1) {
        const displayName = room.players[seat]?.displayName || `Seat ${seat + 1}`;
        this.server.to(room.roomId).emit('one_card_alert', {
          roomId: room.roomId,
          seat,
          displayName,
          remainingCards: 1,
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
        });
        // Bots schedule delayed one_card_announcement in BotActionService; emit immediately for humans (BE-14)
        if (!room.players[seat]?.isBot) {
          this.server.to(room.roomId).emit('one_card_announcement', {
            roomId: room.roomId,
            seat,
            displayName,
            remainingCards: 1,
            turnId: room.turnId,
            stateVersion: room.stateVersion,
            roomSequence: ++room.roomSequence,
          });
        }
      }

      let contractOver = result.isContractOver;
      let finalScores = result.scores;
      let finalOrder = result.finishedOrder;

      if (!contractOver && this.gameRoomService.areAllHumansFinishedTrix(room)) {
        this.roomTimerService.stopTimer(room.roomId);
        const botAction = this.getBotActionService();
        const ffResult = botAction
          ? botAction.fastForwardTrixBots(room.roomId)
          : this.gameRoomService.fastForwardTrixFallback(room.roomId);
        if (ffResult) {
          contractOver = ffResult.isContractOver;
          finalScores = ffResult.scores ?? finalScores;
          finalOrder = ffResult.finishedOrder ?? finalOrder;
        }
      }

      if (contractOver) {
        this.handleContractEnd(room, finalScores, finalOrder);
        // Release action lock before any final state emit
        room.isProcessingAction = false;
        if (room.engine.getState().currentPhase === 'GAME_OVER') {
          this.broadcastMaskedState(room.roomId);
        }
      } else {
        room.turnId++;
        this.startRoomTurnTimer(room);
        // Release action lock before broadcasting state
        room.isProcessingAction = false;
        this.broadcastMaskedState(room.roomId);
      }

      return {
        success: true,
        card: serverCard,
        actionId: options?.actionId,
        roomSequence: room.roomSequence,
        version: room.stateVersion,
        turnId: room.turnId,
        result: {
          ...result,
          isContractOver: contractOver,
          scores: finalScores ?? result.scores,
          finishedOrder: finalOrder ?? result.finishedOrder,
        },
      };
    }

    return this.recordRejectedAction(room, options?.actionId, {
      success: false,
      message: `Cannot play cards in phase: ${state.currentPhase}`,
    });
    } catch (err: any) {
      return this.recordRejectedAction(room, options?.actionId, {
        success: false,
        message: err.message,
      });
    } finally {
      room.isProcessingAction = false;
    }
  }

  @SubscribeMessage('pass_trix')
  handlePassTrix(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      roomId: string;
      actionId?: string;
      clientVersion?: number;
      turnId?: number;
    },
  ) {
    const mapping = this.gameRoomService.findRoomBySocketId(client.id);
    if (!mapping || mapping.room.roomId !== data?.roomId) {
      return { success: false, code: 'UNAUTHORIZED_ROOM', message: 'Unauthorized room or seat' };
    }

    return this.executePassTrix(data.roomId, mapping.seat, {
      actionId: data.actionId,
      clientVersion: data.clientVersion,
      turnId: data.turnId,
      isAutoPass: false,
    });
  }

  public executePassTrix(
    roomId: string,
    seat: number,
    options?: { actionId?: string; clientVersion?: number; turnId?: number; isAutoPass?: boolean },
  ) {
    const room = this.gameRoomService.getRoom(roomId);
    if (!room || !room.engine) {
      return { success: false, message: 'Active game not found' };
    }

    // Idempotency check: rejected actions first, then processed successful actions (BE-19)
    if (options?.actionId) {
      if (room.rejectedActionIds?.has(options.actionId)) {
        return {
          ...room.rejectedActionIds.get(options.actionId),
          duplicate: true,
          actionId: options.actionId,
        };
      }

      if (!room.processedActionIds) room.processedActionIds = new Map();
      if (room.processedActionIds.has(options.actionId)) {
        return {
          success: true,
          duplicate: true,
          actionId: options.actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          turnId: room.turnId,
          ...room.processedActionIds.get(options.actionId),
        };
      }

      const seatActions = room.actionHistory.get(seat) || [];
      if (seatActions.includes(options.actionId)) {
        return {
          success: true,
          duplicate: true,
          actionId: options.actionId,
          roomSequence: room.roomSequence,
          version: room.stateVersion,
          turnId: room.turnId,
        };
      }
    }

    const state = room.engine.getState();

    // Sequence versioning check
    if (options?.turnId !== undefined && options.turnId !== room.turnId) {
      return this.recordRejectedAction(room, options?.actionId, {
        success: false,
        code: 'NOT_YOUR_TURN',
        message: `Stale move. Current turnId: ${room.turnId}, received: ${options.turnId}`,
        currentTurn: state.currentTurnSeat,
        turnId: room.turnId,
        version: room.stateVersion,
      });
    }

    if (state.currentTurnSeat !== seat) {
      return this.recordRejectedAction(room, options?.actionId, {
        success: false,
        code: 'NOT_YOUR_TURN',
        message: `Not your turn. Current turn: Seat ${state.currentTurnSeat}`,
        currentTurn: state.currentTurnSeat,
        turnId: room.turnId,
        version: room.stateVersion,
      });
    }

    try {
      this.gameRoomService.passTrix(room.roomId, seat);
      room.stateVersion++;
      room.turnId++;

      // BE-19: Record actionId only after pass validation & mutation succeed
      this.recordSuccessfulAction(room, seat, options?.actionId, { passed: true });

      const isAutoPass = options?.isAutoPass === true;
      const passEvent = isAutoPass ? 'auto_passed' : 'player_passed';
      this.server.to(room.roomId).emit(passEvent, {
        roomId: room.roomId,
        seat,
        isAutoPass,
        turnId: room.turnId,
        stateVersion: room.stateVersion,
        roomSequence: ++room.roomSequence,
      });

      this.startRoomTurnTimer(room);
      this.broadcastMaskedState(room.roomId);

      return {
        success: true,
        isAutoPass,
        turnId: room.turnId,
        version: room.stateVersion,
        actionId: options?.actionId,
        roomSequence: room.roomSequence,
      };
    } catch (err: any) {
      return this.recordRejectedAction(room, options?.actionId, {
        success: false,
        message: err.message,
      });
    }
  }

  /**
   * Starts countdown timer for the active turn seat or kingdom selection owner.
   */
  public startRoomTurnTimer(room: ActiveGameRoom): void {
    if (!room.engine) return;
    const state = room.engine.getState();

    if (state.currentPhase === 'KINGDOM_SELECTION') {
      const kingdom = room.engine.getActiveKingdom();
      const ownerSeat = kingdom.ownerSeat;
      const durationSeconds = 15;

      room.turnDeadlineTimestamp = this.roomTimerService.startKingdomSelectionTimer(
        room.roomId,
        ownerSeat,
        durationSeconds,
        (tick) => {
          this.server.to(room.roomId).emit('timer_tick', {
            ...tick,
            phase: 'KINGDOM_SELECTION',
            currentPhase: 'KINGDOM_SELECTION',
            currentTurnSeat: Number(ownerSeat),
            seat: Number(ownerSeat),
            turnId: room.turnId,
            stateVersion: room.stateVersion,
            roomSequence: ++room.roomSequence,
            serverTime: Date.now(),
            deadlineAt: tick.deadlineTimestamp,
          });
        },
        (roomId, timeoutSeat) => {
          this.handleKingdomSelectionTimeout(room, timeoutSeat);
        },
      );
      return;
    }

    if (state.currentPhase !== 'TRICK_PLAY' && state.currentPhase !== 'TRIX_PLAY') {
      this.roomTimerService.stopTimer(room.roomId);
      room.turnDeadlineTimestamp = null;
      return;
    }

    const turnSeat = state.currentTurnSeat;

    room.turnDeadlineTimestamp = this.roomTimerService.startTurnTimer(
      room.roomId,
      turnSeat,
      room.turnTime,
      (tick) => {
        this.server.to(room.roomId).emit('timer_tick', {
          ...tick,
          phase: state.currentPhase,
          currentPhase: state.currentPhase,
          currentTurnSeat: Number(turnSeat),
          seat: Number(turnSeat),
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          roomSequence: ++room.roomSequence,
          serverTime: Date.now(),
          deadlineAt: tick.deadlineTimestamp,
        });
      },
      (roomId, timeoutSeat) => {
        this.handleTurnTimeout(room, timeoutSeat);
      },
      room.turnId,
    );
  }

  /**
   * Auto-selects contract on kingdom selection timeout to guarantee the room never deadlocks.
   */
  public handleKingdomSelectionTimeout(room: ActiveGameRoom, ownerSeat: number): void {
    if (!room.engine) return;
    const state = room.engine.getState();
    if (state.currentPhase !== 'KINGDOM_SELECTION') return;

    const kingdom = room.engine.getActiveKingdom();
    if (kingdom.ownerSeat !== ownerSeat) return;

    const available = ALL_CONTRACTS.filter(
      (c: ContractType) => !kingdom.consumedContracts.includes(c),
    );
    if (available.length === 0) return;

    let chosenContracts: ContractType[] = [];
    if (room.kingdomType === 'CRAZY_COMPLEX') {
      const canChooseTrix = available.includes('TRIX');
      const canChooseNegatives = ['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS'].every((c: any) => available.includes(c));
      if (canChooseTrix) {
        chosenContracts = ['TRIX'];
      } else if (canChooseNegatives) {
        chosenContracts = ['QUEENS', 'KING_OF_HEARTS', 'DIAMONDS', 'HANDS'];
      } else {
        chosenContracts = [available[0]];
      }
    } else {
      chosenContracts = [available[0]];
    }

    this.logger.log(
      `Kingdom selection timed out for seat ${ownerSeat} in room ${room.roomId}. Auto-selecting [${chosenContracts.join(', ')}]`,
    );

    this.executeSelectContract(room.roomId, ownerSeat, chosenContracts);
  }

  /**
   * Auto-plays lowest legal card or passes on turn timeout.
   * Delegates directly to authoritative executePlayCard / executePassTrix pipeline.
   */
  public handleTurnTimeout(room: ActiveGameRoom, seat: number): void {
    if (!room.engine) return;
    const state = room.engine.getState();

    if (state.currentTurnSeat !== seat) return;

    try {
      if (state.currentPhase === 'TRIX_PLAY') {
        const card = this.gameRoomService.getFallbackCardToPlay(room, seat);
        if (card) {
          this.executePlayCard(room.roomId, seat, card, { isAutoPlay: true });
        } else {
          this.executePassTrix(room.roomId, seat, { isAutoPass: true });
        }
        return;
      }

      if (state.currentPhase === 'TRICK_PLAY') {
        const card = this.gameRoomService.getFallbackCardToPlay(room, seat);
        if (card) {
          this.executePlayCard(room.roomId, seat, card, { isAutoPlay: true });
        }
      }
    } catch (err: any) {
      this.logger.error(`Error handling turn timeout for seat ${seat}: ${err.message}`);
    }
  }

  private handleContractEnd(
    room: ActiveGameRoom,
    roundScores?: Record<number, number>,
    finishingOrder?: number[],
  ): void {
    if (!room.engine) return;
    const state = room.engine.getState();

    this.server.to(room.roomId).emit('contract_ended', {
      roomId: room.roomId,
      roundScores,
      totalScores: state.scores,
      ...(finishingOrder && finishingOrder.length > 0
        ? { finishingOrder }
        : state.trixFinishingOrder.length > 0
          ? { finishingOrder: state.trixFinishingOrder }
          : {}),
      nextPhase: state.currentPhase,
      turnId: room.turnId,
      stateVersion: room.stateVersion,
      roomSequence: ++room.roomSequence,
    });

    if (state.currentPhase === 'GAME_OVER') {
      this.getBotActionService()?.cancelPendingActions(room.roomId);
      this.roomTimerService.stopTimer(room.roomId);
      room.turnDeadlineTimestamp = null;

      const rankings = ScoringEngine.computeRankings(state.scores);
      const teamScores =
        room.gameMode === 'TEAM' ? ScoringEngine.aggregateTeamScores(state.scores) : undefined;
      let winnerSeats: number[];
      let isTie: boolean;

      if (teamScores) {
        isTie = teamScores.team1 === teamScores.team2;
        winnerSeats = isTie
          ? [0, 1, 2, 3]
          : teamScores.team1 > teamScores.team2
            ? [0, 2]
            : [1, 3];
      } else {
        const maxScore = Math.max(
          state.scores[0] ?? 0,
          state.scores[1] ?? 0,
          state.scores[2] ?? 0,
          state.scores[3] ?? 0,
        );
        winnerSeats = [0, 1, 2, 3].filter((s) => (state.scores[s] ?? 0) === maxScore);
        isTie = winnerSeats.length > 1;
      }

      this.server.to(room.roomId).emit('game_over', {
        roomId: room.roomId,
        finalScores: state.scores,
        rankings,
        ...(teamScores ? { teamScores } : {}),
        winnerSeats,
        isTie,
        turnId: room.turnId,
        stateVersion: room.stateVersion,
        roomSequence: ++room.roomSequence,
      });

      // Keep DB operations completely outside the hot path
      this.gameRoomService.saveMatchHistory(room).catch((err) => {
        this.logger.error(`Failed to asynchronously save match history: ${err.message}`);
      });
      // BE-10: Mark FINISHED, release user mappings/timers, and expire room after retention period
      this.gameRoomService.completeRoom(room.roomId);
    } else {
      this.startRoomTurnTimer(room);
      this.broadcastMaskedState(room.roomId);
    }
  }

  /**
   * Broadcasts individually masked, anti-cheat sanitized game state to all 4 seats.
   */
  public broadcastMaskedState(roomId: string): void {
    const broadcastStart = Date.now();
    const room = this.gameRoomService.getRoom(roomId);
    if (!room || !room.engine) return;

    const state = room.engine.getState();
    const snapshotSequence = ++room.roomSequence;

    const seatsInfo: Record<number, PlayerSeatInfo> = {};
    for (let s = 0; s < 4; s++) {
      const p = room.players[s];
      seatsInfo[s] = {
        seat: s,
        userId: p?.userId,
        socketId: p?.socketId,
        displayName: p?.displayName || `Seat ${s + 1}`,
        avatarUrl: p?.avatarUrl,
        level: p?.level ?? 8,
        coins: p?.coins ?? 2500,
        stats: p?.stats ?? {
          gamesPlayed: 30,
          wins: 17,
          losses: 13,
          soloWins: 10,
          teamWins: 7,
          winRate: 56.7,
        },
        isConnected: p?.isConnected ?? false,
        isBot: false, // Disguised! Anti-detection objective: Flutter client NEVER receives isBot: true
      };
    }

    for (let s = 0; s < 4; s++) {
      const player = room.players[s];
      if (player && player.isConnected && player.socketId) {
        const sanitized = PlayerViewSerializer.serialize(state, s, roomId, {
          turnTimeLimit: room.turnTime,
          seatsInfo,
          turnId: room.turnId,
          stateVersion: room.stateVersion,
          turnDeadlineTimestamp: room.turnDeadlineTimestamp,
          roomSequence: snapshotSequence,
          serverTime: Date.now(),
          deadlineAt: room.turnDeadlineTimestamp ?? null,
        });

        this.server.to(player.socketId).emit('game_state', sanitized);
      }
    }

    const broadcastDuration = Date.now() - broadcastStart;
    this.logger.log(
      `[STATE_BROADCAST] Room: ${roomId}, Turn: ${room.turnId}, Version: ${room.stateVersion}, Duration: ${broadcastDuration}ms`,
    );

    // Trigger AI automation for any active bot seat
    const botAction = this.getBotActionService();
    if (botAction) {
      if (state.currentPhase === 'KINGDOM_SELECTION') {
        const ownerSeat = room.engine.getActiveKingdom().ownerSeat;
        if (room.players[ownerSeat]?.isBot) {
          if (typeof botAction.handleKingdomSelection === 'function') {
            botAction.handleKingdomSelection(room.roomId, ownerSeat);
          } else if (typeof botAction.handleBotTurn === 'function') {
            botAction.handleBotTurn(room.roomId, ownerSeat);
          }
        }
      } else if (state.currentPhase === 'TRICK_PLAY' || state.currentPhase === 'TRIX_PLAY') {
        const turnSeat = state.currentTurnSeat;
        if (room.players[turnSeat]?.isBot && typeof botAction.handleBotTurn === 'function') {
          botAction.handleBotTurn(room.roomId, turnSeat);
        }
      } else if (typeof botAction.evaluateAndTrigger === 'function') {
        botAction.evaluateAndTrigger(room);
      }
    }
  }
}
