// Runs one group of tests on its own thread. The group is given in the address.
const suite = new URLSearchParams(location.search).get('suite');
try {
  const { runAll } = await import('./harness.js');
  await import(`./${suite}.test.js`);
  postMessage(await runAll());
} catch (error) {
  postMessage({ lines: [`FAIL  could not run ${suite}`, `      ${error.stack ?? error}`], failed: 1, total: 1 });
}
