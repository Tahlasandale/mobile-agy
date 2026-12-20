import { Api } from 'grammy';
import { ConversationService } from '../services/conversationService';
import { formatForTelegram } from '../utils/telegramFormatter';
import { logger } from '../utils/logger';

const MAX_PREVIEW_CHARS = 3000;

/**
 * Sends the last recorded message of a resumed conversation into the Telegram chat.
 */
export async function sendLastMessagePreview(
    api: Api,
    chatId: number,
    convService: ConversationService,
    conversationId: string,
    threadId?: number
): Promise<void> {
    const last = convService.getLastMessage(conversationId);
    if (!last || !last.text) return;

    const clipped = last.text.length > MAX_PREVIEW_CHARS
        ? `${last.text.slice(0, MAX_PREVIEW_CHARS).trimEnd()}\n…`
        : last.text;

    const roleLabel = last.role === 'assistant' ? 'Antigravity' : 'Vous';
    const header = `💬 <b>Dernier message (${roleLabel}) :</b>\n\n`;
    const bodyHtml = formatForTelegram(clipped);
    const fullHtml = `${header}${bodyHtml}`;

    const opts: Record<string, any> = { parse_mode: 'HTML' };
    if (threadId !== undefined) {
        opts.message_thread_id = threadId;
    }

    try {
        await api.sendMessage(chatId, fullHtml, opts);
    } catch (err: any) {
        logger.warn('[ResumePreview] HTML send failed, falling back to plain text:', err?.message || err);
        const plainOpts: Record<string, any> = {};
        if (threadId !== undefined) {
            plainOpts.message_thread_id = threadId;
        }
        try {
            await api.sendMessage(chatId, `💬 Dernier message (${roleLabel}) :\n\n${clipped}`, plainOpts);
        } catch {}
    }
}
