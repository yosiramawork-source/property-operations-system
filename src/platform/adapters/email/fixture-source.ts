import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseEml, type InboundEmail, type MailSource } from './normalize.ts';

/**
 * Development/demo source: replays `.eml` files from a directory, in file-name
 * order, once per process. Production uses ImapMailSource.
 */
export class FixtureMailSource implements MailSource {
  private cursor = 0;
  private files: string[] | null = null;
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async poll(): Promise<InboundEmail[]> {
    if (this.files === null) {
      const entries = await readdir(this.dir);
      this.files = entries.filter((file) => file.endsWith('.eml')).sort();
    }
    const next = this.files[this.cursor];
    if (next === undefined) return [];
    this.cursor += 1;
    const raw = await readFile(path.join(this.dir, next));
    return [await parseEml(raw)];
  }

  /** Test seam: start over from the first file. */
  reset(): void {
    this.cursor = 0;
  }
}
