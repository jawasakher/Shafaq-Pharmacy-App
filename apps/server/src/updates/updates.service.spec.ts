import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { UpdatesService } from './updates.service.js';

const artifact = 'https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/v1.2.3/shafaq.apk';
function fixture() {
  const prisma = { auditLog: { create: vi.fn() }, deviceToken: { findMany: vi.fn().mockResolvedValue([]) } };
  return { prisma, service: new UpdatesService(prisma as unknown as PrismaService) };
}
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('release provider safety', () => {
  it('refuses real release network or broadcasts in tests even if flag is enabled', async () => {
    vi.stubEnv('NODE_ENV','test'); vi.stubEnv('SHAFAQ_ENABLE_RELEASE_UPDATES','true');
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
    const { prisma, service } = fixture();
    await expect(service.getLatestRelease()).rejects.toMatchObject({status:503});
    await expect(service.sendVerifiedReleaseOnce('v1.2.3',artifact)).rejects.toMatchObject({status:503});
    expect(fetch).not.toHaveBeenCalled(); expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
  it('does not fall back to fabricated metadata when upstream is missing a verified APK digest', async () => {
    vi.stubEnv('NODE_ENV','production'); vi.stubEnv('SHAFAQ_ENABLE_RELEASE_UPDATES','true');
    vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({ tag_name:'v1.2.3', assets:[{name:'shafaq.apk',state:'uploaded',browser_download_url:artifact}], draft:false, prerelease:false }));
    const {service}=fixture(); await expect(service.getLatestRelease()).rejects.toMatchObject({status:503});
  });
  it('claims a persistent release receipt; a duplicate does not broadcast', async () => {
    vi.stubEnv('NODE_ENV','production'); vi.stubEnv('SHAFAQ_ENABLE_RELEASE_UPDATES','true');
    const {prisma,service}=fixture();
    prisma.auditLog.create.mockResolvedValueOnce({}).mockRejectedValueOnce({code:'P2002'});
    expect(await service.sendVerifiedReleaseOnce('v1.2.3',artifact)).toEqual({sent:0,failures:0});
    expect(await service.sendVerifiedReleaseOnce('v1.2.3',artifact)).toEqual({sent:0,failures:0,duplicate:true});
    expect(prisma.deviceToken.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.deviceToken.findMany).toHaveBeenCalledWith({where:{user:{notificationOptIn:true},consentGrantedAt:{not:null}}});
    await expect(service.sendVerifiedReleaseOnce('v1.2.3','https://untrusted.invalid/app.apk')).rejects.toMatchObject({status:503});
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(2);
  });
});
