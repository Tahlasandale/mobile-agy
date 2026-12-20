import Database from 'better-sqlite3';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { logger } from '../utils/logger';

export interface ConversationSummary {
    conversationId: string;
    title: string;
    workspacePath: string;
    workspacePaths?: string[];
    lastModified: string;
}

export interface SearchResult {
    items: ConversationSummary[];
    totalCount: number;
    totalPages: number;
    page: number;
}

export interface LastConversationMessage {
    role: 'assistant' | 'user';
    text: string;
    createdAt?: string;
}

export class ConversationService {
    private readonly dbPath: string;

    constructor() {
        this.dbPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversation_summaries.db');
    }

    public search(query: string = '', page: number = 0, pageSize: number = 6): SearchResult {
        if (!fs.existsSync(this.dbPath)) {
            logger.warn(`[ConversationService] Database not found at ${this.dbPath}`);
            return { items: [], totalCount: 0, totalPages: 0, page: 0 };
        }

        try {
            const db = new Database(this.dbPath, { readonly: true });
            const trimmed = query.trim();
            const baseFilter = `(parent_conversation_id IS NULL OR parent_conversation_id = '')`;
            const sqlFilter = trimmed
                ? `WHERE ${baseFilter} AND (title LIKE ? OR workspace_uris LIKE ?)`
                : `WHERE ${baseFilter}`;
            const params = trimmed ? [`%${trimmed}%`, `%${trimmed}%`] : [];

            const countStmt = db.prepare(`SELECT COUNT(*) as count FROM conversation_summaries ${sqlFilter}`);
            const countRow = countStmt.get(...params) as any;
            const totalCount = countRow ? countRow.count : 0;
            const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
            const safePage = Math.max(0, Math.min(page, totalPages - 1));

            const offset = safePage * pageSize;
            const stmt = db.prepare(`
                SELECT conversation_id, title, workspace_uris, datetime(last_modified_time) as last_modified
                FROM conversation_summaries
                ${sqlFilter}
                ORDER BY last_modified_time DESC
                LIMIT ? OFFSET ?
            `);
            const rows = stmt.all(...params, pageSize, offset) as any[];
            db.close();

            const items = rows.map((row) => {
                const { primary, all } = this.parseWorkspaceUris(row.workspace_uris);

                return {
                    conversationId: row.conversation_id,
                    title: (row.title || 'Untitled Chat').replace(/^"(.*)"$/, '$1'),
                    workspacePath: primary,
                    workspacePaths: all,
                    lastModified: row.last_modified,
                };
            });

            return { items, totalCount, totalPages, page: safePage };
        } catch (err: any) {
            logger.error('[ConversationService] Error searching conversation summaries:', err?.message || err);
            return { items: [], totalCount: 0, totalPages: 0, page: 0 };
        }
    }

    public listRecent(limit: number = 6): ConversationSummary[] {
        return this.search('', 0, limit).items;
    }

    public getSummary(conversationId: string): ConversationSummary | undefined {
        if (!fs.existsSync(this.dbPath)) return undefined;

        try {
            const db = new Database(this.dbPath, { readonly: true });
            const stmt = db.prepare(`
                SELECT conversation_id, title, workspace_uris, datetime(last_modified_time) as last_modified
                FROM conversation_summaries
                WHERE conversation_id = ?
            `);
            const row = stmt.get(conversationId) as any;
            db.close();

            if (!row) return undefined;

            const { primary, all } = this.parseWorkspaceUris(row.workspace_uris);

            return {
                conversationId: row.conversation_id,
                title: (row.title || 'Untitled Chat').replace(/^"(.*)"$/, '$1'),
                workspacePath: primary,
                workspacePaths: all,
                lastModified: row.last_modified,
            };
        } catch (err: any) {
            logger.error(`[ConversationService] Error getting summary for ${conversationId}:`, err?.message || err);
            return undefined;
        }
    }

    private parseWorkspaceUris(rawJson: string | null | undefined): { primary: string; all: string[] } {
        let primary = '';
        const all: string[] = [];
        if (!rawJson) return { primary, all };

        try {
            const parsed = JSON.parse(rawJson);
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (typeof item === 'string') {
                        all.push(item.replace(/^file:\/\//, ''));
                    }
                }
                if (all.length > 0) primary = all[0];
            }
        } catch {}

        return { primary, all };
    }

    /**
     * Reads the most recent user or assistant text message from the conversation's transcript.
     */
    public getLastMessage(
        conversationId: string,
        brainDir: string = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
    ): LastConversationMessage | undefined {
        if (!conversationId) return undefined;

        const logsDir = path.join(brainDir, conversationId, '.system_generated', 'logs');
        const fullPath = path.join(logsDir, 'transcript_full.jsonl');
        const compactPath = path.join(logsDir, 'transcript.jsonl');
        const targetPath = fs.existsSync(fullPath) ? fullPath : (fs.existsSync(compactPath) ? compactPath : null);
        if (!targetPath) return undefined;

        try {
            const stat = fs.statSync(targetPath);
            if (stat.size === 0) return undefined;

            const maxTailBytes = 256 * 1024;
            const startOffset = Math.max(0, stat.size - maxTailBytes);
            const length = stat.size - startOffset;
            const buffer = Buffer.alloc(length);
            const fd = fs.openSync(targetPath, 'r');
            try {
                fs.readSync(fd, buffer, 0, length, startOffset);
            } finally {
                fs.closeSync(fd);
            }

            const lines = buffer.toString('utf8').split('\n');
            // Drop potentially partial first line when reading from a non-zero offset
            if (startOffset > 0 && lines.length > 0) {
                lines.shift();
            }

            for (let i = lines.length - 1; i >= 0; i--) {
                const raw = lines[i].trim();
                if (!raw) continue;
                try {
                    const entry = JSON.parse(raw);
                    if (entry?.type === 'PLANNER_RESPONSE' && typeof entry.response === 'string') {
                        const text = entry.response.trim();
                        if (text) {
                            return { role: 'assistant', text, createdAt: entry.created_at };
                        }
                    } else if (entry?.type === 'USER_INPUT' && typeof entry.content === 'string') {
                        const text = entry.content
                            .replace(/^<USER_REQUEST>\s*/i, '')
                            .replace(/\s*<\/USER_REQUEST>[\s\S]*$/i, '')
                            .trim();
                        if (text) {
                            return { role: 'user', text, createdAt: entry.created_at };
                        }
                    }
                } catch {}
            }
        } catch (err: any) {
            logger.warn(`[ConversationService] Failed reading last message for ${conversationId}:`, err?.message || err);
        }

        return undefined;
    }
}
