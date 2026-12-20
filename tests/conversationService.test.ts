import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ConversationService } from '../src/services/conversationService';
import { sendLastMessagePreview } from '../src/bot/resumePreview';

describe('ConversationService workspace parsing', () => {
    const service = new ConversationService();

    it('extracts single workspace correctly', () => {
        const raw = JSON.stringify(['file:///Users/test/project1']);
        // @ts-ignore
        const { primary, all } = service.parseWorkspaceUris(raw);
        expect(primary).toBe('/Users/test/project1');
        expect(all).toEqual(['/Users/test/project1']);
    });

    it('extracts multiple workspaces correctly', () => {
        const raw = JSON.stringify([
            'file:///Users/mkloouo/Projects/mmyway/main',
            'file:///Users/mkloouo/Projects/tmyway-app'
        ]);
        // @ts-ignore
        const { primary, all } = service.parseWorkspaceUris(raw);
        expect(primary).toBe('/Users/mkloouo/Projects/mmyway/main');
        expect(all).toEqual([
            '/Users/mkloouo/Projects/mmyway/main',
            '/Users/mkloouo/Projects/tmyway-app'
        ]);
    });

    it('handles null, undefined and invalid json gracefully', () => {
        // @ts-ignore
        expect(service.parseWorkspaceUris(null)).toEqual({ primary: '', all: [] });
        // @ts-ignore
        expect(service.parseWorkspaceUris(undefined)).toEqual({ primary: '', all: [] });
        // @ts-ignore
        expect(service.parseWorkspaceUris('invalid json')).toEqual({ primary: '', all: [] });
    });

    it('reads the last assistant response from transcript_full.jsonl', () => {
        const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'));
        const convId = 'conv-123';
        const logsDir = path.join(tmpBrain, convId, '.system_generated', 'logs');
        fs.mkdirSync(logsDir, { recursive: true });

        fs.writeFileSync(
            path.join(logsDir, 'transcript.jsonl'),
            JSON.stringify({ type: 'PLANNER_RESPONSE', response: 'Truncated', truncated_fields: ['response'] }) + '\n'
        );
        fs.writeFileSync(
            path.join(logsDir, 'transcript_full.jsonl'),
            [
                JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nSalut\n</USER_REQUEST>' }),
                JSON.stringify({ type: 'PLANNER_RESPONSE', response: 'Réponse complète finale.' }),
                JSON.stringify({ type: 'GENERIC', content: 'tool output' }),
            ].join('\n') + '\n'
        );

        const last = service.getLastMessage(convId, tmpBrain);
        expect(last).toEqual({ role: 'assistant', text: 'Réponse complète finale.', createdAt: undefined });
        fs.rmSync(tmpBrain, { recursive: true, force: true });
    });

    it('ignores trailing USER_INPUT and returns the last assistant response', () => {
        const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'));
        const convId = 'conv-456';
        const logsDir = path.join(tmpBrain, convId, '.system_generated', 'logs');
        fs.mkdirSync(logsDir, { recursive: true });

        fs.writeFileSync(
            path.join(logsDir, 'transcript.jsonl'),
            [
                JSON.stringify({ type: 'PLANNER_RESPONSE', response: 'Dernière réponse assistant' }),
                JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nNouvelle requête\n</USER_REQUEST>' }),
            ].join('\n') + '\n'
        );

        const last = service.getLastMessage(convId, tmpBrain);
        expect(last).toEqual({ role: 'assistant', text: 'Dernière réponse assistant', createdAt: undefined });
        fs.rmSync(tmpBrain, { recursive: true, force: true });
    });

    it('returns undefined when transcript does not exist', () => {
        expect(service.getLastMessage('missing-conv', os.tmpdir())).toBeUndefined();
    });
});

describe('sendLastMessagePreview', () => {
    it('sends formatted last message preview to the thread', async () => {
        const fakeApi = { sendMessage: vi.fn().mockResolvedValue({}) } as any;
        const fakeConvService = {
            getLastMessage: vi.fn().mockReturnValue({ role: 'assistant', text: 'Voici le **résumé**.' }),
        } as any;

        await sendLastMessagePreview(fakeApi, 12345, fakeConvService, 'conv-1', 77);
        expect(fakeApi.sendMessage).toHaveBeenCalledTimes(1);
        const [chatId, text, opts] = fakeApi.sendMessage.mock.calls[0];
        expect(chatId).toBe(12345);
        expect(text).toContain('Dernière réponse');
        expect(text).toContain('<b>résumé</b>');
        expect(opts).toEqual({ parse_mode: 'HTML', message_thread_id: 77 });
    });

    it('does nothing when no last message is available', async () => {
        const fakeApi = { sendMessage: vi.fn() } as any;
        const fakeConvService = { getLastMessage: vi.fn().mockReturnValue(undefined) } as any;

        await sendLastMessagePreview(fakeApi, 12345, fakeConvService, 'conv-none');
        expect(fakeApi.sendMessage).not.toHaveBeenCalled();
    });
});
