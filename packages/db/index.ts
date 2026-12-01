import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

/**
 * The hosted database allows only a small number of connections (15 on Supabase's session pooler), and every server
 * process opens its own pool. Prisma's default pool is sized from the CPU count (17 on an 8-core PC), so ONE process
 * could use them all. Keep each process small. Override with DB_POOL_SIZE, or put connection_limit in DATABASE_URL.
 */
function withPoolLimit(url: string | undefined): string | undefined {
  if (!url || /[?&]connection_limit=/.test(url)) return url;
  const size = Number(process.env.DB_POOL_SIZE ?? 4);
  return `${url}${url.includes('?') ? '&' : '?'}connection_limit=${Number.isInteger(size) && size > 0 ? size : 4}`;
}

const prismaClientSingleton = () => {
  const url = withPoolLimit(process.env.DATABASE_URL);
  // The database is hosted, so each round trip costs real time; give interactive transactions room.
  return new PrismaClient({
    ...(url ? { datasources: { db: { url } } } : {}),
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  });
};

declare global {
  var prisma: undefined | ReturnType<typeof prismaClientSingleton>;
}

const prisma = globalThis.prisma ?? prismaClientSingleton();

export default prisma;

if (process.env.NODE_ENV !== 'production') globalThis.prisma = prisma;
