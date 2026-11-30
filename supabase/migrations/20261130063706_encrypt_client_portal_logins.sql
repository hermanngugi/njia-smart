-- Client portal passwords: encrypted at rest (key in Vault), Director/Admin/Tax Consultant only.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.client_obligation_logins) THEN
    RAISE EXCEPTION 'client_obligation_logins is not empty; encrypt existing rows first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'obligation_login_key') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'obligation_login_key',
      'Encrypts client_obligation_logins passwords');
  END IF;
END $$;

ALTER TABLE public.client_obligation_logins DROP COLUMN IF EXISTS login_password;
ALTER TABLE public.client_obligation_logins ADD COLUMN IF NOT EXISTS login_password_enc bytea;
-- No direct table access from the API; everything goes through the checked functions below.
REVOKE ALL ON public.client_obligation_logins FROM anon, authenticated;
DROP POLICY IF EXISTS "obligation logins all staff" ON public.client_obligation_logins;

CREATE OR REPLACE FUNCTION private.assert_portal_login_access(_client_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_roles
       WHERE user_id = auth.uid() AND role IN ('director','admin','tax_consultant'))
     OR NOT private.can_access_client(_client_id) THEN
    RAISE EXCEPTION 'You do not have access to client portal logins' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.get_obligation_login(_client_id uuid, _tax_type text)
RETURNS TABLE(login_email text, login_password text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.assert_portal_login_access(_client_id);
  RETURN QUERY SELECT l.login_email,
    extensions.pgp_sym_decrypt(l.login_password_enc,
      (SELECT s.decrypted_secret FROM vault.decrypted_secrets s WHERE s.name = 'obligation_login_key'))
  FROM public.client_obligation_logins l WHERE l.client_id = _client_id AND l.tax_type = _tax_type;
END $$;

CREATE OR REPLACE FUNCTION private.save_obligation_login(_client_id uuid, _tax_type text, _email text, _password text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_enc bytea;
BEGIN
  PERFORM private.assert_portal_login_access(_client_id);
  IF nullif(_password, '') IS NOT NULL THEN
    v_enc := extensions.pgp_sym_encrypt(_password,
      (SELECT s.decrypted_secret FROM vault.decrypted_secrets s WHERE s.name = 'obligation_login_key'));
  END IF;
  INSERT INTO public.client_obligation_logins(client_id, tax_type, login_email, login_password_enc, updated_at, updated_by)
  VALUES (_client_id, _tax_type, nullif(_email, ''), v_enc, now(), auth.uid())
  ON CONFLICT (client_id, tax_type) DO UPDATE SET login_email = excluded.login_email,
    login_password_enc = excluded.login_password_enc, updated_at = now(), updated_by = auth.uid();
END $$;

CREATE OR REPLACE FUNCTION public.get_obligation_login(_client_id uuid, _tax_type text)
RETURNS TABLE(login_email text, login_password text) LANGUAGE sql SET search_path = ''
AS $$ SELECT * FROM private.get_obligation_login(_client_id, _tax_type) $$;
CREATE OR REPLACE FUNCTION public.save_obligation_login(_client_id uuid, _tax_type text, _email text, _password text)
RETURNS void LANGUAGE sql SET search_path = ''
AS $$ SELECT private.save_obligation_login(_client_id, _tax_type, _email, _password) $$;

REVOKE ALL ON FUNCTION private.assert_portal_login_access(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.get_obligation_login(uuid,text), private.save_obligation_login(uuid,text,text,text),
  public.get_obligation_login(uuid,text), public.save_obligation_login(uuid,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_obligation_login(uuid,text), private.save_obligation_login(uuid,text,text,text),
  public.get_obligation_login(uuid,text), public.save_obligation_login(uuid,text,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
