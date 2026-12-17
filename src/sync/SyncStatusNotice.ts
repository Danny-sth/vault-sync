import { BRAND } from '../ui/brand';
import { BrandNotice } from '../ui/notice';

/**
 * One notice for a whole sync pass, rewritten in place: it appears once, follows the
 * work, then turns into the result and fades out.
 *
 * A pass that runs by itself (on connecting, on coming back to the app) is quiet: it
 * shows nothing until there is work to follow, and nothing at all when nothing changed.
 */
export class SyncStatusNotice {
  private notice: BrandNotice | null = null;
  private quiet = false;

  /** Starts a pass. A pass the user asked for is shown at once. */
  begin(message: string, quiet: boolean): void {
    this.quiet = quiet;
    if (!quiet) this.show('progress', message);
  }

  /** Work is under way: the notice appears if it was held back, and follows the work. */
  progress(message: string): void {
    this.show('progress', message);
  }

  /** The pass is over. `worthTelling` is false when it changed nothing. */
  done(message: string, worthTelling: boolean): void {
    if (this.notice || !this.quiet || worthTelling) this.show('success', message);
    this.notice = null;
  }

  /** The pass is over and left something undone. */
  warn(message: string): void {
    this.show('warning', message);
    this.notice = null;
  }

  error(message: string): void {
    this.show('error', message);
    this.notice = null;
  }

  private show(kind: 'progress' | 'success' | 'warning' | 'error', message: string): void {
    if (this.notice) this.notice.update(kind, message);
    else this.notice = new BrandNotice(BRAND, kind, message);
  }
}
