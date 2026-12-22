import { ok, test } from './harness.js';
import { App } from '../src/app.js';
import { SCENARIOS, ScenarioRunner } from '../src/scenarios/scenarios.js';

for (const { id, name } of SCENARIOS) {
  test(`Scenario completes: ${name}`, () => {
    const app = new App({ seed: 2 });
    const runner = new ScenarioRunner(app);
    runner.start(id);
    for (let t = 0; t < 120 && !runner.finished; t += 0.2) {
      app.run(0.2);
      runner.update();
    }
    ok(runner.finished, `stuck at: ${runner.current.steps[runner.current.index]?.text}`);
  });
}
