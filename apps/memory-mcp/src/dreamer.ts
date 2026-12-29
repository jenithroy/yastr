import type { MemoryLlmClient } from './ollama.js';
import type { LadybugMemoryStore } from './store.js';
import {
  DreamResponseSchema,
  type AppliedDreamOperation,
  type DreamOperation,
  type DreamReport,
  type MemorySearchMatch,
  type RawEpisodeRecord,
} from './types.js';

/**
 * Ollama Structured Output JSON Schema enforcing the exact 5 dreaming operations.
 * Kept flat-friendly (using an object with `op` enum + operation fields) so smaller local
 * models (4B–14B) adhere to it reliably without grammar hiccups, then strictly validated
 * through Zod's discriminated union `DreamResponseSchema`.
 */
export const DREAM_OPERATIONS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['operations'],
  additionalProperties: false,
  properties: {
    operations: {
      type: 'array',
      description:
        'List of memory consolidation operations. Return [] (empty array) whenever the chunk has no durable signal or is already covered.',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: ['new', 'update', 'extend', 'derive', 'forget'],
          },
          target_id: {
            type: 'string',
            description: 'Required for update, extend, and forget. Must match an existing active memory ID verbatim.',
          },
          source_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Required for derive. Array of 1+ existing active memory IDs this insight synthesizes.',
          },
          content: {
            type: 'string',
            description: 'Required for new, update, extend, and derive. Self-contained, concise canonical statement.',
          },
          kind: {
            type: 'string',
            enum: ['fact', 'preference', 'decision', 'procedure', 'insight', 'entity'],
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
          },
          confidence: {
            type: 'number',
            minimum: 0,
            maximum: 1,
          },
          rationale: {
            type: 'string',
          },
          reason: {
            type: 'string',
            description: 'Required for forget. Why this active memory should be retired.',
          },
        },
      },
    },
  },
};

export const DREAM_SYSTEM_PROMPT = `You are the nightly memory consolidation engine ("dreamer") for a local personal & engineering knowledge graph backed by LadybugDB.

Given ONE raw episode chunk logged during the day and the TOP-10 most similar ACTIVE memories currently in the graph, decide how to consolidate the chunk into long-term memory using STRICT JSON with ONLY these 5 operations:

1. "new": Create a brand-new durable memory (fact, preference, decision, procedure, entity) that is NOT already covered by any existing active memory.
   Fields: { "op": "new", "content", "kind", "tags", "confidence", "rationale" }

2. "update": Supersede an existing active memory whose fact, decision, or preference has CHANGED or been CONTRADICTED by the new chunk.
   Fields: { "op": "update", "target_id", "content", "kind", "tags", "confidence", "rationale" }

3. "extend": Enrich an existing active memory in place when the chunk adds concrete new details, caveats, or examples without contradicting it. Provide the full merged, self-contained "content".
   Fields: { "op": "extend", "target_id", "content", "tags", "confidence", "rationale" }

4. "derive": Synthesize a higher-order "insight" or pattern connecting 1+ existing active memories with this chunk (e.g., recurring architecture invariant, user workflow pattern, root cause).
   Fields: { "op": "derive", "source_ids", "content", "kind": "insight", "tags", "confidence", "rationale" }

5. "forget": Retire an existing active memory that is now explicitly invalidated, obsolete, or noisy.
   Fields: { "op": "forget", "target_id", "reason" }

CRITICAL RULES:
- RETURNING { "operations": [] } (NO-OP) IS GOOD AND PREFERRED whenever the chunk is casual chatter, greetings, status pings ("ok thanks", "brb grabbing coffee", "looks good"), transient debugging noise, or already fully represented in the top-10 active memories. Never invent operations just to output something.
- Every "target_id" and every entry in "source_ids" MUST come verbatim from the TOP-10 ACTIVE MEMORIES list provided below. Never invent or guess an ID.
- Write each "content" as a clean, atomic, standalone sentence (no "the user said in the chunk above").
- Respond with ONLY valid JSON matching { "operations": [...] }.

EXAMPLES OF CORRECT NO-OP:
- Chunk: "ok cool thanks, brb grabbing coffee" -> { "operations": [] }
- Chunk: "sounds good, let's check tomorrow" -> { "operations": [] }`;

/**
 * Splits a raw chat log or document into overlapping chunks cleanly on paragraph/sentence boundaries.
 */
export function chunkText(text: string, maxChars = 1800, overlap = 200): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
  };

  for (const para of paragraphs) {
    const p = para.trim();
    if (!p) continue;
    if (current.length + p.length + 2 <= maxChars) {
      current = current ? `${current}\n\n${p}` : p;
      continue;
    }
    if (current) {
      flush();
      const tail = overlap > 0 ? current.slice(-overlap).trim() : '';
      current = tail ? `${tail}\n\n${p}` : p;
    } else {
      current = p;
    }

    // Hard-split single giant paragraphs cleanly on whitespace
    while (current.length > maxChars) {
      let cut = current.lastIndexOf(' ', maxChars);
      if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
      chunks.push(current.slice(0, cut).trim());
      const nextStart = Math.max(0, cut - overlap);
      current = current.slice(nextStart).trim();
    }
  }
  flush();
  return chunks;
}

function buildDreamUserPrompt(
  episode: RawEpisodeRecord,
  chunk: string,
  chunkIndex: number,
  totalChunks: number,
  topMatches: MemorySearchMatch[],
): string {
  const candidatesBlock =
    topMatches.length === 0
      ? '(none — the memory graph has no active memories yet)'
      : topMatches
          .map(
            (m, i) =>
              `${i + 1}. [${m.id}] (kind=${m.kind}, score=${m.score.toFixed(2)}, tags=${m.tags.join(',') || 'none'})\n   ${m.content}`,
          )
          .join('\n');

  return [
    `EPISODE METADATA: id=${episode.id} | source=${episode.source} | title="${episode.title}" | created_at=${episode.created_at} | chunk=${chunkIndex + 1}/${totalChunks}`,
    '',
    '=== RAW EPISODE CHUNK ===',
    chunk,
    '',
    '=== TOP-10 MOST SIMILAR ACTIVE MEMORIES ===',
    candidatesBlock,
    '',
    'Output strict JSON { "operations": [...] }. Remember: returning { "operations": [] } is good if there is no new durable signal.',
  ].join('\n');
}

/**
 * Sanitizes slightly noisy local LLM JSON payloads before strict Zod validation
 * (e.g., stripping unused null/empty sibling keys that flat JSON schemas permit).
 */
function normalizeRawOperationsPayload(raw: unknown): unknown {
  if (Array.isArray(raw)) {
    return normalizeRawOperationsPayload({ operations: raw });
  }
  if (!raw || typeof raw !== 'object') {
    return { operations: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawOps = Array.isArray(obj.operations) ? obj.operations : [];
  const cleanedOps = rawOps
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((opObj) => {
      const op = String(opObj.op ?? '').trim().toLowerCase();
      if (op === 'new') {
        return {
          op: 'new',
          content: opObj.content,
          ...(opObj.kind ? { kind: opObj.kind } : {}),
          ...(Array.isArray(opObj.tags) ? { tags: opObj.tags } : {}),
          ...(typeof opObj.confidence === 'number' ? { confidence: opObj.confidence } : {}),
          ...(typeof opObj.rationale === 'string' ? { rationale: opObj.rationale } : {}),
        };
      }
      if (op === 'update') {
        return {
          op: 'update',
          target_id: opObj.target_id,
          content: opObj.content,
          ...(opObj.kind ? { kind: opObj.kind } : {}),
          ...(Array.isArray(opObj.tags) ? { tags: opObj.tags } : {}),
          ...(typeof opObj.confidence === 'number' ? { confidence: opObj.confidence } : {}),
          ...(typeof opObj.rationale === 'string' ? { rationale: opObj.rationale } : {}),
        };
      }
      if (op === 'extend') {
        return {
          op: 'extend',
          target_id: opObj.target_id,
          content: opObj.content,
          ...(Array.isArray(opObj.tags) ? { tags: opObj.tags } : {}),
          ...(typeof opObj.confidence === 'number' ? { confidence: opObj.confidence } : {}),
          ...(typeof opObj.rationale === 'string' ? { rationale: opObj.rationale } : {}),
        };
      }
      if (op === 'derive') {
        return {
          op: 'derive',
          source_ids: opObj.source_ids,
          content: opObj.content,
          ...(opObj.kind ? { kind: opObj.kind } : {}),
          ...(Array.isArray(opObj.tags) ? { tags: opObj.tags } : {}),
          ...(typeof opObj.confidence === 'number' ? { confidence: opObj.confidence } : {}),
          ...(typeof opObj.rationale === 'string' ? { rationale: opObj.rationale } : {}),
        };
      }
      if (op === 'forget') {
        return {
          op: 'forget',
          target_id: opObj.target_id,
          reason: opObj.reason ?? opObj.rationale ?? 'Retired during dreaming cycle',
        };
      }
      return opObj;
    });
  return { operations: cleanedOps };
}

export interface DreamCycleOptions {
  /** Maximum number of pending RawEpisode rows to process in this cycle (default 25). */
  limit?: number;
  /** Number of top similar active memories to feed to the LLM per chunk (default 10). */
  top_k?: number;
  /** Max characters per chunk when splitting long documents (default 1800). */
  chunk_chars?: number;
  /** Preview planned operations without mutating LadybugDB or marking episodes dreamed. */
  dry_run?: boolean;
}

/**
 * Runs Step 2 ("Nightly Dreaming"):
 * For each undreamed RawEpisode chunk, embeds it, pulls the top-10 most similar active
 * memories from LadybugDB, asks the local Ollama LLM for strict JSON over the 5 operations
 * (new | update | extend | derive | forget, with [] no-op explicitly rewarded), validates
 * against Zod + existing candidate IDs, and applies to LadybugDB.
 */
export async function runDreamCycle(
  store: LadybugMemoryStore,
  llm: MemoryLlmClient,
  options?: DreamCycleOptions,
): Promise<DreamReport> {
  const started = Date.now();
  const limit = Math.min(Math.max(Math.trunc(options?.limit ?? 25), 1), 200);
  const topK = Math.min(Math.max(Math.trunc(options?.top_k ?? 10), 1), 25);
  const chunkChars = Math.min(Math.max(Math.trunc(options?.chunk_chars ?? 1800), 400), 6000);
  const dryRun = options?.dry_run === true;

  const episodes = await store.listUndreamedEpisodes(limit);
  const counts = {
    new: 0,
    update: 0,
    extend: 0,
    derive: 0,
    forget: 0,
    skipped_invalid: 0,
  };
  const appliedOps: AppliedDreamOperation[] = [];
  let chunksProcessed = 0;
  let noopChunks = 0;

  for (const episode of episodes) {
    const chunks = chunkText(episode.content, chunkChars, 200);
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx]!;
      chunksProcessed++;

      // 1. Embed chunk (gracefully degrade to lexical-only if embed returns empty)
      let chunkEmbedding: number[] = [];
      try {
        chunkEmbedding = await llm.embed(chunk);
      } catch {
        chunkEmbedding = [];
      }

      // 2. Pull top-10 most similar active memories from LadybugDB
      const topMatches = await store.searchActiveMemories({
        query: chunk,
        query_embedding: chunkEmbedding,
        top_k: topK,
      });
      const validCandidateIds = new Set(topMatches.map((m) => m.id));

      // 3. Ask local Ollama LLM for strict JSON over the 5 operations
      const userPrompt = buildDreamUserPrompt(episode, chunk, idx, chunks.length, topMatches);
      const rawJson = await llm.generateStructuredJson(
        DREAM_SYSTEM_PROMPT,
        userPrompt,
        DREAM_OPERATIONS_JSON_SCHEMA,
      );

      const normalized = normalizeRawOperationsPayload(rawJson);
      const parsed = DreamResponseSchema.safeParse(normalized);
      if (!parsed.success) {
        counts.skipped_invalid++;
        appliedOps.push({
          op: 'new',
          episode_id: episode.id,
          chunk_index: idx,
          status: 'skipped_invalid_target',
          detail: `Invalid LLM JSON rejected by schema: ${parsed.error.issues[0]?.message ?? 'parse error'}`,
        });
        continue;
      }

      const ops: DreamOperation[] = parsed.data.operations;
      if (ops.length === 0) {
        noopChunks++;
        continue;
      }

      // 4. Execute each validated operation safely
      for (const op of ops) {
        if (op.op === 'new') {
          if (dryRun) {
            counts.new++;
            appliedOps.push({
              op: 'new',
              episode_id: episode.id,
              chunk_index: idx,
              status: 'would_apply',
              detail: op.content,
            });
            continue;
          }
          const emb = await safeEmbed(llm, op.content);
          const created = await store.createMemory({
            content: op.content,
            kind: op.kind,
            tags: op.tags,
            confidence: op.confidence,
            embedding: emb,
            source_episode_id: episode.id,
          });
          counts.new++;
          appliedOps.push({
            op: 'new',
            episode_id: episode.id,
            chunk_index: idx,
            memory_id: created.id,
            status: 'applied',
            detail: created.content,
          });
          continue;
        }

        if (op.op === 'update') {
          if (!validCandidateIds.has(op.target_id)) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'update',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Hallucinated or inactive target_id "${op.target_id}" not in top-${topK} candidates`,
            });
            continue;
          }
          if (dryRun) {
            counts.update++;
            appliedOps.push({
              op: 'update',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'would_apply',
              detail: op.content,
            });
            continue;
          }
          const emb = await safeEmbed(llm, op.content);
          const updated = await store.updateMemorySupersede({
            target_id: op.target_id,
            content: op.content,
            kind: op.kind,
            tags: op.tags,
            confidence: op.confidence,
            embedding: emb,
            rationale: op.rationale,
            source_episode_id: episode.id,
          });
          if (!updated) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'update',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Target "${op.target_id}" was no longer active`,
            });
            continue;
          }
          validCandidateIds.delete(op.target_id);
          counts.update++;
          appliedOps.push({
            op: 'update',
            episode_id: episode.id,
            chunk_index: idx,
            memory_id: updated.new_memory.id,
            target_id: updated.superseded_id,
            status: 'applied',
            detail: updated.new_memory.content,
          });
          continue;
        }

        if (op.op === 'extend') {
          if (!validCandidateIds.has(op.target_id)) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'extend',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Hallucinated or inactive target_id "${op.target_id}" not in top-${topK} candidates`,
            });
            continue;
          }
          if (dryRun) {
            counts.extend++;
            appliedOps.push({
              op: 'extend',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'would_apply',
              detail: op.content,
            });
            continue;
          }
          const emb = await safeEmbed(llm, op.content);
          const extended = await store.extendMemory({
            target_id: op.target_id,
            content: op.content,
            tags: op.tags,
            confidence: op.confidence,
            embedding: emb,
            source_episode_id: episode.id,
          });
          if (!extended) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'extend',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Target "${op.target_id}" was no longer active`,
            });
            continue;
          }
          counts.extend++;
          appliedOps.push({
            op: 'extend',
            episode_id: episode.id,
            chunk_index: idx,
            memory_id: extended.id,
            target_id: extended.id,
            status: 'applied',
            detail: extended.content,
          });
          continue;
        }

        if (op.op === 'derive') {
          const validSources = op.source_ids.filter((id) => validCandidateIds.has(id));
          if (validSources.length === 0) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'derive',
              episode_id: episode.id,
              chunk_index: idx,
              source_ids: op.source_ids,
              status: 'skipped_invalid_target',
              detail: `None of source_ids [${op.source_ids.join(', ')}] exist in top-${topK} active candidates`,
            });
            continue;
          }
          if (dryRun) {
            counts.derive++;
            appliedOps.push({
              op: 'derive',
              episode_id: episode.id,
              chunk_index: idx,
              source_ids: validSources,
              status: 'would_apply',
              detail: op.content,
            });
            continue;
          }
          const emb = await safeEmbed(llm, op.content);
          const derived = await store.deriveMemory({
            source_ids: validSources,
            content: op.content,
            kind: op.kind,
            tags: op.tags,
            confidence: op.confidence,
            embedding: emb,
            rationale: op.rationale,
            source_episode_id: episode.id,
          });
          if (!derived) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'derive',
              episode_id: episode.id,
              chunk_index: idx,
              source_ids: validSources,
              status: 'skipped_invalid_target',
              detail: 'No valid active source memories remained to derive from',
            });
            continue;
          }
          counts.derive++;
          appliedOps.push({
            op: 'derive',
            episode_id: episode.id,
            chunk_index: idx,
            memory_id: derived.memory.id,
            source_ids: derived.linked_source_ids,
            status: 'applied',
            detail: derived.memory.content,
          });
          continue;
        }

        if (op.op === 'forget') {
          if (!validCandidateIds.has(op.target_id)) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'forget',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Hallucinated or inactive target_id "${op.target_id}" not in top-${topK} candidates`,
            });
            continue;
          }
          if (dryRun) {
            counts.forget++;
            appliedOps.push({
              op: 'forget',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'would_apply',
              detail: op.reason,
            });
            continue;
          }
          const forgotten = await store.forgetMemory(op.target_id, op.reason);
          if (!forgotten) {
            counts.skipped_invalid++;
            appliedOps.push({
              op: 'forget',
              episode_id: episode.id,
              chunk_index: idx,
              target_id: op.target_id,
              status: 'skipped_invalid_target',
              detail: `Target "${op.target_id}" was no longer active`,
            });
            continue;
          }
          validCandidateIds.delete(op.target_id);
          counts.forget++;
          appliedOps.push({
            op: 'forget',
            episode_id: episode.id,
            chunk_index: idx,
            target_id: forgotten.id,
            status: 'applied',
            detail: op.reason,
          });
        }
      }
    }

    if (!dryRun) {
      await store.markEpisodeDreamed(episode.id);
    }
  }

  return {
    dry_run: dryRun,
    episodes_processed: episodes.length,
    chunks_processed: chunksProcessed,
    noop_chunks: noopChunks,
    counts,
    applied_operations: appliedOps,
    duration_ms: Date.now() - started,
  };
}

async function safeEmbed(llm: MemoryLlmClient, text: string): Promise<number[]> {
  try {
    return await llm.embed(text);
  } catch {
    return [];
  }
}
