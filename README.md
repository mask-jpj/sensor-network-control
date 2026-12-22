# Sensor Network Control

An interactive simulation of a wireless sensor network that is run by one central controller. Sensors pass readings to each other until they reach the station. The controller watches their heartbeats, notices when one goes silent, and calculates new routes around it.

Everything is simulated. No hardware, account, package or internet connection is needed.

## Run it

You need Python 3 and a current browser (Edge, Chrome or Firefox).

- **Windows:** double-click `start.bat`
- **Any system:** `python serve.py`

The page opens at <http://localhost:8420>. Add `?seed=7` to the address to get the same network every time.

Run the tests with `python serve.py --test` (needs Edge or Chrome, takes a few seconds). You can also open <http://localhost:8420/tests/>.

## A three-minute demonstration

1. Press **Start**. White dots are readings, small blue dots are heartbeats, arrows show the direction of travel.
2. Click a sensor in the middle that several arrows run through. The panel on the right shows how many sensors it forwards for.
3. Press **Switch off**. Nothing changes on the controller's side yet, because it does not know.
4. Watch the sensor go from *Suspected failure* to *Dead* after three missed heartbeats.
5. The new routes light up in magenta. **Central controller** at the bottom shows each old and new route, its cost, and why it was chosen.
6. Press **Repair**. The sensor is *Recovering* for a few seconds, then may carry traffic again.

The eight entries under **Scenarios** set up situations like this and tick off each step when it really happens in the controller.

## How it works

```
 simulation/                    transport/                 controller/
 terrain, radio, devices,  -->  messages only        -->   registers devices, builds the topology,
 batteries, packets        <--  (heartbeats, data,   <--   decides on routes, explains them
                                 routes, acks)              uses monitoring/ and routing/
                                                                    |
                                        ui/  <--  data/ (event log, metrics, recorder)
```

| Folder | Responsibility |
|---|---|
| `src/simulation` | Terrain, signal strength, sensors, packets. This is the "physical world". |
| `src/transport` | The interface between the devices and the controller. |
| `src/monitoring` | Counts missed heartbeats and decides between dead and disconnected. |
| `src/routing` | Graph, cost formula, Dijkstra, A* and breadth-first search. |
| `src/controller` | The only place where decisions are made. |
| `src/data` | Event log, statistics, recording for the replay. |
| `src/scenarios` | The guided demonstrations. |
| `src/ui` | Map, panels, charts. |
| `src/app.js` | Connects the parts. Has no link to the page, so tests can drive it. |
| `src/core/config.js` | Every default value in one file. |

**The controller cannot cheat.** It only sees messages that arrive. That is why a crashed sensor and a sensor with a blocked radio look the same to it. The sensor panel shows both views: what the controller believes and what is true in the simulation.

**Dead or disconnected?** When a sensor goes silent but its neighbours are still heard, it is marked *Dead*. If all of its neighbours are silent too, it may be fine but cut off, so it is marked *Disconnected*.

**Heartbeats and readings travel differently.** Heartbeats are repeated by every neighbour, so they arrive as long as any path exists. Readings follow the exact route the controller assigned. They are lost when that route breaks, until the new one arrives. You can see this as a short dip in the delivery ratio.

**Cost of a link** = 1 per hop + distance + weak signal + packet loss + congestion + low battery of the relay + terrain. The weights are sliders on the **Routing** tab.

**Routes do not flap.** A working route is replaced only when the new one is at least 25% cheaper and the old one is at least 15 seconds old. It is never replaced by a route over a link so weak that normal fading would soon break it. Links that dropped recently cost more for a while.

**Loops are impossible.** The controller sends each sensor its complete path, and the algorithms never visit a device twice.

**Signal strength** uses the log-distance path loss model, plus a loss for each 100 m of terrain crossed and extra noise in urban areas. You can edit these values under **Terrain**, *How terrain affects radio*.

## Simplifications

- Packets are drawn much slower than radio waves so that you can follow them. The latency figure is a separate, modelled value in milliseconds.
- Random deployment picks a well connected layout out of up to 40 attempts, because a network that starts in pieces shows nothing about rerouting. Terrain or range changes can still split it.
- Batteries drain faster than real ones.
- The central station never fails. It is a single point of failure by design.

## Connecting real devices later

Write a class with the same methods as `Transport` in `src/transport/transport.js`, using MQTT for example, and hand it to `CentralController` in place of `SimulatedTransport`. The file lists suggested topics and the message format. Monitoring, routing and the controller need no changes. The map also reads packets and faults from the simulation, so those two layers would need a real source or be switched off.
