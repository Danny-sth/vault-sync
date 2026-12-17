import { Notice, setIcon } from 'obsidian';

/** What a notice tells: it sets the icon, the color and how long the notice stays. */
export type NoticeKind = 'info' | 'success' | 'warning' | 'error' | 'progress';

/** The plugin a notice speaks for. Every plugin of the family shows its notices the same way. */
export interface NoticeBrand {
  /** The plugin's name, shown as the title of each notice. */
  name: string;
  /** The plugin's id: the prefix of the style classes. */
  id: string;
  /** The icon of a plain message. */
  icon: string;
}

const ICON_OF: Readonly<Record<Exclude<NoticeKind, 'info'>, string>> = {
  success: 'lucide-check',
  warning: 'lucide-triangle-alert',
  error: 'lucide-circle-x',
  progress: 'lucide-loader-circle',
};

/** How long a notice of each kind stays, in milliseconds. A notice of work in progress stays until it is replaced. */
const STAY_MS: Readonly<Record<NoticeKind, number>> = { info: 4000, success: 4000, warning: 8000, error: 10000, progress: 0 };

/** A notice in the family's look: an icon badge, the plugin's name, the message. It can be rewritten in place. */
export class BrandNotice {
  private readonly notice: Notice;
  private hideTimer: number | null = null;

  constructor(
    private readonly brand: NoticeBrand,
    kind: NoticeKind,
    message: string,
    stayMs: number = STAY_MS[kind],
  ) {
    // The notice is opened to stay; `settle` closes it when its time is up, so that a rewrite can change that time.
    this.notice = new Notice('', 0);
    this.notice.containerEl.addClass(`${brand.id}-notice-container`);
    this.update(kind, message, stayMs);
  }

  /** Rewrites the notice in place: no second notice appears. */
  update(kind: NoticeKind, message: string, stayMs: number = STAY_MS[kind]): void {
    const { id, name, icon } = this.brand;
    const content = createFragment((fragment) => {
      const box = fragment.createDiv({ cls: [`${id}-notice`, `is-${kind}`] });
      setIcon(box.createSpan({ cls: `${id}-notice-badge` }), kind === 'info' ? icon : ICON_OF[kind]);
      const text = box.createDiv({ cls: `${id}-notice-text` });
      text.createDiv({ cls: `${id}-notice-title`, text: name });
      text.createDiv({ cls: `${id}-notice-message`, text: message });
    });
    this.notice.setMessage(content);
    this.settle(stayMs);
  }

  hide(): void {
    this.settle(0);
    this.notice.hide();
  }

  private settle(stayMs: number): void {
    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    this.hideTimer = stayMs > 0 ? window.setTimeout(() => this.notice.hide(), stayMs) : null;
  }
}
