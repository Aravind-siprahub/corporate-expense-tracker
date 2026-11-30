-- Prisma's own bookkeeping table sits in the public schema, which Supabase exposes through its REST API.
-- Row level security with no policies denies that access. Prisma connects as the owner and is unaffected.
ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
