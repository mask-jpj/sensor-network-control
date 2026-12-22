import { Emitter } from '../core/emitter.js';

/**
 * The only connection between the network and the central controller.
 *
 * The controller works with any object that offers this interface. The project
 * ships SimulatedTransport. For real hardware, write an MqttTransport with the
 * same methods, for example:
 *
 *   subscribe  sensors/+/heartbeat  -> emit('message', { type: 'heartbeat', ... })
 *   subscribe  sensors/+/data       -> emit('message', { type: 'data', ... })
 *   publish    sensors/<id>/route   <- sendRoute(id, version, path)
 *   subscribe  sensors/+/route/ack  -> emit('ack', { id, version })
 *
 * Message shapes
 *   heartbeat { type, id, seq, sentAt, latencyMs, battery, load, uptime, tx, rx,
 *               forwarded, routeVersion, readings, neighbours: [NeighbourEntry] }
 *   data      { type, id, seq, sentAt, latencyMs, path, readings }
 *   NeighbourEntry { id, distance, rssi, snr, margin, quality, terrainDb, state, backhaul }
 */
export class Transport extends Emitter {
  /** Send a full route to a device. It is acknowledged with an 'ack' event. */
  sendRoute(_id, _version, _path) {
    throw new Error('sendRoute is not implemented');
  }

  /** Neighbour entries measured by the station's own radio. */
  stationNeighbours() {
    throw new Error('stationNeighbours is not implemented');
  }
}
