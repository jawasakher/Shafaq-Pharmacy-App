import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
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

  async registerPushToken(userId: string | undefined, token: string, platform: string) {
    if (!userId) {
      return { registered: false, reason: 'unauthenticated' };
    }

    if (!Expo.isExpoPushToken(token)) {
      this.logger.warn('Invalid Expo push token received');
      return { registered: false, reason: 'invalid_token_format' };
    }

    try {
      await this.prisma.deviceToken.upsert({
        where: { token },
        create: {
          userId,
          token,
          platform,
        },
        update: {
          userId,
          platform,
          updatedAt: new Date(),
        },
      });

      this.logger.log('Successfully registered push token');
      return { registered: true, userId, platform };
    } catch (error: any) {
      this.logger.error('Failed to register push token');
      return { registered: false, reason: 'db_error' };
    }
  }

  async unregisterPushToken(token: string) {
    try {
      await this.prisma.deviceToken.delete({
        where: { token },
      });
      return { unregistered: true };
    } catch {
      return { unregistered: false };
    }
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
    const devices = await this.prisma.deviceToken.findMany();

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
        const ticketChunk = await this.expo.sendPushNotificationsAsync(chunk);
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
