import { chmod, link, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateDiskStorageService } from './private-disk-storage.service.js';

describe('Private storage identity and access guard', () => {
    let root: string;
    let storage: PrivateDiskStorageService;
    let identity: string;
    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'shafaq-storage-guard-'));
        identity = 'shafaq-test-' + randomBytes(16).toString('hex');
        vi.stubEnv('NODE_ENV', 'test');
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', root);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_ID', identity);
        vi.stubEnv('SHAFAQ_STORAGE_SIGNING_SECRET', randomBytes(32).toString('hex'));
        storage = new PrivateDiskStorageService();
    });
    afterEach(async () => {
        vi.unstubAllEnvs();
        await chmod(root, 0o700).catch(() => undefined);
        // Delete only the fresh synthetic fixture directory allocated above.
        await rm(root, { force: true, recursive: true });
    });
    const fixture = Buffer.from('synthetic image content');
    const mark = async (id: string, root: string) => writeFile(join(root, '.shafaq-storage-id'), id, { mode: 0o600, flag: 'wx' });

    it('never creates missing storage or a missing marker automatically', async () => {
        await expect(storage.put({ bytes: fixture, extension: '.png' })).rejects.toThrow('identity or permissions');
        expect(await readdir(root)).toEqual([]);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', join(root, 'absent-volume'));
        await expect(storage.put({ bytes: fixture, extension: '.png' })).rejects.toThrow('identity or permissions');
        expect(await readdir(root)).toEqual([]);
    });

    it('refuses mismatched identity and requires a distinct explicit production marker before startup', async () => {
        await mark(identity, root);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_ID', 'shafaq-test-wrong-marker');
        await expect(storage.put({ bytes: fixture, extension: '.png' })).rejects.toThrow('identity or permissions');
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_ID', identity);
        vi.stubEnv('NODE_ENV', 'production'); // no application/production connection; only the owned temporary directory
        await expect(storage.onModuleInit()).rejects.toThrow('identity or permissions');
        const simulated = 'shafaq-simulation-' + randomBytes(16).toString('hex');
        await writeFile(join(root, '.shafaq-storage-id'), simulated);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_ID', simulated);
        await expect(storage.onModuleInit()).resolves.toBeUndefined();
    });

    it.skipIf(process.platform === 'win32')('rejects shared directory or symlink/hardlink/over-permissive file access', async () => {
        await mark(identity, root);
        await chmod(root, 0o755);
        await expect(storage.put({ bytes: fixture, extension: '.png' })).rejects.toThrow('identity or permissions');
        await chmod(root, 0o700);
        const saved = await storage.put({ bytes: fixture, extension: '.png' });
        const original = join(root, saved.storageKey);
        expect((await stat(original)).mode & 0o777).toBe(0o600);
        expect(await storage.read(saved.storageKey)).toEqual(fixture);
        const symlinkKey = randomUUID() + '.png';
        await symlink(original, join(root, symlinkKey));
        await expect(storage.read(symlinkKey)).rejects.toThrow('file unavailable');
        await expect(storage.delete(symlinkKey)).rejects.toThrow('cleanup failed');
        expect(await readFile(original)).toEqual(fixture);
        const hardlinkKey = randomUUID() + '.png';
        await link(original, join(root, hardlinkKey));
        await expect(storage.read(saved.storageKey)).rejects.toThrow('file unavailable');
        await expect(storage.read(hardlinkKey)).rejects.toThrow('file unavailable');
        const shared = await storage.put({ bytes: fixture, extension: '.png' });
        await chmod(join(root, shared.storageKey), 0o644);
        await expect(storage.read(shared.storageKey)).rejects.toThrow('file unavailable');
    });
});
