/** What one sync pass did. */
export interface SyncCounts {
  downloaded: number;
  uploaded: number;
  deleted: number;
  /** Transfers that did not go through; the next pass tries them again. */
  failed: number;
}

/** Whether a pass changed anything or left something undone, which is when the user is told. */
export function isWorthTelling(counts: SyncCounts): boolean {
  return counts.downloaded + counts.uploaded + counts.deleted + counts.failed > 0;
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString()} files`;
}

/** A pass in words: "Downloaded 3 files, uploaded 1 file." */
export function describeSync(counts: SyncCounts): string {
  const parts: string[] = [];
  if (counts.downloaded > 0) parts.push(`downloaded ${files(counts.downloaded)}`);
  if (counts.uploaded > 0) parts.push(`uploaded ${files(counts.uploaded)}`);
  if (counts.deleted > 0) parts.push(`deleted ${files(counts.deleted)}`);
  if (counts.failed > 0) parts.push(`${files(counts.failed)} failed and will be retried`);
  if (parts.length === 0) return 'Everything is up to date.';
  const text = parts.join(', ') + '.';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
