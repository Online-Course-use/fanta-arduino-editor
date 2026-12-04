type SandboxPhase = "create" | "install" | "network" | "prepare" | "compile" | "read" | "cleanup";

export class CompileTiming {
  private readonly started = performance.now();
  private readonly metrics: string[] = [];
  private active?: { phase: SandboxPhase; since: number };

  begin(phase: SandboxPhase): void {
    const now = performance.now();
    this.end(now);
    this.active = { phase, since: now };
  }

  end(now = performance.now()): void {
    if (!this.active) return;
    this.metrics.push(`${this.active.phase};dur=${Math.round(now - this.active.since)}`);
    this.active = undefined;
  }

  header(): string {
    const total = Math.round(performance.now() - this.started);
    return [...this.metrics, `total;dur=${total}`].join(", ");
  }
}
