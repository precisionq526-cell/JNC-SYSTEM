-- Shared state for the public Vercel order site and the Windows shop installation.
-- Apply after the existing SOP/print workflow migrations. No prices are changed.
BEGIN;
CREATE TABLE IF NOT EXISTS public.cloud_order_quotes (
  id uuid PRIMARY KEY, payload jsonb NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS public.cloud_order_settings (
  key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.cloud_upload_usage (
  scope text NOT NULL, day date NOT NULL DEFAULT current_date,
  files integer NOT NULL DEFAULT 0, bytes bigint NOT NULL DEFAULT 0, PRIMARY KEY(scope,day)
);
CREATE TABLE IF NOT EXISTS public.cloud_ticket_emails (
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('ticket','ready')),
  recipient text NOT NULL, event_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','review','cancelled')),
  attempts integer NOT NULL DEFAULT 0, lease_id uuid,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), error text, sent_at timestamptz,
  PRIMARY KEY(order_id,kind)
);
CREATE INDEX IF NOT EXISTS cloud_ticket_emails_pending ON public.cloud_ticket_emails(status,next_attempt_at);
ALTER TABLE public.cloud_order_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_order_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_upload_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_ticket_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cloud_order_quotes,public.cloud_order_settings,public.cloud_upload_usage,public.cloud_ticket_emails FROM anon,authenticated;
GRANT ALL ON public.cloud_order_quotes,public.cloud_order_settings,public.cloud_upload_usage,public.cloud_ticket_emails TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit)
VALUES('order-staging','order-staging',false,209715200),('order-derived','order-derived',false,209715200)
ON CONFLICT(id) DO NOTHING;

-- Activation is explicit so applying this migration alone cannot duplicate legacy emails.
INSERT INTO public.cloud_order_settings(key,value) VALUES('cloud-ordering-enabled','false'::jsonb) ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION public.reserve_cloud_upload(p_session uuid,p_ip_hash text,p_size bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE scope_key text; usage public.cloud_upload_usage;
BEGIN
  IF p_size<1 OR p_size>209715200 OR p_ip_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid upload'; END IF;
  FOREACH scope_key IN ARRAY ARRAY['ip:'||p_ip_hash,'session:'||p_session::text] LOOP
    INSERT INTO cloud_upload_usage(scope,files,bytes) VALUES(scope_key,1,p_size)
    ON CONFLICT(scope,day) DO UPDATE SET files=cloud_upload_usage.files+1,bytes=cloud_upload_usage.bytes+excluded.bytes
    RETURNING * INTO usage;
    IF usage.files>200 OR usage.bytes>2147483648 THEN RAISE EXCEPTION 'Daily upload limit reached'; END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.enqueue_cloud_ticket_email()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE enabled boolean; kind_value text; event_value timestamptz; payment jsonb; held boolean;
BEGIN
  SELECT value='true'::jsonb INTO enabled FROM cloud_order_settings WHERE key='cloud-ordering-enabled';
  IF enabled IS DISTINCT FROM true OR NEW.source<>'online' OR NEW.customer_email IS NULL
    OR NEW.status IN ('cancelled','failed','collected') THEN RETURN NEW; END IF;
  BEGIN
    IF NEW.customer_notes LIKE 'JNC_PAYMENT_V1:%' THEN payment:=substring(NEW.customer_notes from 16)::jsonb; END IF;
  EXCEPTION WHEN others THEN payment:=NULL; END;
  held:=coalesce(NEW.student_status,'none') IN ('pending','rejected')
    OR ((coalesce(NEW.payment_method,payment->>'method','cash')<>'cash' OR NEW.service_options->>'Transaction Type'='schedule') AND NOT NEW.is_paid);
  IF held OR NEW.ticket_released_at IS NULL THEN RETURN NEW; END IF;
  FOREACH kind_value IN ARRAY ARRAY['ticket','ready'] LOOP
    event_value:=CASE WHEN kind_value='ready' THEN NEW.completed_at ELSE NEW.ticket_released_at END;
    IF event_value IS NULL OR (kind_value='ready' AND NEW.status<>'completed') THEN CONTINUE; END IF;
    -- No retroactive mail when an unrelated field of an old order is edited.
    IF TG_OP='UPDATE' AND (
      (kind_value='ticket' AND OLD.ticket_released_at IS NOT DISTINCT FROM NEW.ticket_released_at AND OLD.is_paid=NEW.is_paid AND OLD.student_status IS NOT DISTINCT FROM NEW.student_status)
      OR (kind_value='ready' AND OLD.status='completed' AND OLD.completed_at IS NOT DISTINCT FROM NEW.completed_at)
    ) THEN CONTINUE; END IF;
    INSERT INTO cloud_ticket_emails(order_id,kind,recipient,event_at)
    VALUES(NEW.id,kind_value,btrim(NEW.customer_email),event_value)
    ON CONFLICT(order_id,kind) DO UPDATE SET status='queued',recipient=excluded.recipient,event_at=excluded.event_at,next_attempt_at=now(),updated_at=now(),error=NULL
      WHERE cloud_ticket_emails.status='cancelled';
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_cloud_ticket_email ON public.orders;
CREATE TRIGGER orders_cloud_ticket_email AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.enqueue_cloud_ticket_email();

CREATE OR REPLACE FUNCTION public.claim_cloud_ticket_emails(p_order_id uuid DEFAULT NULL,p_limit integer DEFAULT 10)
RETURNS SETOF public.cloud_ticket_emails LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE cloud_ticket_emails SET status='review',error='The previous send was interrupted. Check the sender Sent folder before retrying.',updated_at=now()
    WHERE status='sending' AND updated_at<now()-interval '5 minutes';
  RETURN QUERY
  WITH due AS (
    SELECT order_id,kind FROM cloud_ticket_emails
    WHERE status IN ('queued','failed') AND next_attempt_at<=now() AND (p_order_id IS NULL OR order_id=p_order_id)
    ORDER BY next_attempt_at LIMIT greatest(1,least(p_limit,10)) FOR UPDATE SKIP LOCKED
  )
  UPDATE cloud_ticket_emails job SET status='sending',attempts=attempts+1,lease_id=gen_random_uuid(),updated_at=now()
    FROM due WHERE job.order_id=due.order_id AND job.kind=due.kind RETURNING job.*;
END $$;

CREATE OR REPLACE FUNCTION public.cloud_files_to_clean()
RETURNS TABLE(bucket text,path text) LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT bucket_id,name FROM storage.objects
  WHERE (bucket_id='order-staging' AND created_at<now()-interval '1 day')
    OR (bucket_id='order-derived' AND name LIKE 'responses/%' AND created_at<now()-interval '1 hour')
    OR (bucket_id='order-derived' AND name LIKE 'office/%' AND created_at<now()-interval '30 days')
    OR (bucket_id='order-derived' AND name LIKE 'print/%' AND created_at<now()-interval '2 days'
      AND NOT EXISTS(SELECT 1 FROM order_files f WHERE f.metadata->'preparedPdf'->>'path'=storage.objects.name))
  LIMIT 200;
$$;
REVOKE ALL ON FUNCTION public.reserve_cloud_upload(uuid,text,bigint),public.enqueue_cloud_ticket_email(),public.claim_cloud_ticket_emails(uuid,integer),public.cloud_files_to_clean() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_cloud_upload(uuid,text,bigint),public.claim_cloud_ticket_emails(uuid,integer),public.cloud_files_to_clean() TO service_role;
COMMIT;
