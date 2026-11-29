/**
 * Extra model providers: the CHECK24 hackaTUM LLM endpoint (https://hackatum.check24.de/llm).
 *
 * The endpoint passes OpenAI and Anthropic requests through to the vendors; one key per team, a daily
 * spending cap per team. The key is read from CHECK24_LLM_API_KEY at request time (pi resolves "$VAR"),
 * so it is never written anywhere. It comes from the repository's cylinder store (.cylinder/README.md): launch with
 *   cy run --grant "$(cy grant ... --profile hackatum26-llm)" --end-on-exit -- npm run arch-agent -- --model hackatum/gpt-6-luna ...
 * (exact commands in the app README).
 *
 * Input and output prices per 1M tokens are the endpoint's catalogue (hackatum.check24.de/llm.md, 2026-11-28).
 * The catalogue lists no cache prices; cacheRead = 0.1 x input and cacheWrite = 1.25 x input are estimates
 * (the vendors' usual ratios), so costs with heavy caching are approximate.
 *
 * `openrouter-env` (registered when OPENROUTER_API_KEY is set) sends requests to OpenRouter instead, for repositories
 * whose code must not go to the CHECK24 endpoint. Prices are OpenRouter's model list (openrouter.ai/api/v1/models,
 * 2026-11-28); OpenRouter bills no cache writes for these models.
 */
import { env } from 'node:process';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const CHECK24_ENV = 'CHECK24_LLM_API_KEY';
const BASE = 'https://llm.hackatum.check24.de/api/v1/proxy';
const EFFORT = { off: 'none', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };

const cost = (input: number, output: number) => ({ input, output, cacheRead: +(input * 0.1).toFixed(4), cacheWrite: +(input * 1.25).toFixed(4) });
const chat = (id: string, name: string, input: number, output: number, contextWindow: number, extra: Record<string, unknown> = {}) => ({
    type: 'chat', id, name, reasoning: true, input: ['text', 'image'], cost: cost(input, output), contextWindow, maxTokens: 128000, ...extra,
});

/** Registers the providers on a pi extension API or directly on a ModelRuntime (both have registerProvider). */
export default function check24Providers(pi: Pick<ExtensionAPI, 'registerProvider'> | { registerProvider(id: string, config: any): void }) {
    (pi as any).registerProvider('hackatum', {
        name: 'CHECK24 hackaTUM (OpenAI)',
        baseUrl: `${BASE}/openai/auto/v1`,
        apiKey: `$${CHECK24_ENV}`,
        api: 'openai-responses',
        models: [
            chat('gpt-6-luna', 'GPT-6 Luna', 0.12, 0.59, 272000, { thinkingLevelMap: EFFORT }),
            chat('gpt-6-sol', 'GPT-6 Sol', 2.38, 11.88, 272000, { thinkingLevelMap: EFFORT }),
            chat('gpt-6.1-sol', 'GPT-6.1 Sol', 2.38, 11.88, 272000, { thinkingLevelMap: EFFORT }),
            chat('gpt-5.6-luna', 'GPT-5.6 Luna', 0.24, 1.43, 272000, { thinkingLevelMap: EFFORT }),
        ],
    } as any);
    (pi as any).registerProvider('hackatum-anthropic', {
        name: 'CHECK24 hackaTUM (Anthropic)',
        baseUrl: `${BASE}/anthropic/auto`,
        apiKey: `$${CHECK24_ENV}`,
        api: 'anthropic-messages',
        models: [
            chat('claude-haiku-5-5', 'Claude Haiku 5.5', 0.12, 0.59, 200000),
            chat('claude-sonnet-5-5', 'Claude Sonnet 5.5', 2.0, 10.0, 200000),
            chat('claude-opus-5-5', 'Claude Opus 5.5', 4.0, 20.0, 200000),
        ],
    } as any);
    // OpenRouter (chat completions; pi detects OpenRouter's reasoning and routing format from the base URL), with the
    // key from OPENROUTER_API_KEY read at request time. Model ids are OpenRouter's, e.g. openrouter-env/openai/gpt-6-luna.
    if (env.OPENROUTER_API_KEY) {
        const or = (id: string, name: string, input: number, output: number, cacheRead: number) => ({
            ...chat(id, name, input, output, 1000000, { thinkingLevelMap: EFFORT }), cost: { input, output, cacheRead, cacheWrite: 0 },
        });
        (pi as any).registerProvider('openrouter-env', {
            name: 'OpenRouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: '$OPENROUTER_API_KEY',
            api: 'openai-completions',
            models: [
                or('openai/gpt-6-luna', 'GPT-6 Luna (OpenRouter)', 0.1, 0.5, 0.01),
                or('anthropic/claude-haiku-5.5', 'Claude Haiku 5.5 (OpenRouter)', 0.1, 0.5, 0.01),
                or('openai/gpt-6-sol', 'GPT-6 Sol (OpenRouter)', 2.0, 10.0, 0.2),
            ],
        } as any);
    }
    // Any Anthropic-compatible endpoint from the environment (for example a local gateway): ANTHROPIC_BASE_URL plus
    // ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY, read at request time. Priced like the CHECK24 catalogue (an estimate).
    if (process.env.ANTHROPIC_BASE_URL) {
        (pi as any).registerProvider('anthropic-env', {
            name: `Anthropic-compatible endpoint (${process.env.ANTHROPIC_BASE_URL})`,
            baseUrl: process.env.ANTHROPIC_BASE_URL.replace(/\/+$/, ''),
            apiKey: process.env.ANTHROPIC_AUTH_TOKEN ? '$ANTHROPIC_AUTH_TOKEN' : '$ANTHROPIC_API_KEY',
            api: 'anthropic-messages',
            models: [
                chat('claude-haiku-5-5', 'Claude Haiku 5.5', 0.12, 0.59, 200000),
                chat('claude-sonnet-5-5', 'Claude Sonnet 5.5', 2.0, 10.0, 200000),
                chat('claude-opus-5-5', 'Claude Opus 5.5', 4.0, 20.0, 200000),
            ],
        } as any);
    }
}
