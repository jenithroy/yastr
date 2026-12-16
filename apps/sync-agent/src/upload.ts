import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface UploadConfig {
  endpointUrl: string; // Outbound HTTPS presigned/Worker upload endpoint
  apiToken: string;
  companyId: string;
  runId: string;
}

/**
 * Outbound-only HTTPS uploader for customer machines (zero inbound firewall ports).
 * Uploads raw CSV/Parquet files to the company's isolated R2 raw/<run_id>/ prefix.
 */
export async function uploadRawFilesOutbound(
  localRawDir: string,
  fileNames: string[],
  config: UploadConfig,
): Promise<Array<{ file: string; status: number }>> {
  const results: Array<{ file: string; status: number }> = [];
  for (const file of fileNames) {
    const body = readFileSync(join(localRawDir, file));
    const url = `${config.endpointUrl.replace(/\/$/, '')}/${encodeURIComponent(config.companyId)}/raw/${encodeURIComponent(config.runId)}/${encodeURIComponent(file)}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${config.apiToken}`,
        'content-type': file.endsWith('.parquet') ? 'application/octet-stream' : 'text/csv',
      },
      body,
    });
    if (!res.ok) {
      throw new Error(`Upload failed for ${file}: HTTP ${res.status}`);
    }
    results.push({ file, status: res.status });
  }
  return results;
}
