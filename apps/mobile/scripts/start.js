// Starts Expo with more memory for Metro. Bundling this app can exceed Node's default heap limit, which crashes Metro
// ("FATAL ERROR ... heap out of memory") and leaves the app stuck reloading. NODE_OPTIONS is inherited by Metro's workers.
// Extra arguments pass through, e.g. `yarn start --clear`. A NODE_OPTIONS value you set yourself is kept.
const { spawn } = require('child_process');

const env = { ...process.env };
if (!/--max-old-space-size/.test(env.NODE_OPTIONS ?? '')) {
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim();
}

const child = spawn('npx', ['expo', 'start', ...process.argv.slice(2)], { stdio: 'inherit', env, shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
