export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

interface Flushable {
  hasPending(): boolean;
  flush(): Promise<boolean>;
}

/** 未保存の変更を持つ（または保存中の）Autosaver。アプリ終了時・シーン切り替え時にまとめて保存するために使う。 */
const registry = new Set<Flushable>();

/**
 * 編集が止まってから一定時間後に保存する（デバウンス）。
 *
 * - `schedule` を呼ぶたびにタイマーをリセットし、最新の内容だけを保存する。
 * - 保存中に新しい編集があっても取りこぼさない（保存完了後に続けて保存する）。
 * - 保存に失敗した内容は保持し、次の `schedule` または `flush` で再保存する。
 */
export class Autosaver<T> implements Flushable {
  private pending: { value: T } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<boolean> | null = null;

  constructor(
    private readonly save: (value: T) => Promise<void>,
    private readonly onStatus: (status: SaveStatus) => void,
    private readonly delayMs = 1000,
  ) {}

  schedule(value: T): void {
    this.pending = { value };
    registry.add(this);
    this.onStatus("dirty");
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
  }

  hasPending(): boolean {
    return this.pending !== null || this.inflight !== null || this.timer !== null;
  }

  /** 待たずに今すぐ保存する。保存できた（または保存すべき内容が無い）場合 true。 */
  async flush(): Promise<boolean> {
    this.clearTimer();
    while (this.inflight) {
      await this.inflight;
    }
    if (!this.pending) {
      this.release();
      return true;
    }

    const { value } = this.pending;
    this.pending = null;
    this.onStatus("saving");

    const run = Promise.resolve()
      .then(() => this.save(value))
      .then(
        () => true,
        () => {
          // 失敗した内容を保持する。ただし保存中にもっと新しい編集があればそちらを優先する。
          if (!this.pending) this.pending = { value };
          return false;
        },
      );
    this.inflight = run;
    const ok = await run;
    this.inflight = null;

    if (ok) {
      if (this.pending === null) {
        this.onStatus("saved");
        this.release();
      }
      // 保存中に新しい編集があった場合は、スケジュール済みのタイマーが続きを保存する。
    } else {
      this.onStatus("error");
    }
    return ok;
  }

  /** 未保存の内容を破棄する（保存対象そのものを削除したときなど、保存する意味がなくなった場合用）。 */
  discard(): void {
    this.clearTimer();
    this.pending = null;
    this.release();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private release(): void {
    if (!this.hasPending()) registry.delete(this);
  }
}

/** 未保存の変更がある Autosaver が1つでもあれば true。 */
export function hasPendingAutosaves(): boolean {
  return [...registry].some((s) => s.hasPending());
}

/** すべての Autosaver を保存する。1つでも失敗すれば false。 */
export async function flushAllAutosavers(): Promise<boolean> {
  const results = await Promise.all([...registry].map((s) => s.flush()));
  return results.every(Boolean);
}
