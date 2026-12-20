import { Controller, Get, Header, Param } from '@nestjs/common';
import { GameRoomService } from './services/game-room.service.js';

export interface RoomValidationResponse {
  exists: boolean;
  valid: boolean;
  roomCode: string;
  roomId?: string;
  name?: string;
  status?: string;
  gameMode?: string;
  kingdomType?: string;
  turnTime?: number;
  isPrivate?: boolean;
  requiresPassword?: boolean;
  allowBots?: boolean;
  playerCount?: number;
  maxPlayers?: number;
  isFull?: boolean;
  canJoin?: boolean;
  message?: string;
}

function buildValidationResponse(
  gameRoomService: GameRoomService,
  roomIdOrCode: string,
): RoomValidationResponse {
  const normalized = (roomIdOrCode || '').trim().toUpperCase();
  const room = gameRoomService.getRoom(roomIdOrCode);

  if (!room || room.status === 'FINISHED' || room.status === 'CANCELLED') {
    return {
      exists: false,
      valid: false,
      roomCode: normalized,
      message: 'Room not found or expired',
    };
  }

  const playerCount = room.players.filter((p) => p !== null).length;
  const isFull = playerCount >= 4;

  return {
    exists: true,
    valid: true,
    roomId: room.roomId,
    roomCode: room.roomCode,
    name: room.name,
    status: room.status,
    gameMode: room.gameMode,
    kingdomType: room.kingdomType,
    turnTime: room.turnTime,
    isPrivate: room.isPrivate,
    requiresPassword: Boolean(room.password),
    allowBots: room.allowBots,
    playerCount,
    maxPlayers: 4,
    isFull,
    canJoin: room.status === 'WAITING' && !isFull,
  };
}

@Controller('rooms')
export class GameRoomController {
  constructor(private readonly gameRoomService: GameRoomService) {}

  @Get('validate/:code')
  validateRoomByPrefix(@Param('code') code: string): RoomValidationResponse {
    return buildValidationResponse(this.gameRoomService, code);
  }

  @Get(':code/validate')
  validateRoomBySuffix(@Param('code') code: string): RoomValidationResponse {
    return buildValidationResponse(this.gameRoomService, code);
  }

  @Get(':code')
  getRoomInfo(@Param('code') code: string): RoomValidationResponse {
    return buildValidationResponse(this.gameRoomService, code);
  }
}

@Controller('invite')
export class InviteController {
  constructor(private readonly gameRoomService: GameRoomService) {}

  @Get(':code')
  validateInvite(@Param('code') code: string): RoomValidationResponse {
    return buildValidationResponse(this.gameRoomService, code);
  }
}

@Controller('.well-known')
export class WellKnownController {
  @Get('assetlinks.json')
  @Header('Content-Type', 'application/json')
  getAssetLinks() {
    const packageName = process.env.ANDROID_APP_PACKAGE || 'com.trixi.app';
    const rawFingerprints = process.env.ANDROID_SHA256_CERT_FINGERPRINTS || '';
    const fingerprints = rawFingerprints
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ];
  }

  @Get('apple-app-site-association')
  @Header('Content-Type', 'application/json')
  getAppleAppSiteAssociation() {
    const appId = process.env.APPLE_APP_ID || 'TEAMID.com.trixi.app';
    return {
      applinks: {
        apps: [],
        details: [
          {
            appID: appId,
            paths: ['/invite/*', '/rooms/*', 'NOT /_/*'],
          },
        ],
      },
    };
  }
}
