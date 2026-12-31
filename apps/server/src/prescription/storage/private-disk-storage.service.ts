import {
    BadRequestException,
    Injectable,
    InternalServerErrorException,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import type {
    PrivateStoragePort,
    StoredPrivateFile,
} from './private-storage.port.js';

@Injectable()
export class PrivateDiskStorageService implements PrivateStoragePort {
    private get root() {
        const configured = process.env.SHAFAQ_PRIVATE_STORAGE_PATH;
        if (process.env.NODE_ENV === 'production' && (!configured || !isAbsolute(configured))) {
            throw new InternalServerErrorException('Private prescription storage requires a configured absolute path');
        }
        return resolve(configured ?? './storage/private');
    }

    private getSecret() {
        const secret = process.env.SHAFAQ_STORAGE_SIGNING_SECRET;
        if (!secret || secret.length < 32) {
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
        this.getSecret(); // Never create a prescription that cannot be read safely.
        const storageKey = randomUUID() + extension;
        const absolutePath = this.resolveSafe(storageKey);

        let created = false;
        try {
            await mkdir(dirname(absolutePath), { recursive: true, mode: 0o700 });
            const handle = await open(absolutePath, 'wx', 0o600);
            created = true;
            try {
                await handle.writeFile(input.bytes);
                await handle.sync();
            } finally { await handle.close(); }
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
        return readFile(this.resolveSafe(storageKey));
    }

    async delete(storageKey: string) {
        try {
            await unlink(this.resolveSafe(storageKey));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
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
