import { reidentifyFile, type ReidentifiedFile, type ReidentifyStats } from './reidentify';
import type { KeyData } from './types';

export interface BatchItem {
  /** The name of the file that was dropped. */
  source: string;
  result?: ReidentifiedFile;
  /** Kept as it is, so its message follows the chosen language. */
  error?: unknown;
}

export interface BatchResult {
  items: BatchItem[];
  /** All files together. */
  stats: ReidentifyStats;
}

/** Re-identifies several files with the same key, one after another; a file that cannot be read does not stop the rest. */
export async function reidentifyBatch(
  files: { name: string; buffer: () => Promise<ArrayBuffer> }[],
  key: KeyData,
  onProgress?: (done: number, total: number) => void,
): Promise<BatchResult> {
  const items: BatchItem[] = [];
  const stats: ReidentifyStats = { replaced: 0, restored: new Set(), unknown: new Set() };
  for (const file of files) {
    try {
      const result = await reidentifyFile(file.name, await file.buffer(), key);
      items.push({ source: file.name, result });
      stats.replaced += result.stats.replaced;
      result.stats.restored.forEach((id) => stats.restored.add(id));
      result.stats.unknown.forEach((code) => stats.unknown.add(code));
    } catch (e) {
      items.push({ source: file.name, error: e ?? new Error('unreadable') });
    }
    onProgress?.(items.length, files.length);
  }
  return { items, stats };
}

/** One .zip holding every re-identified file, under its own name (two files of the same name are numbered). */
export async function zipBatch(items: BatchItem[]): Promise<ArrayBuffer> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const used = new Set<string>();
  for (const { result } of items) {
    if (!result) continue;
    zip.file(uniqueName(result.fileName, used), result.data as ArrayBuffer | string);
  }
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let candidate = name;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base} (${i})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}
