import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { PassThrough } from 'stream';
import { AgyStreamService, getConversationDiskMtimeMs } from '../src/services/agyStreamService';
import * as launcher from '../src/services/agyDaemonLauncher';
import { canCreateTopicsForChat } from '../src/bot';

describe('CLI <-> Telegram Handoff & Topic Support', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'magy-handoff-'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    describe('getConversationDiskMtimeMs', () => {
        it('returns 0 when conversation files do not exist or id is empty', () => {
            expect(getConversationDiskMtimeMs('', tmpDir)).toBe(0);
            expect(getConversationDiskMtimeMs('non-existent-id', tmpDir)).toBe(0);
        });

        it('returns .db mtime when only .db exists', () => {
            const dbFile = path.join(tmpDir, 'conv-1.db');
            fs.writeFileSync(dbFile, 'sqlite');
            const targetTime = new Date(1_700_000_000_000);
            fs.utimesSync(dbFile, targetTime, targetTime);

            expect(getConversationDiskMtimeMs('conv-1', tmpDir)).toBeCloseTo(1_700_000_000_000, -2);
        });

        it('returns newer .db-wal mtime when WAL is more recent than .db', () => {
            const dbFile = path.join(tmpDir, 'conv-2.db');
            const walFile = path.join(tmpDir, 'conv-2.db-wal');
            fs.writeFileSync(dbFile, 'sqlite');
            fs.writeFileSync(walFile, 'wal');

            const oldTime = new Date(1_700_000_000_000);
            const newTime = new Date(1_700_000_050_000);
            fs.utimesSync(dbFile, oldTime, oldTime);
            fs.utimesSync(walFile, newTime, newTime);

            expect(getConversationDiskMtimeMs('conv-2', tmpDir)).toBeCloseTo(1_700_000_050_000, -2);
        });
    });

    describe('canCreateTopicsForChat', () => {
        it('returns false when useTopics is disabled or chatType is missing', () => {
            expect(canCreateTopicsForChat(false, 'supergroup', true)).toBe(false);
            expect(canCreateTopicsForChat(true, undefined, true)).toBe(false);
        });

        it('returns true for supergroup when useTopics is enabled', () => {
            expect(canCreateTopicsForChat(true, 'supergroup', false)).toBe(true);
        });

        it('returns true for private chat only when has_topics_enabled is true', () => {
            expect(canCreateTopicsForChat(true, 'private', true)).toBe(true);
            expect(canCreateTopicsForChat(true, 'private', false)).toBe(false);
            expect(canCreateTopicsForChat(true, 'private', undefined)).toBe(false);
        });

        it('returns false for regular group chats', () => {
            expect(canCreateTopicsForChat(true, 'group', true)).toBe(false);
        });
    });

    describe('AgyStreamService warm daemon handoff invalidation', () => {
        function makeFakeSocket(): net.Socket {
            const fake = new PassThrough() as any;
            fake.write = vi.fn((_data: any, _enc?: any, cb?: any) => {
                if (typeof cb === 'function') cb();
                return true;
            });
            fake.end = vi.fn();
            const origDestroy = fake.destroy.bind(fake);
            fake.destroy = vi.fn(() => {
                origDestroy();
            });
            return fake as net.Socket;
        }

        it('restarts warm in-memory session when conversationId changes', async () => {
            const service = new AgyStreamService(300);
            const oldSocket = makeFakeSocket();
            const newSocket = makeFakeSocket();

            (service as any).sessions.set('chat:1', {
                socket: oldSocket,
                socketPath: '/tmp/old.sock',
                statePath: '/tmp/old.json',
                sessionId: 'chat:1',
                workspacePath: '/home/bison',
                currentConvId: 'conv-old',
                model: 'gemini-4-neon-medium',
                isBusy: false,
                accumulatedText: '',
                lastTurnCompletedAt: Date.now(),
            });

            const restartSpy = vi.spyOn(service, 'restartSession').mockImplementation(async () => {
                (service as any).sessions.delete('chat:1');
                return true;
            });
            vi.spyOn(launcher, 'tryConnectSocket').mockResolvedValue(null);
            vi.spyOn(launcher, 'launchDaemonProcess').mockResolvedValue(undefined);
            vi.spyOn(launcher, 'waitForSocket').mockResolvedValue(newSocket);

            const session = await (service as any).getOrConnectSession('chat:1', {
                workspacePath: '/home/bison',
                conversationId: 'conv-new',
                model: 'gemini-4-neon-medium',
                prompt: 'hi',
            });

            expect(restartSpy).toHaveBeenCalledWith('chat:1');
            expect(session.currentConvId).toBe('conv-new');
            expect(session.socket).toBe(newSocket);
        });

        it('restarts warm in-memory session when conversation DB is modified externally on disk', async () => {
            const service = new AgyStreamService(300);
            const oldSocket = makeFakeSocket();
            const newSocket = makeFakeSocket();
            const completedAt = 1_700_000_000_000;

            (service as any).sessions.set('chat:2', {
                socket: oldSocket,
                socketPath: '/tmp/old2.sock',
                statePath: '/tmp/old2.json',
                sessionId: 'chat:2',
                workspacePath: '/home/bison',
                currentConvId: 'conv-cli-edited',
                model: 'gemini-4-neon-medium',
                isBusy: false,
                accumulatedText: '',
                lastTurnCompletedAt: completedAt,
            });

            const origStatSync = fs.statSync;
            vi.spyOn(fs, 'statSync').mockImplementation((p: any, ...args: any[]) => {
                if (typeof p === 'string' && p.endsWith('conv-cli-edited.db')) {
                    return { mtimeMs: completedAt + 5000 } as fs.Stats;
                }
                return origStatSync.call(fs, p, ...args);
            });

            const restartSpy = vi.spyOn(service, 'restartSession').mockImplementation(async () => {
                (service as any).sessions.delete('chat:2');
                return true;
            });
            vi.spyOn(launcher, 'tryConnectSocket').mockResolvedValue(null);
            vi.spyOn(launcher, 'launchDaemonProcess').mockResolvedValue(undefined);
            vi.spyOn(launcher, 'waitForSocket').mockResolvedValue(newSocket);

            const session = await (service as any).getOrConnectSession('chat:2', {
                workspacePath: '/home/bison',
                conversationId: 'conv-cli-edited',
                model: 'gemini-4-neon-medium',
                prompt: 'continue',
            });

            expect(restartSpy).toHaveBeenCalledWith('chat:2');
            expect(session.socket).toBe(newSocket);
        });

        it('reuses warm in-memory session when conversation DB was not modified externally', async () => {
            const service = new AgyStreamService(300);
            const existingSocket = makeFakeSocket();
            const completedAt = 1_700_000_000_000;

            (service as any).sessions.set('chat:3', {
                socket: existingSocket,
                socketPath: '/tmp/ok.sock',
                statePath: '/tmp/ok.json',
                sessionId: 'chat:3',
                workspacePath: '/home/bison',
                currentConvId: 'conv-same',
                model: 'gemini-4-neon-medium',
                isBusy: false,
                accumulatedText: '',
                lastTurnCompletedAt: completedAt,
            });

            const origStatSync = fs.statSync;
            vi.spyOn(fs, 'statSync').mockImplementation((p: any, ...args: any[]) => {
                if (typeof p === 'string' && p.endsWith('conv-same.db')) {
                    return { mtimeMs: completedAt + 500 } as fs.Stats;
                }
                return origStatSync.call(fs, p, ...args);
            });

            const restartSpy = vi.spyOn(service, 'restartSession');

            const session = await (service as any).getOrConnectSession('chat:3', {
                workspacePath: '/home/bison',
                conversationId: 'conv-same',
                model: 'gemini-4-neon-medium',
                prompt: 'next turn',
            });

            expect(restartSpy).not.toHaveBeenCalled();
            expect(session.socket).toBe(existingSocket);
        });
    });
});
