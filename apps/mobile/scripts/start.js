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
const { spawn, spawnSync } = require('child_process');

const env = { ...process.env };
if (!/--max-old-space-size/.test(env.NODE_OPTIONS ?? '')) {
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim();
}

const args = process.argv.slice(2);
if (args.includes('--android') && args.includes('--localhost')) {
  const reverse = spawnSync('adb', ['reverse', 'tcp:3001', 'tcp:3001'], { stdio: 'inherit' });
  if (reverse.error || reverse.status !== 0) {
    console.warn('Could not forward the API port. Connect one Android device with USB debugging enabled.');
  } else {
    env.EXPO_PUBLIC_API_URL ??= 'http://127.0.0.1:3001';
  }
}
if (!args.some((a) => a === '--max-workers' || a.startsWith('--max-workers='))) {
  args.push('--max-workers', '2');
}

async function startExpo() {
  if (args.includes('--android') && args.includes('--localhost') &&
    env.EXPO_PUBLIC_API_URL === 'http://127.0.0.1:3001') {
    try {
      const response = await fetch('http://127.0.0.1:3001/', { signal: AbortSignal.timeout(2000) });
      const health = response.ok ? await response.json() : null;
      if (health?.service !== 'corporate-expense-tracker-api') throw new Error('Unexpected API response');
    } catch {
      console.warn('The local API is unavailable. In a separate terminal, run: corepack yarn workspace @repo/backend dev');
    }
  }
  // One command string lets npx resolve on Windows without the DEP0190 warning.
  const child = spawn(['npx', 'expo', 'start', ...args].join(' '), { stdio: 'inherit', env, shell: true });
  child.on('exit', (code) => process.exit(code ?? 0));
}

void startExpo();
