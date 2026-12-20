import { Bot, Context } from 'grammy';
import { AppConfig } from '../utils/config';
import { DatabaseManager } from '../database/db';
import { WorkspaceService } from '../services/workspaceService';
import { TelegramTopicManager } from '../services/telegramTopicManager';
import { ConversationService, ConversationSummary } from '../services/conversationService';
import { AgyStreamService } from '../services/agyStreamService';

export interface ModelOption {
    id: string;
    label: string;
}

export const AVAILABLE_MODELS: ModelOption[] = [
    { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
];

export interface BotServices {
    bot: Bot;
    config: AppConfig;
    db: DatabaseManager;
    workspaceService: WorkspaceService;
    topicManager: TelegramTopicManager;
    convService: ConversationService;
    agyService: AgyStreamService;
    convCache: Map<string, ConversationSummary>;
    getChannelKey: (ctx: Context, overrideThreadId?: number) => string;
    resolveWorkspace: (channelKey: string) => string;
    canCreateTopics: (ctx: Context) => boolean;
    createConversationTopic: (ctx: Context, title: string) => Promise<number | undefined>;
    executeTurnWithStatus: (
        channelKey: string,
        workspacePath: string,
        userPrompt: string,
        chatId: number,
        threadId: number | undefined,
        statusMsgId: number
    ) => Promise<void>;
    processNextQueuedTurn: (channelKey: string) => Promise<void>;
}
