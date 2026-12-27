import * as logger from 'firebase-functions/logger';

export class Background {
  private readonly work: Promise<void>[] = [];

  add(label: string, work: Promise<unknown>): void {
    this.work.push(work.then(
      () => undefined,
      (err: any) => { logger.warn(`${label} failed`, { err: err?.message }); },
    ));
  }

  async drain(): Promise<void> {
    let seen = -1;
    while (seen !== this.work.length) {
      seen = this.work.length;
      await Promise.all(this.work);
    }
  }
}
