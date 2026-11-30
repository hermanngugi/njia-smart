-- Chat delivery/read receipts and delete-for-everyone (the app already calls these).
ALTER TABLE public.chat_channel_members ADD COLUMN IF NOT EXISTS last_delivered_at timestamptz;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE OR REPLACE FUNCTION private.chat_mark_delivered()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  UPDATE public.chat_channel_members m SET last_delivered_at = now()
  WHERE m.user_id = auth.uid() AND private.can_read_chat_channel(m.channel_id, auth.uid());
END $$;

CREATE OR REPLACE FUNCTION private.chat_mark_read(_channel_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT private.can_read_chat_channel(_channel_id, auth.uid()) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.chat_channel_members(channel_id, user_id, last_read_at, last_delivered_at)
  VALUES (_channel_id, auth.uid(), now(), now())
  ON CONFLICT (channel_id, user_id)
  DO UPDATE SET last_read_at = excluded.last_read_at, last_delivered_at = excluded.last_delivered_at;
END $$;

-- Returns the attachment path so the client can remove the stored file.
CREATE OR REPLACE FUNCTION private.delete_chat_message_for_everyone(_message_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.chat_messages%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.chat_messages WHERE id = _message_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR v.sender_id IS DISTINCT FROM auth.uid()
     OR NOT private.can_read_chat_channel(v.channel_id, auth.uid()) THEN
    RAISE EXCEPTION 'Only the sender can delete this message' USING ERRCODE = '42501';
  END IF;
  UPDATE public.chat_messages
  SET body = NULL, attachment_path = NULL, attachment_name = NULL, deleted_at = now()
  WHERE id = _message_id;
  RETURN v.attachment_path;
END $$;

CREATE OR REPLACE FUNCTION public.chat_mark_delivered() RETURNS void
LANGUAGE sql SET search_path = '' AS $$ SELECT private.chat_mark_delivered() $$;
CREATE OR REPLACE FUNCTION public.chat_mark_read(_channel_id uuid) RETURNS void
LANGUAGE sql SET search_path = '' AS $$ SELECT private.chat_mark_read(_channel_id) $$;
CREATE OR REPLACE FUNCTION public.delete_chat_message_for_everyone(_message_id uuid) RETURNS text
LANGUAGE sql SET search_path = '' AS $$ SELECT private.delete_chat_message_for_everyone(_message_id) $$;

REVOKE ALL ON FUNCTION private.chat_mark_delivered(), private.chat_mark_read(uuid), private.delete_chat_message_for_everyone(uuid),
  public.chat_mark_delivered(), public.chat_mark_read(uuid), public.delete_chat_message_for_everyone(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.chat_mark_delivered(), private.chat_mark_read(uuid), private.delete_chat_message_for_everyone(uuid),
  public.chat_mark_delivered(), public.chat_mark_read(uuid), public.delete_chat_message_for_everyone(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
