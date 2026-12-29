export interface OllamaClientConfig {
  baseUrl?: string;
  chatModel?: string;
  embedModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface OllamaHealth {
  reachable: boolean;
  url: string;
  chat_model: string;
  embed_model: string;
  chat_model_installed: boolean;
  embed_model_installed: boolean;
  installed_models: string[];
  error?: string;
}

export interface MemoryLlmClient {
  readonly chatModel: string;
  readonly embedModel: string;
  embed(text: string): Promise<number[]>;
  generateStructuredJson(
    systemPrompt: string,
    userPrompt: string,
    jsonSchema: Record<string, unknown>,
  ): Promise<unknown>;
  health(): Promise<OllamaHealth>;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  // Some reasoning models emit <think>...</think> before JSON
  const withoutThink = trimmed.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const firstBrace = withoutThink.indexOf('{');
  const lastBrace = withoutThink.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return withoutThink.slice(firstBrace, lastBrace + 1);
  }
  return withoutThink;
}

function modelMatchesInstalled(requested: string, installed: string[]): boolean {
  const reqNorm = requested.toLowerCase();
  return installed.some((name) => {
    const n = name.toLowerCase();
    return n === reqNorm || n === `${reqNorm}:latest` || n.split(':')[0] === reqNorm;
  });
}

export class OllamaClient implements MemoryLlmClient {
  public readonly baseUrl: string;
  public readonly chatModel: string;
  public readonly embedModel: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config?: OllamaClientConfig) {
    this.baseUrl = (config?.baseUrl ?? process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(
      /\/$/,
      '',
    );
    this.chatModel = config?.chatModel ?? process.env.OLLAMA_CHAT_MODEL ?? 'llama3.1:8b';
    this.embedModel = config?.embedModel ?? process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text';
    this.timeoutMs =
      config?.timeoutMs ?? (Number.parseInt(process.env.OLLAMA_TIMEOUT_MS ?? '120000', 10) || 120000);
    this.fetchFn = config?.fetchImpl ?? fetch;
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async embed(text: string): Promise<number[]> {
    const clean = text.trim();
    if (!clean) return [];

    // Prefer modern /api/embed endpoint
    const res = await this.request('/api/embed', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.embedModel, input: clean }),
    });

    if (res.ok) {
      const payload = (await res.json()) as {
        embeddings?: number[][];
        embedding?: number[];
      };
      if (Array.isArray(payload.embeddings) && Array.isArray(payload.embeddings[0])) {
        return payload.embeddings[0];
      }
      if (Array.isArray(payload.embedding)) {
        return payload.embedding;
      }
      return [];
    }

    // Fallback to legacy /api/embeddings for older Ollama versions
    if (res.status === 404) {
      const legacy = await this.request('/api/embeddings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.embedModel, prompt: clean }),
      });
      if (!legacy.ok) {
        const errText = await legacy.text().catch(() => '');
        throw new Error(`Ollama /api/embeddings failed (${legacy.status}): ${errText}`);
      }
      const payload = (await legacy.json()) as { embedding?: number[] };
      return Array.isArray(payload.embedding) ? payload.embedding : [];
    }

    const errText = await res.text().catch(() => '');
    throw new Error(`Ollama /api/embed failed (${res.status}): ${errText}`);
  }

  async generateStructuredJson(
    systemPrompt: string,
    userPrompt: string,
    jsonSchema: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await this.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.chatModel,
        stream: false,
        format: jsonSchema,
        options: {
          temperature: 0.1,
          num_ctx: 8192,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Ollama /api/chat failed (${res.status}): ${errText}`);
    }

    const payload = (await res.json()) as {
      message?: { content?: string };
      response?: string;
    };
    const rawContent = payload.message?.content ?? payload.response ?? '';
    const cleaned = stripJsonFences(rawContent);
    try {
      return JSON.parse(cleaned);
    } catch (err) {
      throw new Error(
        `Ollama returned non-JSON output for structured dream prompt: ${err instanceof Error ? err.message : String(err)} (raw: ${rawContent.slice(0, 240)})`,
      );
    }
  }

  async health(): Promise<OllamaHealth> {
    try {
      const res = await this.request('/api/tags', { method: 'GET' });
      if (!res.ok) {
        return {
          reachable: false,
          url: this.baseUrl,
          chat_model: this.chatModel,
          embed_model: this.embedModel,
          chat_model_installed: false,
          embed_model_installed: false,
          installed_models: [],
          error: `HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const installed = (data.models ?? []).map((m) => m.name);
      return {
        reachable: true,
        url: this.baseUrl,
        chat_model: this.chatModel,
        embed_model: this.embedModel,
        chat_model_installed: modelMatchesInstalled(this.chatModel, installed),
        embed_model_installed: modelMatchesInstalled(this.embedModel, installed),
        installed_models: installed,
      };
    } catch (err) {
      return {
        reachable: false,
        url: this.baseUrl,
        chat_model: this.chatModel,
        embed_model: this.embedModel,
        chat_model_installed: false,
        embed_model_installed: false,
        installed_models: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
