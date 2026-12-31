import {
    BadRequestException,
    Injectable,
    InternalServerErrorException,
    OnModuleInit,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import type {
    PrivateStoragePort,
    StoredPrivateFile,
} from './private-storage.port.js';

@Injectable()
export class PrivateDiskStorageService implements PrivateStoragePort, OnModuleInit {
    private get root() {
        const configured = process.env.SHAFAQ_PRIVATE_STORAGE_PATH;
        if (!configured || !isAbsolute(configured)) {
            throw new InternalServerErrorException('Private prescription storage requires a configured absolute path');
        }
        return resolve(configured);
    }

    async onModuleInit() {
        if (process.env.NODE_ENV === 'production') await this.assertReady();
    }

    /** Never bootstrap a missing directory or marker: a missing mount must fail closed. */
    async assertReady() {
        this.getSecret();
        const root = this.root;
        try {
            const directory = await lstat(root);
            if (!directory.isDirectory() || directory.isSymbolicLink() || await realpath(root) !== root) {
                throw new Error('Invalid storage directory');
            }
            // Production containers are POSIX; reject files/directories shared with
            // other users or owned by another user. Test/dev Windows checks still
            // require canonical directories and explicit paths, but ACLs differ.
            if (process.platform !== 'win32' && ((directory.mode & 0o077) !== 0 || directory.uid !== process.getuid?.())) {
                throw new Error('Storage directory is not private');
            }
            await access(root, constants.R_OK | constants.W_OK | constants.X_OK);
            if (process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test' || process.env.SHAFAQ_PRIVATE_STORAGE_ID) {
                const expected = process.env.SHAFAQ_PRIVATE_STORAGE_ID;
                if (!expected || !/^[a-zA-Z0-9_-]{16,128}$/.test(expected) ||
                    (process.env.NODE_ENV === 'test' && !expected.startsWith('shafaq-test-')) ||
                    (process.env.NODE_ENV === 'production' && expected.startsWith('shafaq-test-'))) {
                    throw new Error('Storage identity is required');
                }
                const marker = await this.openPrivateFile(join(root, '.shafaq-storage-id'));
                try {
                    const metadata = await marker.stat();
                    if (metadata.size > 129 || (await marker.readFile('utf8')).trim() !== expected) {
                        throw new Error('Storage identity does not match');
                    }
                } finally { await marker.close(); }
            }
            return root;
        } catch {
            throw new InternalServerErrorException('Private prescription storage identity or permissions are invalid');
        }
    }

    private async openPrivateFile(path: string) {
        // O_NOFOLLOW rejects symlinks atomically on POSIX. lstat adds explicit
        // protection on platforms where that flag is unavailable.
        const before = await lstat(path);
        if (before.isSymbolicLink() || !before.isFile()) throw new Error('Not a private regular file');
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            const file = await handle.stat();
            if (!file.isFile() || file.nlink !== 1 || file.ino !== before.ino || file.dev !== before.dev ||
                (process.platform !== 'win32' && ((file.mode & 0o077) !== 0 || file.uid !== process.getuid?.()))) {
                throw new Error('File is not private');
            }
            return handle;
        } catch (error) {
            await handle.close();
            throw error;
        }
    }

    private getSecret() {
        const secret = process.env.SHAFAQ_STORAGE_SIGNING_SECRET;
        if (!secret || secret.trim().length < 32) {
            throw new InternalServerErrorException(
                'Private storage signing secret is not configured',
            );
        }
        return secret;
    }

    async put(input: {
        bytes: Buffer;
        extension: string;
    }): Promise<StoredPrivateFile> {
        // The port receives an extension (e.g. '.png'), not a filename.
        const extension = input.extension.toLowerCase();
        if (!['.jpg', '.png', '.webp'].includes(extension)) {
            throw new BadRequestException('Invalid private storage file extension');
        }
        await this.assertReady(); // Never create a prescription that cannot be read safely.
        const storageKey = randomUUID() + extension;
        const absolutePath = this.resolveSafe(storageKey);

        let created = false;
        try {
            const handle = await open(absolutePath, 'wx', 0o600);
            created = true;
            try {
                await handle.writeFile(input.bytes);
                await handle.sync();
            } finally { await handle.close(); }
            // Sync the directory entry as well as file bytes before the database
            // can reference the key, on production's POSIX filesystem.
            if (process.platform !== 'win32') {
                const directory = await open(this.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
                try { await directory.sync(); } finally { await directory.close(); }
            }
        } catch {
            // Remove only the new file this call created, never an existing path.
            if (created) await unlink(absolutePath).catch(() => undefined);
            throw new InternalServerErrorException('Private prescription storage is unavailable');
        }

        return {
            storageKey,
            sizeBytes: input.bytes.byteLength,
        };
    }

    async read(storageKey: string) {
        await this.assertReady();
        const path = this.resolveSafe(storageKey);
        try {
            const handle = await this.openPrivateFile(path);
            try {
                const size = (await handle.stat()).size;
                const maxBytes = Number(process.env.SHAFAQ_PRESCRIPTION_MAX_BYTES ?? 10 * 1024 * 1024);
                if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !size || size > maxBytes) throw new Error('File size invalid');
                return await handle.readFile();
            } finally { await handle.close(); }
        } catch {
            throw new InternalServerErrorException('Private prescription file unavailable');
        }
    }

    /** Only for unreferenced uploads after a failed transaction; not a retention job. */
    async delete(storageKey: string) {
        await this.assertReady();
        const path = this.resolveSafe(storageKey);
        try {
            const handle = await this.openPrivateFile(path);
            await handle.close();
            await unlink(path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw new InternalServerErrorException('Unreferenced private file cleanup failed');
            }
        }
    }

    createSignedToken(storageKey: string, actorUserId: string, expiresAt: number) {
        const payload = Buffer.from(
            JSON.stringify({ storageKey, actorUserId, expiresAt }),
        ).toString('base64url');
        const signature = createHmac(
            'sha256',
            this.getSecret(),
        )
            .update('shafaq:prescription-url:v1\0')
            .update(payload)
            .digest('base64url');

        return payload + '.' + signature;
    }

    verifySignedToken(token: string) {
        const [payload, signature, extra] = token.split('.');
        if (!payload || !signature || extra !== undefined) {
            throw new BadRequestException('Invalid signed file URL');
        }

        const expected = createHmac(
            'sha256',
            this.getSecret(),
        )
            .update('shafaq:prescription-url:v1\0')
            .update(payload)
            .digest('base64url');

        const actualBuffer = Buffer.from(signature);
        const expectedBuffer = Buffer.from(expected);

        if (
            actualBuffer.length !== expectedBuffer.length ||
            !timingSafeEqual(actualBuffer, expectedBuffer)
        ) {
            throw new BadRequestException('Invalid signed file URL');
        }

        let parsed: {
            storageKey?: unknown;
            actorUserId?: unknown;
            expiresAt?: unknown;
        };

        try {
            parsed = JSON.parse(
                Buffer.from(payload, 'base64url').toString('utf8'),
            );
        } catch {
            throw new BadRequestException('Invalid signed file URL');
        }

        if (
            typeof parsed.storageKey !== 'string' ||
            typeof parsed.actorUserId !== 'string' ||
            !parsed.actorUserId ||
            typeof parsed.expiresAt !== 'number' ||
            !Number.isSafeInteger(parsed.expiresAt) ||
            parsed.expiresAt <= Date.now()
        ) {
            throw new BadRequestException('Signed file URL has expired');
        }

        this.resolveSafe(parsed.storageKey);

        return {
            storageKey: parsed.storageKey,
            actorUserId: parsed.actorUserId,
            expiresAt: parsed.expiresAt,
        };
    }

    private resolveSafe(storageKey: string) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i.test(storageKey)) {
            throw new BadRequestException('Invalid private storage key');
        }

        const absolutePath = resolve(join(this.root, storageKey));
        const rootWithSeparator = this.root.endsWith('/') ||
            this.root.endsWith('\\')
            ? this.root
            : this.root + '/';

        if (
            absolutePath !== this.root &&
            !absolutePath.startsWith(rootWithSeparator) &&
            !absolutePath.startsWith(this.root + '\\')
        ) {
            throw new BadRequestException('Invalid private storage key');
        }

        return absolutePath;
    }
}
