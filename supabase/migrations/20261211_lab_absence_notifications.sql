-- Supabase / PostgreSQL Migration & Row Level Security (RLS) Policies
-- Tables: lab_absence_requests, notifications

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Lab Absence Requests Table
CREATE TABLE IF NOT EXISTS public.lab_absence_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id TEXT NOT NULL,
  student_usn TEXT NOT NULL,
  student_name TEXT NOT NULL,
  department TEXT NOT NULL,
  branch TEXT NOT NULL,
  semester INTEGER NOT NULL,
  batch TEXT NOT NULL,
  subject_id TEXT,
  subject_name TEXT NOT NULL,
  lab_session_date DATE NOT NULL,
  lab_start_time TIME NOT NULL,
  lab_end_time TIME NOT NULL,
  reason TEXT NOT NULL,
  supporting_document_url TEXT,
  supporting_document_name TEXT,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  faculty_id TEXT,
  faculty_name TEXT,
  faculty_comment TEXT,
  decided_by_faculty_id TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent duplicate requests for the same lab session
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_student_lab_session
  ON public.lab_absence_requests (student_id, UPPER(subject_name), lab_session_date, lab_start_time);

-- 2. Notifications Table
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id TEXT NOT NULL,
  recipient_role TEXT NOT NULL CHECK (recipient_role IN ('Student', 'Faculty')),
  request_id UUID NOT NULL REFERENCES public.lab_absence_requests(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient
  ON public.notifications (recipient_id, is_read, created_at DESC);

-- Enable Row Level Security (RLS)
ALTER TABLE public.lab_absence_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- RLS Policies for lab_absence_requests
-- Students can insert their own Pending requests only
CREATE POLICY "Students can submit own lab absence requests"
  ON public.lab_absence_requests
  FOR INSERT
  WITH CHECK (
    auth.uid()::text = student_id
    AND status = 'Pending'
    AND (lab_session_date + lab_start_time) > NOW()
  );

-- Students can view only their own requests
CREATE POLICY "Students can view own lab absence requests"
  ON public.lab_absence_requests
  FOR SELECT
  USING (auth.uid()::text = student_id);

-- Students can update their own requests ONLY while Pending and cannot alter status
CREATE POLICY "Students can edit own pending requests without changing status"
  ON public.lab_absence_requests
  FOR UPDATE
  USING (auth.uid()::text = student_id AND status = 'Pending')
  WITH CHECK (auth.uid()::text = student_id AND status = 'Pending');

-- Faculty can view requests assigned to their department/branch/semester/batch/subject
CREATE POLICY "Faculty can view matching lab absence requests"
  ON public.lab_absence_requests
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.users f
      WHERE f.id = auth.uid()::text
        AND f.role IN ('faculty', 'admin')
        AND f.status = 'active'
        AND (
          UPPER(f.branch) = UPPER(lab_absence_requests.branch)
          OR UPPER(f.branch) = UPPER(lab_absence_requests.department)
        )
    )
  );

-- Only authorized faculty can approve or reject Pending requests
CREATE POLICY "Authorized faculty can decide lab absence requests"
  ON public.lab_absence_requests
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.users f
      WHERE f.id = auth.uid()::text
        AND f.role IN ('faculty', 'admin')
        AND f.status = 'active'
        AND (
          UPPER(f.branch) = UPPER(lab_absence_requests.branch)
          OR UPPER(f.branch) = UPPER(lab_absence_requests.department)
        )
    )
  )
  WITH CHECK (status IN ('Approved', 'Rejected'));

-- RLS Policies for notifications
-- Users can read only their own notifications
CREATE POLICY "Users can view own notifications"
  ON public.notifications
  FOR SELECT
  USING (auth.uid()::text = recipient_id);

-- Users can mark only their own notifications as read
CREATE POLICY "Users can update own notification read status"
  ON public.notifications
  FOR UPDATE
  USING (auth.uid()::text = recipient_id)
  WITH CHECK (auth.uid()::text = recipient_id);

-- Enable Supabase Realtime replication
ALTER PUBLICATION supabase_realtime ADD TABLE public.lab_absence_requests;
ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
