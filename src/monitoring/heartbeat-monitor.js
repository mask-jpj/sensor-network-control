import { STATUS } from '../core/config.js';

/**
 * Watches heartbeats. It only knows when each device was last heard, so it can
 * tell that a device went silent but never why.
 */
export class HeartbeatMonitor {
  constructor(config, { onMissed, onTimeout, onReturn, onRecovered }) {
    this.config = config;
    this.handlers = { onMissed, onTimeout, onReturn, onRecovered };
  }

  /** A heartbeat arrived from this device. */
  received(record, now) {
    const wasSilent = record.timedOut;
    record.lastHeartbeat = now;
    record.missed = 0;
    if (wasSilent) {
      record.timedOut = null;
      record.recoveringSince = now;
      this.handlers.onReturn(record);
    }
  }

  check(records, now) {
    const { interval, timeout, missedThreshold, recoveryTimeout } = this.config.heartbeat;
    for (const record of records.values()) {
      if (record.kind === 'station' || record.lastHeartbeat === null) continue;
      const overdue = now - record.lastHeartbeat - timeout;
      const missed = Math.max(0, Math.floor(overdue / interval));
      if (!record.timedOut && missed > record.missed) {
        record.missed = Math.min(missed, missedThreshold);
        this.handlers.onMissed(record);
        if (missed >= missedThreshold) {
          record.recoveringSince = null;
          record.timedOut = this.#verdict(record, records);
          record.timedOutAt = now;
          this.handlers.onTimeout(record);
        }
      } else if (record.timedOut) {
        record.missed = Math.max(record.missed, missed);
        // An unreachable device whose neighbour has been back for a while is itself silent.
        if (record.timedOut === STATUS.DISCONNECTED && now - record.timedOutAt > interval * missedThreshold) {
          record.timedOutAt = now;
          if (this.#verdict(record, records) === STATUS.DEAD) {
            record.timedOut = STATUS.DEAD;
            this.handlers.onTimeout(record);
          }
        }
      } else if (record.recoveringSince !== null && record.missed === 0 && now - record.recoveringSince >= recoveryTimeout) {
        record.recoveringSince = null;
        this.handlers.onRecovered(record);
      }
    }
  }

  /** Start counting from now, for example after the heartbeat interval changed. */
  restart(records, now) {
    for (const record of records.values()) {
      if (record.lastHeartbeat === null || record.timedOut) continue;
      record.lastHeartbeat = now;
      record.missed = 0;
    }
  }

  /**
   * DEAD: at least one neighbour kept reporting after this device went silent,
   * so there was a way for its heartbeats to get through.
   * DISCONNECTED: every known neighbour is silent too, so it may be fine but cut off.
   */
  #verdict(record, records) {
    const { interval } = this.config.heartbeat;
    for (const id of record.neighbours.keys()) {
      const neighbour = records.get(id);
      if (!neighbour) continue;
      if (neighbour.kind === 'station') return STATUS.DEAD;
      if (!neighbour.timedOut && neighbour.lastHeartbeat > record.lastHeartbeat + interval) return STATUS.DEAD;
    }
    return STATUS.DISCONNECTED;
  }
}
