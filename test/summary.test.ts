import { describe, expect, it } from 'vitest';
import { describeSync, isWorthTelling } from '../src/sync/summary';

const none = { downloaded: 0, uploaded: 0, deleted: 0, failed: 0 };

describe('describeSync', () => {
  it('says so when nothing changed', () => {
    expect(describeSync(none)).toBe('Everything is up to date.');
    expect(isWorthTelling(none)).toBe(false);
  });

  it('lists what was done, with the right number of the noun', () => {
    expect(describeSync({ ...none, downloaded: 3, uploaded: 1 })).toBe('Downloaded 3 files, uploaded 1 file.');
    expect(describeSync({ ...none, deleted: 2 })).toBe('Deleted 2 files.');
  });

  it('tells about transfers that failed', () => {
    const counts = { ...none, downloaded: 1, failed: 2 };
    expect(describeSync(counts)).toBe('Downloaded 1 file, 2 files failed and will be retried.');
    expect(isWorthTelling({ ...none, failed: 1 })).toBe(true);
  });
});
