import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UpdatesService {
  private readonly logger = new Logger(UpdatesService.name);
  private expo = new Expo();

  constructor(private readonly prisma: PrismaService) {}

  async getLatestRelease(platform: string = 'android', currentVersion: string = '1.0.0') {
    if (process.env.NODE_ENV !== 'production' || process.env.SHAFAQ_ENABLE_RELEASE_UPDATES !== 'true') {
      throw new ServiceUnavailableException('External release updates are disabled');
    }
    if (platform !== 'android' || !/^\d+\.\d+\.\d+$/.test(currentVersion)) throw new ServiceUnavailableException('Release channel unavailable');
    let latestVersion: string;
    let artifactUrl: string;
    let sha256: string;
    let artifactSize: number;
    let publishedAt: string;
    let releaseNotes: string;
    try {
      const res = await fetch('https://api.github.com/repos/jawasakher/Shafaq-Pharmacy-App/releases/latest', { signal: AbortSignal.timeout(8000), redirect: 'error' });
      if (!res.ok) throw new Error('Release unavailable');
      const data = await res.json();
      if (data.draft || data.prerelease || !/^v\d+\.\d+\.\d+$/.test(data.tag_name)) throw new Error('Invalid production release');
      const url = `https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/${data.tag_name}/shafaq.apk`;
      const apk = data.assets?.find((asset: {name?: string; state?: string; browser_download_url?: string}) => asset.name === 'shafaq.apk' && asset.state === 'uploaded' && asset.browser_download_url === url);
      if (!apk || !/^sha256:[a-f0-9]{64}$/i.test(apk.digest ?? '')) throw new Error('Missing verified release artifact');
      latestVersion = data.tag_name.slice(1);
      artifactUrl = url;
      sha256 = apk.digest.slice(7).toLowerCase();
      artifactSize = apk.size;
      publishedAt = data.published_at;
      releaseNotes = data.body || 'يتوفر تحديث جديد لتطبيق شفق';
    } catch { throw new ServiceUnavailableException('Verified release metadata unavailable'); }
    const minSupportedVersion = '1.0.0';
    // The SemVer is authoritative; Android versionCode is not provided by GitHub.
    const versionCode = undefined;
    const isMandatory = compareVersions(currentVersion, minSupportedVersion) < 0;
    const hasUpdate = compareVersions(currentVersion, latestVersion) < 0;

    return {
      platform,
      currentVersion,
      availableVersion: latestVersion,
      versionCode,
      hasUpdate,
      mandatory: isMandatory,
      releaseNotes,
      artifactUrl,
      sha256,
      artifactSize,
      publishedAt,
    };
  }

  async listNotifications(userId: string, cursor: string | undefined, requestedLimit: string | undefined) {
    const limit = requestedLimit === undefined ? 30 : Number(requestedLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && !/^[a-zA-Z0-9-]{1,64}$/.test(cursor))) throw new BadRequestException('Invalid notification page');
    try {
      return await this.prisma.$transaction(async tx => {
        if (cursor && !await tx.notification.findFirst({where:{id:cursor,userId},select:{id:true}})) throw new NotFoundException('Notification page not found');
        const rows = await tx.notification.findMany({where:{userId},orderBy:[{createdAt:'desc'},{id:'desc'}],take:limit+1,
          ...(cursor ? {cursor:{id:cursor},skip:1} : {}), select:{id:true,type:true,title:true,body:true,isRead:true,readAt:true,createdAt:true}});
        const items=rows.slice(0,limit);
        return {items,nextCursor:rows.length>limit ? items[items.length-1].id : null};
      },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Notifications unavailable');
    }
  }

  async markNotificationRead(userId: string, id: string) {
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(id)) throw new NotFoundException('Notification not found');
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.notification.updateMany({where:{id,userId,isRead:false},data:{isRead:true,readAt:new Date()}});
        const row=await tx.notification.findFirst({where:{id,userId},select:{id:true,isRead:true,readAt:true}});
        if(!row) throw new NotFoundException('Notification not found');
        return row;
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Notification update unavailable');
    }
  }

  async getNotificationPreference(userId: string) {
    try {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { notificationOptIn: true } });
      if (!user) throw new ForbiddenException('Account unavailable');
      return { enabled: user.notificationOptIn };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Notification preference unavailable');
    }
  }

  async setNotificationPreference(userId: string, enabled: unknown) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('Explicit boolean consent required');
    try {
      return await this.prisma.$transaction(async tx => {
        await this.lockUser(tx, userId);
        const user = await tx.user.findUnique({ where: {id:userId}, select:{notificationOptIn:true} });
        if (!user) throw new ForbiddenException('Account unavailable');
        await tx.user.update({where:{id:userId},data:{notificationOptIn:enabled}});
        // Clear all device associations when consent is withdrawn. New
        // registrations use the same user-row lock and recheck consent.
        if (!enabled) await tx.deviceToken.deleteMany({where:{userId}});
        if (user.notificationOptIn !== enabled) await tx.auditLog.create({data:{actorId:userId,action:'NOTIFICATION_CONSENT_CHANGED',entityType:'User',entityId:userId,metadata:{enabled}}});
        return {enabled};
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Notification preference unavailable');
    }
  }

  async registerPushToken(userId: string | undefined, token: unknown, platform: unknown) {
    if (!userId) throw new ForbiddenException('Authentication required');
    if (typeof token !== 'string' || token.length > 200 || !Expo.isExpoPushToken(token) || (platform !== 'android' && platform !== 'ios')) {
      throw new BadRequestException('Invalid push token or platform');
    }
    try {
      return await this.prisma.$transaction(async tx => {
        await this.lockUser(tx, userId);
        const user = await tx.user.findUnique({where:{id:userId},select:{notificationOptIn:true}});
        if (!user?.notificationOptIn) throw new ForbiddenException('Notification consent required');
        const existing = await tx.deviceToken.findUnique({where:{token},select:{userId:true}});
        if (existing && existing.userId !== userId) throw new ConflictException('Device subscription belongs to another account');
        if (existing) await tx.deviceToken.update({where:{token},data:{platform,consentGrantedAt:new Date()}});
        else await tx.deviceToken.create({data:{userId,token,platform,consentGrantedAt:new Date()}});
        return {registered:true};
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if ((error as {code?:string})?.code === 'P2002') throw new ConflictException('Device subscription conflict');
      throw new ServiceUnavailableException('Push token registration unavailable');
    }
  }

  private async lockUser(tx: Prisma.TransactionClient, userId: string) {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    if (rows.length !== 1) throw new ForbiddenException('Account unavailable');
  }

  async sendVerifiedReleaseOnce(version: string, artifactUrl: string) {
    // Gate again at the external-call boundary. Claim a durable receipt before
    // sending, preventing duplicate broadcasts across retries/replicas. Failure
    // requires operator reconciliation rather than an unsafe automatic replay.
    if (process.env.NODE_ENV !== 'production' || process.env.SHAFAQ_ENABLE_RELEASE_UPDATES !== 'true') {
      throw new ServiceUnavailableException('External release notifications are disabled');
    }
    if (!/^v\d+\.\d+\.\d+$/.test(version) || artifactUrl !== `https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/${version}/shafaq.apk`) {
      throw new ServiceUnavailableException('Release not verified');
    }
    try {
      await this.prisma.auditLog.create({ data: { id: `github-release:${version}`, action: 'RELEASE_NOTIFICATION_CLAIMED', entityType: 'Release', entityId: version } });
    } catch (error) {
      if ((error as {code?:string})?.code === 'P2002') return { sent: 0, failures: 0, duplicate: true };
      throw new ServiceUnavailableException('Release notification receipt unavailable');
    }
    return this.sendReleaseNotification(version, artifactUrl);
  }

  private async sendReleaseNotification(version: string, directApkUrl: string) {
    const devices = await this.prisma.deviceToken.findMany({where:{user:{notificationOptIn:true},consentGrantedAt:{not:null}}});

    if (devices.length === 0) {
      this.logger.log('No devices registered for push notifications.');
      return { sent: 0, failures: 0 };
    }

    // Default to the authoritative release URL if no specific APK URL is passed
    const finalApkUrl = directApkUrl;

    const messages: ExpoPushMessage[] = devices.map(device => ({
      to: device.token,
      sound: 'default',
      title: 'تحديث جديد متاح 🚀',
      body: 'تم إطلاق نسخة جديدة من شفق. اضغط هنا للتحديث الآن.',
      data: {
        type: 'APP_UPDATE',
        version,
        directApkUrl: finalApkUrl
      },
      channelId: 'app_updates',
    }));

    const chunks = this.expo.chunkPushNotifications(messages);
    let successCount = 0;
    let failureCount = 0;

    for (const chunk of chunks) {
      try {
        // Avoid notifications to withdrawn/deleted subscriptions selected in an earlier batch. Provider-queued messages cannot be recalled.
        const tokens = chunk.map(msg => typeof msg.to === 'string' ? msg.to : '').filter(Boolean);
        const permitted = new Set((await this.prisma.deviceToken.findMany({where:{token:{in:tokens},user:{notificationOptIn:true},consentGrantedAt:{not:null}},select:{token:true}})).map(d=>d.token));
        const eligible = chunk.filter(msg=>typeof msg.to==='string' && permitted.has(msg.to));
        if (!eligible.length) continue;
        const ticketChunk = await this.expo.sendPushNotificationsAsync(eligible);
        for (const ticket of ticketChunk) {
          if (ticket.status === 'error') {
            failureCount++;
            this.logger.warn('Push notification failed');
          } else {
            successCount++;
          }
        }
      } catch (error: any) {
        this.logger.error('Failed to send push notification chunk');
        failureCount += chunk.length;
      }
    }

    this.logger.log(`Sent release notifications: ${successCount} successful, ${failureCount} failed.`);
    return { sent: successCount, failures: failureCount };
  }
}

function compareVersions(v1: string, v2: string): number {
  const parts1 = v1.split('.').map((p) => parseInt(p, 10) || 0);
  const parts2 = v2.split('.').map((p) => parseInt(p, 10) || 0);

  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const p1 = parts1[i] || 0;
    const p2 = parts2[i] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
}
