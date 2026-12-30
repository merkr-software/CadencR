import { powerMonitor } from "electron";

/** Its typed overloads take one literal event each; the list below goes through the base type. */
const power: NodeJS.EventEmitter = powerMonitor;

type Absence = "locked" | "suspended" | "other-user";

/**
 * Tells when nobody can see any display of this session: screen locked, Mac
 * asleep, or another macOS user in front. The islands opt out of background
 * throttling so a peek is never late, hence nothing else stops their loops then.
 */
export class NotchScreenWatch {
  private readonly absences = new Set<Absence>();
  private readonly listeners: ReadonlyArray<readonly [event: string, listener: () => void]> = [
    ["lock-screen", () => this.update(() => this.absences.add("locked"))],
    ["unlock-screen", () => this.update(() => this.absences.delete("locked"))],
    ["suspend", () => this.update(() => this.absences.add("suspended"))],
    ["resume", () => this.update(() => this.absences.delete("suspended"))],
    ["user-did-resign-active", () => this.update(() => this.absences.add("other-user"))],
    ["user-did-become-active", () => this.update(() => this.absences.delete("other-user"))],
  ];

  constructor(private readonly onChange: (watched: boolean) => void) {}

  get watched(): boolean {
    return this.absences.size === 0;
  }

  start(): void {
    this.absences.clear();
    if (powerMonitor.getSystemIdleState(1) === "locked") this.absences.add("locked");
    for (const [event, listener] of this.listeners) power.on(event, listener);
  }

  stop(): void {
    for (const [event, listener] of this.listeners) power.off(event, listener);
    this.absences.clear();
  }

  private update(change: () => void): void {
    const before = this.watched;
    change();
    if (this.watched !== before) this.onChange(this.watched);
  }
}
