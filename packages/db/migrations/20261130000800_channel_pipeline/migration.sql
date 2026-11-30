-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('WHATSAPP', 'SLACK', 'EMAIL', 'CONSOLE');

-- CreateEnum
CREATE TYPE "InboundStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'DONE', 'FAILED', 'IGNORED');

-- CreateEnum
CREATE TYPE "ConversationKind" AS ENUM ('AWAITING_CONFIRMATION', 'AWAITING_AMOUNT');

-- AlterEnum
ALTER TYPE "ExpenseChannel" ADD VALUE 'CONSOLE';

-- CreateTable
CREATE TABLE "ChannelIdentity" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "externalId" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelLinkCode" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelLinkCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundMessage" (
    "id" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "organizationId" TEXT,
    "memberId" TEXT,
    "externalIdHash" TEXT NOT NULL,
    "externalIdMasked" TEXT NOT NULL,
    "text" TEXT,
    "attachmentRef" JSONB,
    "status" "InboundStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "replies" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationState" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "kind" "ConversationKind" NOT NULL,
    "expenseId" TEXT,
    "data" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConversationState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChannelIdentity_memberId_idx" ON "ChannelIdentity"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelIdentity_channel_externalId_key" ON "ChannelIdentity"("channel", "externalId");

-- CreateIndex
CREATE INDEX "ChannelLinkCode_codeHash_idx" ON "ChannelLinkCode"("codeHash");

-- CreateIndex
CREATE INDEX "ChannelLinkCode_memberId_channel_idx" ON "ChannelLinkCode"("memberId", "channel");

-- CreateIndex
CREATE INDEX "InboundMessage_status_runAfter_idx" ON "InboundMessage"("status", "runAfter");

-- CreateIndex
CREATE INDEX "InboundMessage_channel_externalIdHash_createdAt_idx" ON "InboundMessage"("channel", "externalIdHash", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboundMessage_channel_providerMessageId_key" ON "InboundMessage"("channel", "providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationState_memberId_channel_key" ON "ConversationState"("memberId", "channel");

-- AddForeignKey
ALTER TABLE "ChannelIdentity" ADD CONSTRAINT "ChannelIdentity_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelIdentity" ADD CONSTRAINT "ChannelIdentity_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "OrgMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "ChannelIdentity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ChannelLinkCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboundMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConversationState" ENABLE ROW LEVEL SECURITY;
