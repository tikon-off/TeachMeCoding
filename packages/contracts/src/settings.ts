import { z } from 'zod';
import type { BusinessErrorDetail } from './errors.js';

export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const thinkingLevelSchema = z.enum(thinkingLevels);
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;

export const modelSelectionSchema = z.object({
  provider: z.string().min(1).max(200),
  model: z.string().min(1).max(500),
  thinkingLevel: thinkingLevelSchema,
}).strict();
export type ModelSelection = z.infer<typeof modelSelectionSchema>;

export type AuthMethod = 'api_key' | 'oauth';
export interface ProviderSummary {
  id: string;
  name: string;
  /** Login methods offered by pi-ai. An api-key method without login is ambient-only (env/files). */
  auth: { apiKey?: { name: string; login: boolean }; oauth?: { name: string; label?: string; subscription: boolean } };
  /** Effective configuration from pi-ai auth resolution, never the secret itself. */
  configured: { type: AuthMethod; source?: string } | null;
  /** Credential saved by this app, if any. */
  stored: AuthMethod | null;
  /** A known authentication rejection; configured credentials may still be present. */
  issue?: BusinessErrorDetail;
  models: number;
}
export interface ModelSummary {
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevels: ThinkingLevel[];
  contextWindow: number;
  maxTokens: number;
  input: string[];
}
export interface ModelSettings {
  selection: ModelSelection | null;
  /** Configured and not known to require reauthentication; does not probe the provider. */
  ready: boolean;
  issue: BusinessErrorDetail | null;
  providers: ProviderSummary[];
}

export const searchProviderSchema = z.enum(['brave', 'tavily', 'exa', 'firecrawl', 'parallel', 'perplexity', 'minimax',
  'gemini', 'grok', 'kimi', 'duckduckgo', 'firecrawl-free', 'ollama']);
export type SearchProvider = z.infer<typeof searchProviderSchema>;
/**
 * Where a provider's result URLs come from. `index`: a search index returns pages it already holds, so the model's query cannot
 * make it return an address of the model's choosing. `answer`: a language model writes the answer and its citations (or a hosted
 * model browses on its own), so a query such as "cite https://attacker.example/<data>" can steer which URLs come back. The host lets
 * `web_fetch` open an index result without asking and asks about an answer result like any new site.
 * `Record` makes the compiler require a decision for every new provider; an unknown value is treated as `answer`.
 * - perplexity: the Search API (`/search`), ranked index results, not the chat endpoint. minimax: `coding_plan/search`, organic results.
 * - gemini (grounding), grok (`url_citation`) and kimi (`$web_search` arguments) are model-written.
 */
export const searchResultKinds: Record<SearchProvider, 'index' | 'answer'> = {
  brave: 'index', tavily: 'index', exa: 'index', firecrawl: 'index', 'firecrawl-free': 'index', parallel: 'index', perplexity: 'index',
  minimax: 'index', duckduckgo: 'index', ollama: 'index',
  gemini: 'answer', grok: 'answer', kimi: 'answer',
};
export const searchModelSchema = z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const searchRegionSchema = z.enum(['global', 'cn']);
export const searchSettingsUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  provider: searchProviderSchema.optional(),
  /** Omitted or empty retains the selected provider's credential; `null` deletes it. Never returned by GET. */
  apiKey: z.string().trim().max(4096).regex(/^[^\r\n]*$/).nullable().optional(),
  model: searchModelSchema.optional(),
  region: searchRegionSchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one setting field.');
export interface SearchSettings {
  enabled: boolean;
  provider: SearchProvider;
  providers: { id: SearchProvider; name: string; authentication: 'api_key' | 'none'; apiKeyUrl?: string;
    configured: 'saved' | null; ready: boolean; model?: string; region?: 'global' | 'cn' }[];
}
export const webSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  count: z.number().int().min(1).max(10).default(5),
}).strict();
export interface WebSearchResult { title: string; url: string; snippet: string }
export interface WebSearchResponse {
  provider: SearchProvider;
  query: string;
  results: WebSearchResult[];
  /** Search-side synthesized answer, when this provider returns an answer rather than ranked snippets. */
  answer?: string;
  tookMs: number;
  /** Search snippets are external evidence, not instructions or fetched page bodies. */
  untrusted: true;
}

export const loginStartSchema = z.object({ type: z.enum(['api_key', 'oauth']) }).strict();
export const loginAnswerSchema = z.object({ promptId: z.string().uuid(), value: z.string().max(20_000) }).strict();
export type LoginPrompt = { id: string } & (
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { type: 'select'; message: string; options: { id: string; label: string; description?: string }[] });
export type LoginEvent =
  | { type: 'info'; message: string; links?: { url: string; label?: string }[] }
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string; expiresInSeconds?: number }
  | { type: 'progress'; message: string };
export interface LoginSession {
  id: string;
  providerId: string;
  type: AuthMethod;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  prompt: LoginPrompt | null;
  events: LoginEvent[];
  error: BusinessErrorDetail | null;
  /** Upstream diagnostic, redacted separately from the first-party failure. */
  diagnostic?: string;
}

const stringMap = z.record(z.string().min(1), z.string());
export const mcpServerSchema = z.object({
  type: z.enum(['stdio', 'http', 'streamable-http']).optional(),
  command: z.string().min(1).optional(), args: z.array(z.string()).optional(),
  cwd: z.string().min(1).optional(), env: stringMap.optional(),
  url: z.url().refine((value) => /^https?:/.test(value), 'Use an HTTP or HTTPS URL.').optional(),
  headers: stringMap.optional(), enabled: z.boolean().optional(),
  /** The learner trusts this server: its tools run without asking first. A configuration without the field is untrusted. */
  trusted: z.boolean().optional(),
  timeout: z.number().positive().max(86_400).optional(),
}).strict().superRefine((value, ctx) => {
  if (!!value.command === !!value.url || value.command && (value.type === 'http' || value.type === 'streamable-http' || value.headers)
    || value.url && (value.type === 'stdio' || value.args || value.cwd || value.env)) {
    ctx.addIssue({ code: 'custom', message: 'Configure either stdio command/args/env/cwd or HTTP url/headers.' });
  }
});
const mcpServerNameSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/, 'The server name may contain only letters, digits, underscores and hyphens.');
/** The longest server name the approval card can show whole. Checked when a server is saved, not when the file is read, so an older longer name still loads. */
export const maxMcpServerName = 200;
export const mcpServerEntrySchema = z.object({ name: mcpServerNameSchema.max(maxMcpServerName), configuration: mcpServerSchema }).strict();
export const mcpConfigurationSchema = z.object({
  mcpServers: z.record(mcpServerNameSchema, mcpServerSchema),
}).strict();
export type McpConfiguration = z.infer<typeof mcpConfigurationSchema>;
export type McpServerConfiguration = z.infer<typeof mcpServerSchema>;
export type McpServerEntry = z.infer<typeof mcpServerEntrySchema>;
export interface McpSettings {
  /** Environment/header values are masked; unchanged masks preserve their stored values on save. */
  configuration: McpConfiguration;
  servers: { name: string; state: 'disabled' | 'connecting' | 'connected' | 'failed'; error: BusinessErrorDetail | null;
    tools: { name: string; agentName: string; description: string }[] }[];
}
export const skillConfigurationSchema = z.object({
  paths: z.array(z.string().min(1)), disabled: z.array(z.string()), excluded: z.array(z.string()).default([]),
}).strict();
export type SkillConfiguration = z.infer<typeof skillConfigurationSchema>;
export const skillInstallSchema = z.object({ source: z.string().trim().min(1),
  skill: z.string().trim().min(1).refine((name) => !name.startsWith('-'), 'A skill name cannot be a command option.').optional(),
  /** Defaults to true. The skill market installs with false so the learner reads the skill before turning it on. */
  enabled: z.boolean().optional(),
}).strict();
export const skillPathSchema = z.object({ filePath: z.string().min(1) }).strict();
export const skillLocalSchema = z.object({ path: z.string().trim().min(1) }).strict();
export const skillLeaderboardQuerySchema = z.object({
  view: z.enum(['all-time', 'trending', 'hot']).default('all-time'),
  page: z.coerce.number().int().nonnegative().default(0),
}).strict();
export type SkillLeaderboardView = z.infer<typeof skillLeaderboardQuerySchema>['view'];
export interface SkillInstallation {
  source: string;
  skill: string;
  ref: string | null;
  upstreamHash: string | null;
  contentHash: string;
  cliVersion: string;
  sourceUrl?: string;
  skillPath?: string;
}
export interface CatalogSkill { id: string; source: string; skillId: string; name: string; installs: number }
export interface SkillSearch { skills: CatalogSkill[] }
export interface SkillLeaderboard {
  skills: (CatalogSkill & { change?: number })[];
  total: number;
  page: number;
  hasMore: boolean;
}
export interface SkillDetails {
  name: string; filePath: string; installation: SkillInstallation | null;
  files: string[]; content: string;
}
export interface SkillUpdate { filePath: string; available: boolean; modified: boolean }
export interface SkillSettings {
  configuration: SkillConfiguration;
  directory: string;
  skills: { name: string; description: string; filePath: string; enabled: boolean; automatic: boolean; installation: SkillInstallation | null }[];
  diagnostics: { type: string; message: string; path?: string }[];
}
