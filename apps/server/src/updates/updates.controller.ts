import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Patch,
  Param,
  Query,
  Req,
  UseGuards,
  UnauthorizedException,
  ServiceUnavailableException,
  BadRequestException,
  Headers,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import * as crypto from 'crypto';

import { IdentityGuard } from '../identity/identity.guard.js';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { UpdatesService } from './updates.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
  };
};

@Controller('api/v1')
export class UpdatesController {
  constructor(private readonly updatesService: UpdatesService) {}

  @Get('app-updates/latest')
  async getLatestUpdate(
    @Query('platform') platform?: string,
    @Query('version') version?: string,
  ) {
    const data = await this.updatesService.getLatestRelease(
      platform || 'android',
      version || '1.0.0',
    );

    return {
      success: true,
      data,
    };
  }

  @Get('notifications')
  @UseGuards(IdentityGuard)
  async listNotifications(@Req() req: AuthenticatedRequest, @Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    return { success: true, requestId: crypto.randomUUID(), data: await this.updatesService.listNotifications(req.user!.id,cursor,limit) };
  }

  @Patch('notifications/:id/read')
  @UseGuards(IdentityGuard)
  async markNotificationRead(@Req() req: AuthenticatedRequest,@Param('id') id:string) {
    return {success:true,requestId:crypto.randomUUID(),data:await this.updatesService.markNotificationRead(req.user!.id,id)};
  }

  @Get('devices/notification-preference')
  @UseGuards(IdentityGuard)
  async getNotificationPreference(@Req() request: AuthenticatedRequest) {
    return { success: true, data: await this.updatesService.getNotificationPreference(request.user!.id) };
  }

  @Patch('devices/notification-preference')
  @UseGuards(IdentityGuard)
  async setNotificationPreference(@Req() request: AuthenticatedRequest, @Body() body: {enabled?: unknown}) {
    return { success: true, data: await this.updatesService.setNotificationPreference(request.user!.id,body?.enabled) };
  }

  @Post('devices/push-token')
  @HttpCode(HttpStatus.OK)
  @UseGuards(IdentityGuard)
  async registerPushToken(
    @Req() request: AuthenticatedRequest,
    @Body() body: { token: string; platform?: string },
  ) {
    const data = await this.updatesService.registerPushToken(
      request.user?.id,
      body.token,
      body.platform,
    );

    return {
      success: true,
      data,
    };
  }

  @Post('app-updates/notify')
  @HttpCode(HttpStatus.OK)
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('ADMIN')
  async triggerUpdateNotification(
    @Body() body: { version: string; releaseNotes: string; directApkUrl?: string }
  ) {
    // Notifications must originate from a signed, verified release event.
    throw new ServiceUnavailableException('Direct release broadcasts are disabled');
  }

  @Post('webhooks/github')
  @HttpCode(HttpStatus.OK)
  async handleGitHubWebhook(
    @Headers('x-hub-signature-256') signature: string,
    @Headers('x-github-event') event: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    if (process.env.NODE_ENV !== 'production' || process.env.SHAFAQ_ENABLE_RELEASE_UPDATES !== 'true') {
      throw new ServiceUnavailableException('External release notifications are disabled');
    }
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret) {
      throw new UnauthorizedException('Webhook secret not configured');
    }
    if (!signature) {
      throw new UnauthorizedException('Missing signature');
    }

    const raw = req.rawBody;
    if (!raw) {
      throw new UnauthorizedException('Missing raw body');
    }

    // Verify HMAC signature using raw body
    const hmac = crypto.createHmac('sha256', secret);
    const digest = 'sha256=' + hmac.update(raw).digest('hex');

    const signatureBuffer = Buffer.from(signature, 'utf8');
    const digestBuffer = Buffer.from(digest, 'utf8');

    if (signatureBuffer.length !== digestBuffer.length || !crypto.timingSafeEqual(signatureBuffer, digestBuffer)) {
      throw new UnauthorizedException('Invalid signature');
    }

    const body = req.body;
    if (event !== 'release' || body?.repository?.full_name !== 'jawasakher/Shafaq-Pharmacy-App') {
      throw new BadRequestException('Unexpected release event');
    }
    if (body.action !== 'published' || body.release?.draft || body.release?.prerelease) return { success: true };
    const release = body.release;
    const version = release?.tag_name;
    if (typeof version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(release?.id)) {
      throw new BadRequestException('Invalid production release');
    }
    const artifactUrl = `https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/${version}/shafaq.apk`;
    const apkAsset = release.assets?.find((a: {name?:string;state?:string;browser_download_url?:string}) => a.name === 'shafaq.apk' && a.state === 'uploaded' && a.browser_download_url === artifactUrl);
    if (!apkAsset || !/^sha256:[a-f0-9]{64}$/i.test(apkAsset.digest ?? '')) throw new BadRequestException('Release artifact verification is incomplete');
    await this.updatesService.sendVerifiedReleaseOnce(version, artifactUrl);

    return { success: true };
  }
}
