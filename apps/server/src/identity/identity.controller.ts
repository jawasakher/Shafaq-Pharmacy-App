import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  ServiceUnavailableException,
  Headers,
  Header,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { AuthRateLimitService } from './auth-rate-limit.service.js';
import { AuthSessionService } from './auth-session.service.js';
import { IdentityGuard } from './identity.guard.js';
import { MfaIdentityGuard } from './mfa-identity.guard.js';
import { PhoneNormalizerService } from './phone-normalizer.service.js';
import { OtpService } from './otp.service.js';
import { TotpService } from './totp.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Controller('api/v1')
export class IdentityController {
  constructor(
    private readonly otp: OtpService,
    private readonly phones: PhoneNormalizerService,
    private readonly totp: TotpService,
    private readonly rateLimit: AuthRateLimitService,
    private readonly sessions: AuthSessionService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('auth/otp/request')
  async requestOtp(
    @Body()
    body: {
      phone: string;
      email?: string;
      username?: string;
      purpose?: string;
    },
    @Req()
    request: {
      ip?: string;
      headers: Record<string, string | string[] | undefined>;
    },
  ) {
    const deviceIdHeader = request.headers['x-device-id'];
    const deviceId = Array.isArray(deviceIdHeader)
      ? deviceIdHeader[0]
      : deviceIdHeader;

    const purpose = body.purpose || 'CUSTOMER';
    if (purpose !== 'CUSTOMER' && purpose !== 'INTERNAL') {
      throw new ForbiddenException('Invalid purpose specified');
    }

    await this.rateLimit.consumeOtpRequest(
      this.phones.normalize(body.phone),
      request.ip ?? '',
      deviceId,
    );

    return {
      success: true,
      data: await this.otp.requestOtp(
        body.phone,
        purpose,
        body.email,
        body.username,
      ),
    };
  }

  @Header('Cache-Control', 'no-store')
  @Post('auth/otp/verify')
  async verifyOtp(
    @Body()
    body: {
      phone: string;
      code: string;
      email?: string;
      username?: string;
      purpose?: string;
    },
  ) {
    const purpose = body.purpose || 'CUSTOMER';
    if (purpose !== 'CUSTOMER' && purpose !== 'INTERNAL') {
      throw new ForbiddenException('Invalid purpose specified');
    }

    const credential = await this.otp.verifyOtp(
      body.phone,
      body.code,
      purpose,
      body.email,
    );
    let user;
    try {
      // Do not change any existing account using unverified request fields.
      user = credential.existing
        ? await this.prisma.user.findUniqueOrThrow({
            where: { phone: credential.phone },
          })
        : await this.prisma.user.create({
            data: {
              phone: credential.phone,
              email: credential.email,
              name: body.username,
              role: 'CUSTOMER',
            },
          });
    } catch {
      throw new ServiceUnavailableException('Account service unavailable');
    }
    if ((user.email?.trim().toLowerCase() || undefined) !== credential.email)
      throw new ForbiddenException('OTP destination mismatch');
    if (purpose === 'CUSTOMER' && user.role !== 'CUSTOMER') {
      throw new ForbiddenException('Internal authentication is required');
    }

    let session;

    if (purpose === 'INTERNAL') {
      if (user.role === 'CUSTOMER') {
        throw new ForbiddenException(
          'Insufficient permissions for internal access',
        );
      }

      try {
        if (user.role === 'PHARMACIST' || user.role === 'OWNER') {
          const activeMembership = await this.prisma.pharmacyMember.findFirst({
            where: {
              userId: user.id,
              status: 'ACTIVE',
              role: user.role,
              pharmacy: { approvalStatus: 'APPROVED' },
            },
          });

          if (!activeMembership) {
            throw new ForbiddenException(
              'No active membership in an approved pharmacy',
            );
          }
        } else if (user.role === 'DRIVER') {
          const driver = await this.prisma.driver.findUnique({
            where: { userId: user.id },
          });

          if (!driver || driver.approvalStatus !== 'APPROVED') {
            throw new ForbiddenException('Driver account is not approved');
          }
        }
      } catch (dbErr) {
        if (dbErr instanceof ForbiddenException) throw dbErr;
        throw new ServiceUnavailableException('Account service unavailable');
      }

      if (user.role === 'ADMIN') {
        session = await this.sessions.createPreMfaSession(user.id);
        return {
          success: true,
          data: {
            user: {
              id: user.id,
              phone: user.phone,
              name: user.name,
              role: user.role,
            },
            session,
            requiresMfa: true,
            setupRequired: !user.mfaEnabled || !user.mfaSecret,
          },
        };
      }

      session = await this.sessions.createInternalSession(user.id);
    } else {
      session = await this.sessions.createCustomerSession(user.id);
    }

    return {
      success: true,
      data: {
        user: {
          id: user.id,
          phone: user.phone,
          name: user.name,
          role: user.role,
        },
        session,
        requiresMfa: false,
      },
    };
  }

  @UseGuards(MfaIdentityGuard)
  @Header('Cache-Control', 'no-store')
  @Post('auth/mfa/setup')
  async setupMfa(
    @Req() request: { user: { id: string } },
    @Headers('authorization') authorization?: string,
  ) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: request.user.id },
    });

    if (user.role !== 'ADMIN') {
      throw new ForbiddenException('MFA setup is restricted to admin accounts');
    }

    if (user.mfaEnabled) {
      throw new ForbiddenException('MFA is already enabled on this account');
    }

    const candidate = this.totp.encryptSecret(this.totp.generateSecret());
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    const encryptedSecret = await this.sessions.prepareEnrollment(
      token,
      user.id,
      candidate,
    );
    const plainSecret = this.totp.decryptSecret(encryptedSecret);

    const otpauthUri = this.totp.getTotpUri(plainSecret, user.phone);

    return {
      success: true,
      data: {
        secret: plainSecret,
        otpauthUri,
      },
    };
  }

  @UseGuards(MfaIdentityGuard)
  @Header('Cache-Control', 'no-store')
  @Post('auth/mfa/enable')
  async enableMfa(
    @Req() request: { user: { id: string } },
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { code: string },
  ) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: request.user.id },
    });

    if (user.role !== 'ADMIN' || user.mfaEnabled) {
      throw new ForbiddenException('MFA is already enabled on this account');
    }

    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    const encryptedSecret = await this.sessions.enrollmentSecret(
      token,
      user.id,
    );
    const plainSecret = this.totp.decryptSecret(encryptedSecret);
    const counter = this.totp.verifiedCounter(plainSecret, body.code);
    if (counter === null) {
      await this.sessions.recordMfaFailure(token);
      throw new UnauthorizedException('Invalid MFA code');
    }
    const session = await this.sessions.promotePreMfa(
      token,
      user.id,
      encryptedSecret,
      counter,
      true,
    );

    return {
      success: true,
      data: {
        user: {
          id: user.id,
          phone: user.phone,
          name: user.name,
          role: user.role,
        },
        session,
      },
    };
  }

  @UseGuards(MfaIdentityGuard)
  @Header('Cache-Control', 'no-store')
  @Post('auth/mfa/verify')
  async verifyMfa(
    @Req() request: { user: { id: string } },
    @Headers('authorization') authorization: string | undefined,
    @Body() body: { code: string },
  ) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: request.user.id },
    });

    if (user.role !== 'ADMIN' || !user.mfaSecret || !user.mfaEnabled) {
      throw new UnauthorizedException(
        'MFA is not configured or enabled for this account',
      );
    }

    const plainSecret = this.totp.decryptSecret(user.mfaSecret);
    const counter = this.totp.verifiedCounter(plainSecret, body.code);
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    if (counter === null) {
      await this.sessions.recordMfaFailure(token);
      throw new UnauthorizedException('Invalid MFA code');
    }
    const session = await this.sessions.promotePreMfa(
      token,
      user.id,
      user.mfaSecret,
      counter,
      false,
    );

    return {
      success: true,
      data: {
        user: {
          id: user.id,
          phone: user.phone,
          name: user.name,
          role: user.role,
        },
        session,
      },
    };
  }

  @UseGuards(MfaIdentityGuard)
  @Post('auth/mfa/cancel')
  async cancelMfa(@Headers('authorization') authorization?: string) {
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    await this.sessions.revoke(token);
    return { success: true, data: null };
  }

  @UseGuards(IdentityGuard)
  @Get('me')
  async me(@Req() request: { user: { id: string } }) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: request.user.id },
      select: {
        id: true,
        phone: true,
        name: true,
        role: true,
      },
    });

    return {
      success: true,
      data: user,
    };
  }

  @UseGuards(IdentityGuard)
  @Post('auth/logout')
  async logout(
    @Req() request: { user: { id: string } },
    @Headers('authorization') authorization?: string,
  ) {
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';

    if (!token) throw new UnauthorizedException('Authentication required');
    await this.sessions.revokeAuthenticatedSession(token, request.user.id);

    return {
      success: true,
      data: null,
    };
  }
}
