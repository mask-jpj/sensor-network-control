import { equal, ok, test } from './harness.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens the real page in a frame and collects every error it throws. */
async function openApp(query = 'seed=7') {
  const frame = document.getElementById('app');
  await new Promise((resolve) => {
    frame.onload = resolve;
    frame.src = `../index.html?${query}`;
  });
  const page = frame.contentWindow;
  const errors = [];
  page.addEventListener('error', (event) => errors.push(event.message));
  page.addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));
  while (!page.simulation) await pause(20);
  const buttons = () => [...page.document.querySelectorAll('button')];
  const press = (label) => {
    const button = buttons().find((b) => b.textContent === label && !b.disabled && b.offsetParent);
    ok(button, `no usable button "${label}"`);
    button.click();
  };
  return { page, errors, press, ...page.simulation };
}

test('Every panel, tab and tool works without errors, live and in replay', async () => {
  const { page, errors, press, app, map } = await openApp();
  press('Start');
  app.run(12);
  const { target } = { target: [...app.controller.records.keys()].find((id) => app.controller.dependants(id).length && id !== 'CMS') };
  map.select(target);
  await pause(300);
  press('Switch off');
  app.run(14);
  for (const label of ['Network', 'Routing', 'Sensor', 'Event log', 'Performance', 'Central controller']) {
    press(label);
    await pause(60);
    ok(!/\[object|undefined|NaN/.test(page.document.body.innerText), `broken text on the ${label} tab`);
  }
  press('Replay last 30 s');
  await pause(400);
  ok(map.replay, 'the map should show a recorded frame');
  equal(app.status, 'paused');
  press('Back to live');
  equal(map.replay, null);
  press('Hide panel');
  press('Show panel');
  press('Repair');
  press('Resume');
  app.run(3);
  await pause(300);
  press('Remove');
  ok(!app.world.nodes.has(target), 'the sensor should be removed');
  press('Reset');
  equal(app.time < 1, true, 'reset should start from zero:');
  press('New layout');
  await pause(200);
  equal(errors, []);
});

test('Every control in the left panel changes the simulation', async () => {
  const { page, errors, press, app } = await openApp('seed=9');
  page.document.querySelectorAll('details').forEach((d) => (d.open = true));
  const set = (label, value) => {
    const input = page.document.querySelector(`[aria-label="${label}"]`);
    ok(input, `no control "${label}"`);
    input.value = value;
    input.dispatchEvent(new page.Event('input'));
    input.dispatchEvent(new page.Event('change'));
  };
  set('Exact number of sensors', '31');
  equal(app.sensorCount, 31);
  set('Sensors', '24');
  equal(app.sensorCount, 24);
  press('Add one');
  equal(app.sensorCount, 25);
  set('Terrain', 'urban', 1);
  set('Communication range', '700');
  set('Heartbeat interval', '2');
  set('Missed heartbeats until dead', '4');
  set('Sensor timeout', '2');
  set('Recovery timeout', '9');
  set('Forest: loss in dB per 100 m', '3.5');
  equal(app.config.radio.range, 700);
  equal(app.config.heartbeat, { interval: 2, missedThreshold: 4, timeout: 2, recoveryTimeout: 9 });
  equal(app.config.terrain.forest.lossPer100m, 3.5);
  equal(app.terrain.preset, 'urban');
  press('Fail three');
  equal([...app.world.nodes.values()].filter((n) => !n.powered).length, 3, 'failed sensors:');
  await pause(300);
  press('Repair all');
  equal([...app.world.nodes.values()].filter((n) => !n.powered).length, 0, 'failed sensors:');
  equal(errors, []);
});

test('Nothing in the header overlaps or is cut off, from phone to wide screen', async () => {
  const { page } = await openApp();
  const frame = document.getElementById('app');
  await pause(200);
  const problems = [];
  for (let width = 340; width <= 1900; width += 20) {
    frame.style.width = `${width}px`;
    const parts = ['.brand h1', '#state', '.health-label', '#run-controls'].map((name) => [name, page.document.querySelector(name).getBoundingClientRect()]);
    parts.forEach(([name, a], i) => {
      if (a.right > width) problems.push(`${width}px: ${name} is cut off`);
      for (const [other, b] of parts.slice(i + 1)) {
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) problems.push(`${width}px: ${name} overlaps ${other}`);
      }
    });
  }
  frame.style.width = '1280px';
  equal(problems, []);
});
