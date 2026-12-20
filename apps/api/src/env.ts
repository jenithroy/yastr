import type { Principal } from '@yastr/ontology';

export interface EngineFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  DATA_LAKE?: R2Bucket;
  ENGINE_CONTAINER?: DurableObjectNamespace;
  /** Optional direct fetch handler for zero-network Vitest integration tests */
  ENGINE_FETCH?: EngineFetcher;
  WAITLIST_LIMITER?: RateLimit;
  AUTH_LIMITER?: RateLimit;
  APP_VERSION?: string;
  EMAIL_MODE?: string; // 'dry_run' | 'graph' | 'gmail'
  EMAIL_FROM?: string;
  MS_GRAPH_ACCESS_TOKEN?: string;
  GMAIL_ACCESS_TOKEN?: string;
  DAILY_EMAIL_LIMIT?: string;
  ENGINE_URL?: string;
  ENGINE_INTERNAL_TOKEN?: string;
  SESSION_COOKIE_SECURE?: string;
  WAITLIST_WEBHOOK_URL?: string;
  TURNSTILE_SECRET_KEY?: string;
  ALLOW_PUBLIC_SIGNUP?: string;
}

export interface AppVariables {
  principal?: Principal;
  sessionId?: string;
  latestRunId: string | null;
}

export type AppContextEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
