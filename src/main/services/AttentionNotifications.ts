import type { SessionStatus } from "../../shared/contracts.ts";

export type AttentionStatus = Extract<SessionStatus, "needs_approval" | "failed"> | "completed" | "question";

const APPROVAL_NOTIFY_DELAY_MS = 2_500;
const APPROVAL_NOTIFY_COOLDOWN_MS = 15_000;

export class AttentionNotifications {
  private readonly started = new Set<string>();
  private readonly statuses = new Map<string, SessionStatus>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastApprovalNotifiedAt = new Map<string, number>();
  private readonly notify: (id: string, status: AttentionStatus) => void;
  private readonly enabled: () => boolean;

  constructor(notify: (id: string, status: AttentionStatus) => void, enabled: () => boolean) {
    this.notify = notify;
    this.enabled = enabled;
  }

  status(id: string): SessionStatus | undefined {
    return this.statuses.get(id);
  }

  // A terminal becoming idle can also mean startup, cancellation, or a restored
  // card. Only a real Stop for a turn seen working should raise a completion.
  finishTurn(id: string, event: string, endsInQuestion = false): void {
    if (event !== "Stop") {
      if (["StopCancelled", "StopFailure", "SessionEnd", "SessionStart"].includes(event)) this.started.delete(id);
      return;
    }
    if (!this.started.delete(id) || this.statuses.get(id) !== "idle" || !this.enabled()) return;
    this.notify(id, endsInQuestion ? "question" : "completed");
  }

  observe(id: string, status: SessionStatus, failureOrigin: "restore" | "user" | null = null): void {
    const previous = this.statuses.get(id);
    if (previous === status && !(status === "failed" && failureOrigin === "user")) return;
    this.cancel(id);
    this.statuses.set(id, status);
    if (status === "working") this.started.add(id);
    else if (status !== "idle" && status !== "needs_approval") this.started.delete(id);
    if (status !== "needs_approval" && status !== "failed") return;
    if (status === "failed" && failureOrigin === "restore") return;
    if (!this.enabled()) return;
    if (status === "failed") {
      this.notify(id, status);
    } else if (status === "needs_approval") {
      // Brief approval states can be resolved by the agent (e.g. auto mode) before a person has anything to answer.
      const timer = setTimeout(() => {
        if (this.pending.get(id) !== timer) return;
        this.pending.delete(id);
        if (this.statuses.get(id) !== "needs_approval" || !this.enabled()) return;
        const now = Date.now();
        const last = this.lastApprovalNotifiedAt.get(id);
        if (last !== undefined && now - last < APPROVAL_NOTIFY_COOLDOWN_MS) return;
        this.lastApprovalNotifiedAt.set(id, now);
        this.notify(id, "needs_approval");
      }, APPROVAL_NOTIFY_DELAY_MS);
      timer.unref?.();
      this.pending.set(id, timer);
    }
  }

  forget(id: string): void {
    this.cancel(id);
    this.started.delete(id);
    this.statuses.delete(id);
    this.lastApprovalNotifiedAt.delete(id);
  }

  dispose(): void {
    for (const id of this.pending.keys()) this.cancel(id);
    this.started.clear();
    this.statuses.clear();
    this.lastApprovalNotifiedAt.clear();
  }

  private cancel(id: string): void {
    const timer = this.pending.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.pending.delete(id);
  }
}
