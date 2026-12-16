/**
 * Cloudflare Container Durable Object host for the native DuckDB engine (`apps/engine/Dockerfile`).
 * In production on Cloudflare Workers, Wrangler attaches the container image to this class
 * and forwards internal HTTP requests to port 8080 inside the container.
 */
export class EngineContainer {
  private readonly ctx: DurableObjectState;
  private readonly env: Record<string, unknown>;

  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    // Cloudflare Containers runtime attaches `ctx.container` when deployed with [[containers]]
    const container = (this.ctx as unknown as {
      container?: {
        running: boolean;
        start: (opts?: { enableInternet?: boolean }) => void;
        getTcpPort: (port: number) => { fetch: (req: Request) => Promise<Response> };
      };
    }).container;

    if (container) {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      return container.getTcpPort(8080).fetch(request);
    }

    // Local fallback when running inside Wrangler without Docker container runtime
    const engineUrl =
      typeof this.env.ENGINE_URL === 'string' && this.env.ENGINE_URL
        ? this.env.ENGINE_URL
        : 'http://127.0.0.1:8080';
    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, engineUrl);
    return fetch(new Request(targetUrl.toString(), request));
  }
}
