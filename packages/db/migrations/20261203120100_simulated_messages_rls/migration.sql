-- Supabase exposes every table in the public schema through its REST API with a public (anon) key.
-- Like every other table, the test-chat transcript has row level security on and no policies, so only the backend reads it.
ALTER TABLE "SimulatedMessage" ENABLE ROW LEVEL SECURITY;
