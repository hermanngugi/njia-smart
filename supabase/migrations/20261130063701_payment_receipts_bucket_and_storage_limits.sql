-- Private payment-receipts bucket. Read: Accounts roles only.
INSERT INTO storage.buckets (id, name, public) VALUES ('payment-receipts','payment-receipts', false)
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE OR REPLACE FUNCTION private.is_accounts_role(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id
    AND role IN ('director','admin','accountant','accounts_assistant'))
$$;
REVOKE ALL ON FUNCTION private.is_accounts_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_accounts_role(uuid) TO authenticated;

DROP POLICY IF EXISTS "receipts staff read" ON storage.objects;
DROP POLICY IF EXISTS "receipts staff write" ON storage.objects;
DROP POLICY IF EXISTS "receipts staff update" ON storage.objects;
DROP POLICY IF EXISTS "receipts staff delete" ON storage.objects;

CREATE POLICY "receipts accounts read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'payment-receipts' AND private.is_accounts_role((SELECT auth.uid()))
         AND private.document_path_client_accessible(name));
-- Anyone who may record a payment may attach its receipt.
CREATE POLICY "receipts upload by accounts module" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payment-receipts' AND private.can_view_module((SELECT auth.uid()), 'accounts')
              AND private.document_path_client_accessible(name));
CREATE POLICY "receipts delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'payment-receipts' AND private.is_accounts_role((SELECT auth.uid()))
         AND (private.is_admin((SELECT auth.uid())) OR owner_id = (SELECT auth.uid())::text));

-- Size and type limits for every bucket.
WITH base AS (SELECT ARRAY['application/pdf','image/jpeg','image/png','image/webp','image/heic'] AS scan),
docs AS (SELECT scan || ARRAY['image/gif','text/plain','text/csv','application/rtf',
  'application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel.sheet.macroEnabled.12',
  'application/vnd.oasis.opendocument.text','application/vnd.oasis.opendocument.spreadsheet',
  'application/zip','application/x-zip-compressed','message/rfc822','application/vnd.ms-outlook'] AS d, scan FROM base),
cfg(id, mb, types) AS (
  SELECT 'payment-receipts', 10, scan FROM docs UNION ALL
  SELECT 'tax-acks', 10, scan FROM docs UNION ALL
  SELECT 'payslips', 10, scan FROM docs UNION ALL
  SELECT 'avatars', 5, ARRAY['image/jpeg','image/png','image/webp','image/gif'] UNION ALL
  SELECT 'hr-documents', 20, d FROM docs UNION ALL
  SELECT 'chat-attachments', 25, d || ARRAY['audio/mpeg','audio/mp4','audio/ogg','video/mp4'] FROM docs UNION ALL
  SELECT 'client-documents', 50, d FROM docs UNION ALL
  SELECT 'audit-workpapers', 50, d FROM docs UNION ALL
  SELECT 'task-outputs', 50, d FROM docs)
UPDATE storage.buckets b SET file_size_limit = cfg.mb * 1048576, allowed_mime_types = cfg.types
FROM cfg WHERE b.id = cfg.id;
