FROM node:22-bookworm-slim AS base
WORKDIR /app

# Runtime libraries for native DuckDB + LadybugDB C++ addons
RUN apt-get update && apt-get install -y --no-install-recommends libssl3 libgomp1 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
COPY packages/ontology/package.json packages/ontology/
COPY apps/engine/package.json apps/engine/

RUN npm install --workspace=@yastr/ontology --workspace=@yastr/engine --omit=dev

COPY tsconfig.base.json ./
COPY packages/ontology packages/ontology
COPY apps/engine apps/engine

RUN npm run build --workspace=@yastr/ontology && npm run build --workspace=@yastr/engine

# Pre-bundle DuckDB extensions (httpfs, parquet) for fast cold starts & zero runtime network deps
ENV DUCKDB_EXTENSION_DIR=/opt/duckdb_extensions
RUN mkdir -p "$DUCKDB_EXTENSION_DIR" && node -e " \
  import('@duckdb/node-api').then(async ({ DuckDBInstance }) => { \
    const db = await DuckDBInstance.create(':memory:', { extension_directory: process.env.DUCKDB_EXTENSION_DIR }); \
    const conn = await db.connect(); \
    await conn.run('INSTALL httpfs; INSTALL parquet;'); \
  });"

EXPOSE 8080
CMD ["node", "apps/engine/dist/server.js"]
