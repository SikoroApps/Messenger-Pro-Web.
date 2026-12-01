-- Messenger Pro — Row Level Security (RLS) Policies

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.abuse_reports ENABLE ROW LEVEL SECURITY;

-- Users: public discovery of non-suspended profiles, self-update only
CREATE POLICY users_select_authenticated ON public.users
  FOR SELECT TO authenticated USING (suspended = FALSE OR id = auth.uid());

CREATE POLICY users_update_self ON public.users
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- Contacts: strictly owner isolated
CREATE POLICY contacts_owner_all ON public.contacts
  FOR ALL TO authenticated USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

-- Conversations & Messages: strictly member isolated
CREATE POLICY conversations_member_select ON public.conversations
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.conversation_members cm
      WHERE cm.conversation_id = id AND cm.user_id = auth.uid()
    )
  );

CREATE POLICY messages_member_select ON public.messages
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.conversation_members cm
      WHERE cm.conversation_id = messages.conversation_id AND cm.user_id = auth.uid()
    )
  );

CREATE POLICY messages_member_insert ON public.messages
  FOR INSERT TO authenticated WITH CHECK (
    sender_id = auth.uid() AND EXISTS (
      SELECT 1 FROM public.conversation_members cm
      WHERE cm.conversation_id = messages.conversation_id AND cm.user_id = auth.uid()
    )
  );

-- Calls: caller or peer only
CREATE POLICY calls_participant_select ON public.calls
  FOR SELECT TO authenticated USING (caller_id = auth.uid() OR peer_id = auth.uid());

-- Reports: reporter or admin/moderator
CREATE POLICY reports_insert_self ON public.abuse_reports
  FOR INSERT TO authenticated WITH CHECK (reporter_id = auth.uid());
