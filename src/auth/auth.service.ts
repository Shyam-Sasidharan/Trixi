import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthProvider } from '@prisma/client';
import { OAuth2Client } from 'google-auth-library';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../common/redis/redis.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { GoogleLoginDto } from './dto/google-login.dto.js';
import { FacebookLoginDto } from './dto/facebook-login.dto.js';
import { JwtPayload } from '../common/guards/auth.guard.js';

export interface SocialProfileInput {
  provider: AuthProvider;
  providerId: string;
  email?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly jwtSecret = (() => {
    if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET must be configured in production');
    }
    return process.env.JWT_SECRET || 'trix-secret-key-change-in-production';
  })();
  private readonly refreshSecret = (() => {
    if (!process.env.JWT_REFRESH_SECRET && process.env.NODE_ENV === 'production') {
      throw new Error('JWT_REFRESH_SECRET must be configured in production');
    }
    return process.env.JWT_REFRESH_SECRET || 'trix-refresh-secret-key-change-in-production';
  })();
  private readonly googleClient = new OAuth2Client();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly redisService: RedisService,
  ) {}

  /**
   * Normalizes mobile phone numbers by removing spaces, dashes, parentheses.
   * Converts leading '00' to '+'. Enforces standard numeric format.
   */
  public normalizePhoneNumber(phone: string): string {
    const trimmed = phone.trim();
    // Replace leading 00 with +
    let cleaned = trimmed.replace(/^00/, '+');
    // Remove all whitespace, dashes, parentheses, dots
    cleaned = cleaned.replace(/[\s\-\(\)\.]/g, '');

    // Validate: optional leading +, followed by 7 to 15 digits
    const phoneRegex = /^\+?[0-9]{7,15}$/;
    if (!phoneRegex.test(cleaned)) {
      throw new BadRequestException('Invalid mobile phone number format');
    }

    return cleaned;
  }

  /**
   * Registers a new player using either Email OR Phone Number (or both).
   */
  async register(dto: RegisterDto) {
    let rawEmail: string | undefined = dto.email;
    let rawPhone: string | undefined = dto.phoneNumber;

    // Support unified "identifier" input from Flutter/mobile forms
    if (dto.identifier && dto.identifier.trim()) {
      const idVal = dto.identifier.trim();
      if (idVal.includes('@')) {
        rawEmail = rawEmail || idVal;
      } else {
        rawPhone = rawPhone || idVal;
      }
    }

    if (!rawEmail && !rawPhone) {
      throw new BadRequestException('Either an email address or mobile phone number must be provided');
    }

    let normalizedEmail: string | undefined;
    if (rawEmail && rawEmail.trim()) {
      normalizedEmail = rawEmail.trim().toLowerCase();
      // Basic email structure check
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(normalizedEmail)) {
        throw new BadRequestException('Invalid email address format');
      }

      const existingByEmail = await this.prisma.user.findUnique({
        where: { email: normalizedEmail },
      });

      if (existingByEmail) {
        throw new ConflictException('A user with this email address already exists');
      }
    }

    let normalizedPhone: string | undefined;
    if (rawPhone && rawPhone.trim()) {
      normalizedPhone = this.normalizePhoneNumber(rawPhone);

      const existingByPhone = await this.prisma.user.findUnique({
        where: { phoneNumber: normalizedPhone },
      });

      if (existingByPhone) {
        throw new ConflictException('A user with this mobile phone number already exists');
      }
    }

    // Determine displayName
    let displayName = dto.displayName?.trim();
    if (!displayName) {
      if (normalizedEmail) {
        displayName = normalizedEmail.split('@')[0];
      } else if (normalizedPhone) {
        displayName = `Player_${normalizedPhone.slice(-4)}`;
      } else {
        displayName = 'Player';
      }
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const newUser = await tx.user.create({
          data: {
            email: normalizedEmail || null,
            phoneNumber: normalizedPhone || null,
            passwordHash,
            displayName,
            avatarUrl: dto.avatarUrl,
            settings: {
              create: {},
            },
            stats: {
              create: {},
            },
          },
          include: {
            settings: true,
            stats: true,
          },
        });

        return newUser;
      });

      const tokens = await this.generateTokens(
        user.id,
        user.email,
        user.phoneNumber,
        user.displayName,
      );
      await this.saveRefreshToken(user.id, tokens.refreshToken);

      return {
        user: this.sanitizeUser(user),
        tokens,
      };
    } catch (err: unknown) {
      if (err instanceof ConflictException || err instanceof BadRequestException) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to register user: ${message}`);
      throw new InternalServerErrorException('Failed to complete user registration');
    }
  }

  /**
   * Logs in a player using unified identifier (Email OR Phone Number) and password.
   */
  async login(dto: LoginDto) {
    const rawIdentifier = (dto.identifier || dto.email || dto.phoneNumber || '').trim();

    if (!rawIdentifier) {
      throw new BadRequestException('Email or phone number is required');
    }

    let user;

    if (rawIdentifier.includes('@')) {
      // Identifier is an email
      const normalizedEmail = rawIdentifier.toLowerCase();
      user = await this.prisma.user.findUnique({
        where: { email: normalizedEmail },
        include: {
          settings: true,
          stats: true,
          socialAccounts: true,
        },
      });
    } else {
      // Identifier is a phone number
      let normalizedPhone = rawIdentifier;
      try {
        normalizedPhone = this.normalizePhoneNumber(rawIdentifier);
      } catch {
        // Fallback to searching raw identifier if non-standard
      }

      user = await this.prisma.user.findFirst({
        where: {
          OR: [
            { phoneNumber: normalizedPhone },
            { phoneNumber: rawIdentifier },
          ],
        },
        include: {
          settings: true,
          stats: true,
          socialAccounts: true,
        },
      });
    }

    if (!user) {
      throw new UnauthorizedException('Invalid email, phone number, or password');
    }

    if (!user.passwordHash) {
      const providers = Array.isArray((user as any).socialAccounts) && (user as any).socialAccounts.length > 0
        ? (user as any).socialAccounts
            .map((sa: { provider: string }) =>
              sa.provider === 'GOOGLE' ? 'Google' : sa.provider === 'FACEBOOK' ? 'Facebook' : sa.provider,
            )
            .join('/')
        : 'Google/Facebook';
      throw new UnauthorizedException(
        `This account uses ${providers} sign-in. Please continue with that button.`,
      );
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email, phone number, or password');
    }

    const tokens = await this.generateTokens(
      user.id,
      user.email,
      user.phoneNumber,
      user.displayName,
    );
    await this.saveRefreshToken(user.id, tokens.refreshToken);

    return {
      user: this.sanitizeUser(user),
      tokens,
    };
  }

  /**
   * Shared social login/linking pipeline for Google & Facebook providers.
   */
  async handleSocialLogin(profile: SocialProfileInput) {
    if (!profile.providerId) {
      throw new UnauthorizedException('Missing provider account identifier');
    }

    const normalizedEmail = profile.email?.trim()
      ? profile.email.trim().toLowerCase()
      : undefined;

    // 1. Lookup existing linked SocialAccount by (provider, providerId)
    const existingSocial = await this.prisma.socialAccount.findUnique({
      where: {
        provider_providerId: {
          provider: profile.provider,
          providerId: profile.providerId,
        },
      },
      include: {
        user: {
          include: {
            settings: true,
            stats: true,
          },
        },
      },
    });

    let user = existingSocial?.user ?? null;

    // 2. If not linked yet, attempt email lookup (case-insensitive) to link existing user
    if (!user && normalizedEmail) {
      user = await this.prisma.user.findFirst({
        where: {
          email: {
            equals: normalizedEmail,
            mode: 'insensitive',
          },
        },
        include: {
          settings: true,
          stats: true,
        },
      });

      if (user) {
        await this.prisma.socialAccount.create({
          data: {
            userId: user.id,
            provider: profile.provider,
            providerId: profile.providerId,
            email: normalizedEmail,
          },
        });
      }
    }

    // 3. Create new passwordless social account if no user matched
    if (!user) {
      const fallbackName =
        profile.displayName?.trim() ||
        (normalizedEmail ? normalizedEmail.split('@')[0] : undefined) ||
        `${profile.provider === AuthProvider.GOOGLE ? 'Google' : 'Facebook'}_Player`;

      user = await this.prisma.$transaction(async (tx) => {
        return tx.user.create({
          data: {
            email: normalizedEmail || null,
            emailVerified: !!normalizedEmail,
            passwordHash: null,
            displayName: fallbackName.slice(0, 30),
            avatarUrl: profile.avatarUrl || null,
            settings: {
              create: {},
            },
            stats: {
              create: {},
            },
            socialAccounts: {
              create: {
                provider: profile.provider,
                providerId: profile.providerId,
                email: normalizedEmail || null,
              },
            },
          },
          include: {
            settings: true,
            stats: true,
          },
        });
      });
    }

    const tokens = await this.generateTokens(
      user.id,
      user.email,
      user.phoneNumber,
      user.displayName,
    );
    await this.saveRefreshToken(user.id, tokens.refreshToken);

    const sanitizedUser = this.sanitizeUser(user);
    return {
      user: sanitizedUser,
      tokens,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  /**
   * Stage 1: Verifies Google ID token server-side via Google OAuth2Client.
   */
  async googleLogin(dto: GoogleLoginDto) {
    const googleClientId = process.env.GOOGLE_WEB_CLIENT_ID;
    if (!googleClientId) {
      this.logger.error('GOOGLE_WEB_CLIENT_ID is not configured');
      throw new UnauthorizedException('Google authentication is not configured');
    }

    let payload;
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: dto.idToken,
        audience: googleClientId,
      });
      payload = ticket.getPayload();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Google ID token verification failed: ${message}`);
      throw new UnauthorizedException('Invalid or expired Google ID token');
    }

    const audMatches = Array.isArray(payload?.aud)
      ? payload.aud.includes(googleClientId)
      : payload?.aud === googleClientId;

    if (!payload || !payload.sub || !audMatches) {
      throw new UnauthorizedException('Invalid Google token claims or audience mismatch');
    }

    return this.handleSocialLogin({
      provider: AuthProvider.GOOGLE,
      providerId: payload.sub,
      email: payload.email ?? null,
      displayName: payload.name ?? null,
      avatarUrl: payload.picture ?? null,
    });
  }

  /**
   * Stage 2: Verifies Facebook access token server-side via Meta Graph API debug_token & /me.
   */
  async facebookLogin(dto: FacebookLoginDto) {
    const appId = process.env.FACEBOOK_APP_ID;
    const appSecret = process.env.FACEBOOK_APP_SECRET;
    if (!appId || !appSecret) {
      this.logger.error('FACEBOOK_APP_ID or FACEBOOK_APP_SECRET is not configured');
      throw new UnauthorizedException('Facebook authentication is not configured');
    }

    const appAccessToken = `${appId}|${appSecret}`;
    const debugUrl = `https://graph.facebook.com/debug_token?input_token=${encodeURIComponent(dto.accessToken)}&access_token=${encodeURIComponent(appAccessToken)}`;

    let debugData: any;
    try {
      const debugRes = await fetch(debugUrl);
      if (!debugRes.ok) {
        throw new Error(`Graph debug_token HTTP ${debugRes.status}`);
      }
      debugData = await debugRes.json();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Facebook debug_token call failed: ${message}`);
      throw new UnauthorizedException('Invalid or expired Facebook access token');
    }

    if (!debugData?.data?.is_valid || String(debugData.data.app_id) !== String(appId)) {
      throw new UnauthorizedException('Facebook access token is invalid or app ID mismatch');
    }

    const meUrl = `https://graph.facebook.com/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(dto.accessToken)}`;
    let meData: any;
    try {
      const meRes = await fetch(meUrl);
      if (!meRes.ok) {
        throw new Error(`Graph /me HTTP ${meRes.status}`);
      }
      meData = await meRes.json();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Facebook profile fetch failed: ${message}`);
      throw new UnauthorizedException('Failed to retrieve verified Facebook profile');
    }

    if (!meData?.id) {
      throw new UnauthorizedException('Facebook profile response missing user id');
    }

    return this.handleSocialLogin({
      provider: AuthProvider.FACEBOOK,
      providerId: String(meData.id),
      email: meData.email ?? null,
      displayName: meData.name ?? null,
      avatarUrl: meData.picture?.data?.url ?? null,
    });
  }

  async refreshTokens(dto: RefreshTokenDto) {
    let payload: JwtPayload;

    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(dto.refreshToken, {
        secret: this.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });

    if (!user) {
      throw new NotFoundException('User associated with token not found');
    }

    const activeTokens = await this.prisma.refreshToken.findMany({
      where: {
        userId: user.id,
        expiresAt: { gt: new Date() },
      },
    });

    let matchedTokenRecord: (typeof activeTokens)[0] | null = null;
    for (const record of activeTokens) {
      const matches = await bcrypt.compare(dto.refreshToken, record.tokenHash);
      if (matches) {
        matchedTokenRecord = record;
        break;
      }
    }

    if (!matchedTokenRecord) {
      throw new UnauthorizedException('Refresh token is invalid or has been revoked');
    }

    await this.prisma.refreshToken.delete({
      where: { id: matchedTokenRecord.id },
    });

    const newTokens = await this.generateTokens(
      user.id,
      user.email,
      user.phoneNumber,
      user.displayName,
    );
    await this.saveRefreshToken(user.id, newTokens.refreshToken);

    return {
      tokens: newTokens,
    };
  }

  async logout(userId: string, accessToken?: string): Promise<{ message: string }> {
    if (accessToken) {
      try {
        const decoded = this.jwtService.decode<{ exp?: number }>(accessToken);
        if (decoded?.exp) {
          const currentTime = Math.floor(Date.now() / 1000);
          const ttlSeconds = decoded.exp - currentTime;
          if (ttlSeconds > 0) {
            await this.redisService.blacklistToken(accessToken, ttlSeconds);
          }
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Could not blacklist access token on logout: ${message}`);
      }
    }

    await this.prisma.refreshToken.deleteMany({
      where: { userId },
    });

    return { message: 'Successfully logged out' };
  }

  private async generateTokens(
    userId: string,
    email?: string | null,
    phoneNumber?: string | null,
    displayName?: string,
  ) {
    const payload: JwtPayload = {
      sub: userId,
      email: email || undefined,
      phoneNumber: phoneNumber || undefined,
      displayName,
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.jwtSecret,
        expiresIn: '1h',
      }),
      this.jwtService.signAsync(payload, {
        secret: this.refreshSecret,
        expiresIn: '7d',
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn: 3600,
    };
  }

  private async saveRefreshToken(userId: string, refreshToken: string) {
    const salt = await bcrypt.genSalt(10);
    const tokenHash = await bcrypt.hash(refreshToken, salt);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
      },
    });
  }

  private sanitizeUser<T extends { passwordHash?: string | null }>(user: T): Omit<T, 'passwordHash'> {
    const { passwordHash: _, ...sanitized } = user;
    return sanitized;
  }
}
