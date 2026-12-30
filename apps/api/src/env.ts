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
  /** Optional direct fetch handler for zero-network Vitest OAuth/mailer tests */
  OAUTH_FETCH?: EngineFetcher;
  /** Optional direct fetch handler for zero-network Vitest Copilot/Local AI tests */
  LOCAL_AI_FETCH?: EngineFetcher;
  WAITLIST_LIMITER?: RateLimit;
  AUTH_LIMITER?: RateLimit;
  APP_VERSION?: string;
  LOCAL_AI_URL?: string;
  LOCAL_AI_TOKEN?: string;
  LOCAL_AI_MODEL?: string;
  EMAIL_MODE?: string; // 'dry_run' | 'graph' | 'gmail'
  EMAIL_FROM?: string;
  MS_GRAPH_ACCESS_TOKEN?: string;
  GMAIL_ACCESS_TOKEN?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  OAUTH_REDIRECT_BASE_URL?: string;
  MS_OAUTH_CLIENT_ID?: string;
  MS_OAUTH_CLIENT_SECRET?: string;
  MS_OAUTH_TENANT_ID?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  XERO_CLIENT_ID?: string;
  XERO_CLIENT_SECRET?: string;
  QBO_CLIENT_ID?: string;
  QBO_CLIENT_SECRET?: string;
  QBO_ENVIRONMENT?: string; // 'sandbox' | 'production'
  SAGE_CLIENT_ID?: string;
  SAGE_CLIENT_SECRET?: string;
  DAILY_EMAIL_LIMIT?: string;
  ENGINE_URL?: string;
  ENGINE_INTERNAL_TOKEN?: string;
  SESSION_COOKIE_SECURE?: string;
  WAITLIST_WEBHOOK_URL?: string;
  TURNSTILE_SECRET_KEY?: string;
  ALLOW_PUBLIC_SIGNUP?: string;
  ALLOWED_ORIGINS?: string;
  API_KEY_READ_RPM?: string;
  API_KEY_EXEC_RPM?: string;
}

export interface AppVariables {
  principal?: Principal;
  sessionId?: string;
  apiKeyId?: string;
  apiKeyName?: string;
  apiKeyScopes?: string[];
  latestRunId: string | null;
}

export type AppContextEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
