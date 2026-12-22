import { STATUS } from '../core/config.js';

const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

/** 0 for a healthy battery, rising steeply once it is nearly empty. */
export function batteryPenalty(percent) {
  if (percent >= 50) return 0;
  if (percent >= 20) return ((50 - percent) / 30) * 0.6;
  return 0.6 + ((20 - percent) / 20) * 5;
}

/**
 * Cost of sending one packet across a link, from the sender to the receiver.
 * Battery and congestion are charged for the receiver, since it has to forward
 * the packet. The station itself forwards nothing.
 */
export function linkCost(link, receiver, config) {
  const { weights, hopCost, recoveringPenalty, unsteadyPenalty } = config.routing;
  const expectedTries = 1 / clamp(link.quality, 0.05, 1);
  const isStation = receiver.kind === 'station';
  const parts = {
    hop: hopCost,
    distance: weights.distance * (link.distance / config.radio.range),
    // Rises gently with weaker signal, then steeply when the link is about to drop out.
    signal: weights.signal * (1 - clamp(link.margin / 14) + clamp((2 - link.margin) / 2)),
    loss: weights.loss * (expectedTries - 1),
    terrain: weights.terrain * (link.terrainDb / 5),
    congestion: isStation ? 0 : weights.congestion * clamp(receiver.load / config.traffic.capacity),
    battery: isStation ? 0 : weights.battery * batteryPenalty(receiver.battery),
    recovering: receiver.status === STATUS.RECOVERING ? recoveringPenalty : 0,
    unsteady: unsteadyPenalty * (link.unsteady ?? 0),
  };
  return { cost: Object.values(parts).reduce((sum, v) => sum + v, 0), parts };
}
