-- Placement acknowledgement is independent of ticket/payment approval.
-- Existing sent/uncertain mail states and all order/payment/file data are retained.
BEGIN;
ALTER TABLE public.cloud_ticket_emails DROP CONSTRAINT IF EXISTS cloud_ticket_emails_kind_check;
ALTER TABLE public.cloud_ticket_emails ADD CONSTRAINT cloud_ticket_emails_kind_check CHECK(kind IN('received','ticket','ready'));
INSERT INTO public.cloud_order_settings(key,value) VALUES('order-received-email-enabled-at',to_jsonb(now())) ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.enqueue_cloud_ticket_email()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE enabled boolean; received_since timestamptz; kind_value text; event_value timestamptz; payment jsonb; held boolean;
BEGIN
  SELECT value='true'::jsonb INTO enabled FROM cloud_order_settings WHERE key='cloud-ordering-enabled';
  IF enabled IS DISTINCT FROM true OR NEW.customer_email IS NULL OR btrim(NEW.customer_email)=''
    OR NEW.status IN('cancelled','failed','collected') THEN RETURN NEW; END IF;
  SELECT (value#>>'{}')::timestamptz INTO received_since FROM cloud_order_settings WHERE key='order-received-email-enabled-at';
  -- Initial inserts and the submission transaction's final accepted timestamp
  -- may enqueue/update one acknowledgement. Unrelated edits cannot email history.
  IF TG_OP='INSERT' OR OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.customer_email IS NULL THEN
    IF NEW.created_at>=received_since THEN
      INSERT INTO cloud_ticket_emails(order_id,kind,recipient,event_at) VALUES(NEW.id,'received',btrim(NEW.customer_email),NEW.created_at)
      ON CONFLICT(order_id,kind) DO UPDATE SET recipient=excluded.recipient,event_at=excluded.event_at,status='queued',next_attempt_at=now(),updated_at=now(),error=NULL
        WHERE cloud_ticket_emails.status IN('queued','cancelled');
    ELSE
      UPDATE cloud_ticket_emails SET status='cancelled',updated_at=now() WHERE order_id=NEW.id AND kind='received' AND status='queued';
    END IF;
  END IF;
  BEGIN
    IF NEW.customer_notes LIKE 'JNC_PAYMENT_V1:%' THEN payment:=substring(NEW.customer_notes from 16)::jsonb; END IF;
  EXCEPTION WHEN others THEN payment:=NULL; END;
  held:=coalesce(NEW.student_status,'none') IN('pending','rejected')
    OR ((coalesce(NEW.payment_method,payment->>'method','cash')<>'cash' OR NEW.service_options->>'Transaction Type'='schedule') AND NOT NEW.is_paid);
  IF held OR NEW.ticket_released_at IS NULL THEN RETURN NEW; END IF;
  FOREACH kind_value IN ARRAY ARRAY['ticket','ready'] LOOP
    IF kind_value='ticket' AND NEW.source<>'online' THEN CONTINUE; END IF;
    event_value:=CASE WHEN kind_value='ready' THEN NEW.completed_at ELSE NEW.ticket_released_at END;
    IF event_value IS NULL OR (kind_value='ready' AND NEW.status<>'completed') THEN CONTINUE; END IF;
    IF TG_OP='UPDATE' AND (
      (kind_value='ticket' AND OLD.ticket_released_at IS NOT DISTINCT FROM NEW.ticket_released_at AND OLD.is_paid=NEW.is_paid AND OLD.student_status IS NOT DISTINCT FROM NEW.student_status)
      OR (kind_value='ready' AND OLD.status='completed' AND OLD.completed_at IS NOT DISTINCT FROM NEW.completed_at)
    ) THEN CONTINUE; END IF;
    INSERT INTO cloud_ticket_emails(order_id,kind,recipient,event_at) VALUES(NEW.id,kind_value,btrim(NEW.customer_email),event_value)
    ON CONFLICT(order_id,kind) DO UPDATE SET status='queued',recipient=excluded.recipient,event_at=excluded.event_at,next_attempt_at=now(),updated_at=now(),error=NULL
      WHERE cloud_ticket_emails.status='cancelled';
  END LOOP;
  RETURN NEW;
END $$;

-- A ready-for-pickup print is still active. History begins after collection,
-- cancellation/failure, or the recorded uncollected-print disposal procedure.
CREATE OR REPLACE FUNCTION public.list_order_history(p_search text DEFAULT '',p_offset integer DEFAULT 0,p_limit integer DEFAULT 50)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT payload FROM (
    SELECT to_jsonb(o)||jsonb_build_object('history_origin','order') AS payload,o.created_at FROM public.orders o
    WHERE (o.status IN('collected','cancelled','failed') OR (o.status='completed' AND o.disposal_recorded_at IS NOT NULL))
      AND o.history_archived_at IS NULL AND (o.order_number ILIKE '%'||p_search||'%' OR o.id::text ILIKE '%'||p_search||'%')
    UNION ALL SELECT h.payload||jsonb_build_object('history_origin','imported'),(h.payload->>'created_at')::timestamptz
      FROM public.imported_order_history h WHERE h.archived_at IS NULL AND (h.order_number ILIKE '%'||p_search||'%' OR h.id::text ILIKE '%'||p_search||'%')
  ) records ORDER BY created_at DESC,payload->>'id' LIMIT least(501,greatest(1,p_limit)) OFFSET greatest(0,p_offset)
$$;
REVOKE ALL ON FUNCTION public.enqueue_cloud_ticket_email(),public.list_order_history(text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_order_history(text,integer,integer) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
