// Run the retention job once from the command line:  yarn workspace @repo/backend retention [--dry-run]
// --dry-run only counts what would be removed.
import prisma from '@repo/db';
import { runRetention } from './retention';

runRetention({ dryRun: process.argv.includes('--dry-run') })
  .then((s) => {
    console.log(JSON.stringify(s));
  })
  .catch((e) => {
    console.error('Retention run failed:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
