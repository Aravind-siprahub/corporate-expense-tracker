// Starts Expo with settings that keep Metro (the bundler) from running a computer out of memory.
//
//  - Heap size: bundling this app can exceed Node's default heap limit, which crashes Metro ("FATAL ERROR ... heap out of
//    memory") and leaves the app stuck reloading. NODE_OPTIONS is inherited by Metro's workers.
//  - Workers: Metro starts one worker per processor core, and each keeps its own copy of the code it is transforming. On a
//    computer that is also running a database, a browser and other tools this can use all the memory, make the system swap,
//    and finally fail with "Allocation failed" even though the heap limit is high. Two workers are slower on a clean cache
//    but use far less memory. Pass your own `--max-workers N` to change it.
//
// Extra arguments pass through, e.g. `yarn start --clear`. A NODE_OPTIONS value you set yourself is kept.
// Tip: use --clear only when something looks stale; it throws away the cache and makes the next bundle much slower.
const { spawn } = require('child_process');

const env = { ...process.env };
if (!/--max-old-space-size/.test(env.NODE_OPTIONS ?? '')) {
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim();
}

const args = process.argv.slice(2);
if (!args.some((a) => a === '--max-workers' || a.startsWith('--max-workers='))) {
  args.push('--max-workers', '2');
}

// One command string, because Node warns (DEP0190) when an argument list is combined with shell: true. The shell is
// needed so that `npx` resolves on Windows.
const child = spawn(['npx', 'expo', 'start', ...args].join(' '), { stdio: 'inherit', env, shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
