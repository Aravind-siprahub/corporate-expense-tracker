import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

const prismaClientSingleton = () => {
  // The database is hosted, so each round trip costs real time; give interactive transactions room.
  return new PrismaClient({ transactionOptions: { maxWait: 10_000, timeout: 20_000 } });
};

declare global {
  var prisma: undefined | ReturnType<typeof prismaClientSingleton>;
}

const prisma = globalThis.prisma ?? prismaClientSingleton();

export default prisma;

if (process.env.NODE_ENV !== 'production') globalThis.prisma = prisma;
