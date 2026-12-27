export const NOTE_LIMIT = 500;
/** How long "Note saved." stays on screen. */
export const SAVED_MESSAGE_MS = 4_000;
export type NoteRequest = { body: string; operationId: string };
export type NoteResult = { status: 'saved' } | { status: 'rejected' | 'unknown'; message: string };
type Draft = { body: string; request?: NoteRequest };
export type NoteSlot = 'note' | 'puzzle';

export class NoteDraft {
  body = '';
  request?: NoteRequest;
  busy = false;
  durable = true;
  message = '';
  private readonly key: string;
  private revision = 0;
  private readonly listeners = new Set<() => void>();

  snapshot = () => this.revision;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(): void {
    this.stateChanged();
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    owner: string,
    slot: NoteSlot,
    private readonly stateChanged: () => void = () => {},
    private readonly schedule: (task: () => void, ms: number) => void = (task, ms) => { setTimeout(task, ms); },
  ) {
    this.key = `otto.notes.${owner}.${slot}`;
    try {
      const draft = JSON.parse(storage.getItem(this.key) ?? 'null') as Draft | null;
      if (typeof draft?.body === 'string') {
        this.body = draft.body;
        if (draft.request?.body === draft.body.trim() && typeof draft.request.operationId === 'string') {
          this.request = draft.request;
          this.message = 'A note save is waiting for confirmation.';
        }
      }
    } catch {
      this.durable = false;
    }
  }

  get locked() { return this.busy || !!this.request; }

  edit(body: string): void {
    if (this.locked) return;
    this.body = body;
    this.message = '';
    this.checkpoint();
    this.publish();
  }

  private checkpoint(releasing?: string): boolean {
    try {
      const previous = JSON.parse(this.storage.getItem(this.key) ?? 'null') as Draft | null;
      const previousId = previous?.request?.operationId;
      if (releasing && previousId !== releasing) {
        if (!this.body && !this.request) {
          // This receipt is confirmed. Another view already advanced the slot.
          this.durable = true;
          return true;
        }
        this.durable = false;
        this.message = 'Another editor changed the saved draft. Keep this draft open.';
        return false;
      }
      if (previousId && previousId !== this.request?.operationId && previousId !== releasing) {
        this.durable = false;
        this.message = 'Another save is waiting for confirmation. Keep this draft open.';
        return false;
      }
      if (this.body || this.request) this.storage.setItem(this.key, JSON.stringify({ body: this.body, request: this.request }));
      else this.storage.removeItem(this.key);
      this.durable = true;
      return true;
    } catch {
      this.durable = false;
      this.message = 'This draft could not be saved on the kiosk. Keep Otto open and try again.';
      return false;
    }
  }

  async save(
    send: (input: NoteRequest) => Promise<NoteResult>, makeId: () => string = () => crypto.randomUUID(),
  ): Promise<boolean> {
    if (this.busy || !this.body.trim()) return false;
    if (this.body.trim().length > NOTE_LIMIT) {
      this.message = `Shorten this note to ${NOTE_LIMIT} characters, then save it.`;
      this.publish();
      return false;
    }
    this.request ??= { body: this.body.trim(), operationId: makeId() };
    if (!this.checkpoint()) {
      this.publish();
      return false;
    }
    this.busy = true;
    this.message = 'Saving note…';
    this.publish();
    let result: NoteResult;
    try {
      result = await send(this.request);
    } catch {
      result = { status: 'unknown', message: 'Otto couldn’t confirm the save. Try again.' };
    }
    this.busy = false;
    if (result.status === 'saved') {
      const prior = this.body;
      const request = this.request;
      this.body = '';
      this.request = undefined;
      if (this.checkpoint(request?.operationId)) {
        this.message = 'Note saved.';
        this.publish();
        // The confirmation goes away by itself, unless something newer has replaced it.
        const shown = this.revision;
        this.schedule(() => {
          if (this.revision !== shown || this.message !== 'Note saved.') return;
          this.message = '';
          this.publish();
        }, SAVED_MESSAGE_MS);
        return true;
      }
      this.body = prior;
      this.request = request;
      this.message = 'The note was saved, but the kiosk couldn’t clear its draft. Try again to confirm.';
    } else {
      this.message = result.message;
      if (result.status === 'rejected') {
        const request = this.request;
        this.request = undefined;
        if (!this.checkpoint(request?.operationId)) this.request = request;
      }
    }
    this.publish();
    return false;
  }
}

/** Device enrollment can remount the App without unloading the page. */
export class NoteDraftRegistry {
  private readonly drafts = new Map<string, NoteDraft>();
  private releaseReload: (() => void) | undefined;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    private readonly holdReload: () => () => void,
  ) {}

  get(owner: string, slot: NoteSlot): NoteDraft {
    const key = JSON.stringify([owner, slot]);
    let draft = this.drafts.get(key);
    if (!draft) {
      draft = new NoteDraft(this.storage, owner, slot, () => this.updateReloadGuard());
      this.drafts.set(key, draft);
    }
    return draft;
  }

  private updateReloadGuard(): void {
    const unsafe = [...this.drafts.values()].some((draft) => !!draft.body && !draft.durable);
    if (unsafe && !this.releaseReload) this.releaseReload = this.holdReload();
    if (!unsafe && this.releaseReload) {
      this.releaseReload();
      this.releaseReload = undefined;
    }
  }
}
