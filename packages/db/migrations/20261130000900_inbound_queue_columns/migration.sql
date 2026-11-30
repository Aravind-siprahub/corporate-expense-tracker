-- AlterTable
ALTER TABLE "InboundMessage" ADD COLUMN     "externalId" TEXT,
ADD COLUMN     "claimedAt" TIMESTAMP(3);
