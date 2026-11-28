/**
 * Creates pi agent sessions (SDK, no TUI) with the app's tools, tracing and the CHECK24 providers.
 * Sessions keep everything in memory; pi's agent directory is the app-private .pi-agent/ so the user's global pi
 * packages, extensions and settings stay out.
 */
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import archAgentExtension from './extension.ts';
import tracingExtension from './tracing-extension.ts';
import check24Providers, { CHECK24_ENV } from './providers.ts';

export const APP = path.resolve(import.meta.dirname, '..');
const AGENT_DIR = path.join(APP, '.pi-agent');
const USER_AGENT_DIR = path.join(homedir(), '.pi', 'agent');

/** Environment variable pi reads a provider's API key from, for providers whose name does not give it. */
const PROVIDER_ENV: Record<string, string> = { hackatum: CHECK24_ENV, 'hackatum-anthropic': CHECK24_ENV, 'opencode-go': 'OPENCODE_API_KEY', opencode: 'OPENCODE_API_KEY', google: 'GEMINI_API_KEY' };

export async function modelRuntime(modelId: string) {
    mkdirSync(AGENT_DIR, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
    const [provider, ...rest] = modelId.split('/');
    const envVar = PROVIDER_ENV[provider] ?? `${provider.toUpperCase().replace(/-/g, '_')}_API_KEY`;
    if (!provider.startsWith('hackatum') && !process.env[envVar]) {
        // A key the user stored with pi for this provider: kept in this process's environment only, never written.
        try {
            const key = execFileSync('pi', ['auth', 'print-api-key', '--provider', provider], {
                env: { ...process.env, PI_CODING_AGENT_DIR: USER_AGENT_DIR }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
            if (key) process.env[envVar] = key;
        } catch { /* pi reports the missing key itself */ }
    }
    if (provider.startsWith('hackatum') && !process.env[CHECK24_ENV]) {
        throw new Error(`${modelId} needs ${CHECK24_ENV}; run the agent under a cylinder grant with the hackatum26-llm profile (apps/arch-agent/README.md)`);
    }
    const runtime = await ModelRuntime.create({ authPath: path.join(USER_AGENT_DIR, 'auth.json'), modelsPath: null });
    check24Providers(runtime);
    const model = runtime.getModel(provider, rest.join('/'));
    if (!model) throw new Error(`model ${modelId} not found in pi's catalog`);
    return { runtime, model };
}

export async function newSession(opts: { runtime: any; model: any; thinking: string; systemPrompt: string; tools: string[] }) {
    const settingsManager = SettingsManager.create(APP, AGENT_DIR, { projectTrusted: true });
    settingsManager.applyOverrides({ compaction: { enabled: false } } as any);
    const resourceLoader = new DefaultResourceLoader({
        cwd: APP, agentDir: AGENT_DIR, settingsManager,
        noContextFiles: true, noSkills: true, noPromptTemplates: true, noExtensions: true,
        extensionFactories: [check24Providers, archAgentExtension, tracingExtension],
        systemPrompt: opts.systemPrompt,
    });
    await resourceLoader.reload({ resolveProjectTrust: async () => true });
    const errors = resourceLoader.getExtensions().errors;
    if (errors.length) console.error('extension errors:', errors);
    const { session } = await createAgentSession({
        cwd: APP, agentDir: AGENT_DIR, model: opts.model, thinkingLevel: opts.thinking as any, modelRuntime: opts.runtime,
        resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(APP), tools: opts.tools,
    });
    await (session as any).bindExtensions?.({});
    return session;
}
