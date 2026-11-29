-- Queue formulas for newly accepted requests. Existing orders and saved hours are retained.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.commit_order_submission_before_qms_formulas(uuid,uuid,jsonb,jsonb)') IS NULL THEN
    ALTER FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb)
      RENAME TO commit_order_submission_before_qms_formulas;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.commit_order_submission_before_qms_formulas(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.commit_order_submission(p_submission_key uuid,p_order_id uuid,p_meta jsonb,p_files jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  options jsonb := coalesce(p_meta->'serviceOptions','{}');
  pages jsonb := p_meta->'pricingQuote'->'pages';
  pickup timestamptz;
  local_day date := (now() AT TIME ZONE 'Asia/Manila')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_submission_key::text,0));
  -- Offline orders were checked when accepted locally. Existing submissions
  -- retain their original terms, including an already accepted same-day pickup.
  IF p_meta->>'offlineSubmittedAt' IS NULL AND NOT EXISTS (SELECT 1 FROM public.orders WHERE submission_key=p_submission_key) THEN
    IF options->>'Transaction Type'='schedule' THEN
      pickup := public.order_pickup_at(options);
      IF pickup IS NULL OR (pickup AT TIME ZONE 'Asia/Manila')::date <= local_day THEN
        RAISE EXCEPTION 'Choose a pickup date starting tomorrow (Asia/Manila)';
      END IF;
    ELSIF jsonb_typeof(pages)='array' AND jsonb_array_length(pages)>30 THEN
      RAISE EXCEPTION 'Walk-in orders are limited to 30 selected pages. Choose Scheduled order';
    END IF;
  END IF;
  RETURN public.commit_order_submission_before_qms_formulas(p_submission_key,p_order_id,p_meta,p_files);
END $$;

CREATE OR REPLACE FUNCTION public.next_sop_order()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  WITH waiting AS (
    SELECT o.id,o.created_at,o.order_number,public.order_pickup_at(o.service_options) AS deadline,
      greatest(0.1,coalesce(o.estimated_duration_minutes,0)) AS duration,
      greatest(0.1,coalesce(o.estimated_duration_minutes,0)-coalesce(o.setup_duration_minutes,0)) AS print_minutes
    FROM public.orders o WHERE o.status IN('pending','queued') AND NOT public.sop_order_held(o)
  ), config AS (
    SELECT coalesce(nullif(q.scheduled_algorithm,'id'),'dispatch') AS method,q.atc_lookahead,q.page_penalty,
      (SELECT avg(print_minutes) FROM waiting WHERE deadline IS NOT NULL) AS mean_print
    FROM public.queue_settings q WHERE q.id=1
  )
  SELECT w.id FROM waiting w CROSS JOIN config c
  ORDER BY (w.deadline IS NOT NULL),
    CASE WHEN w.deadline IS NULL THEN w.created_at END,
    CASE WHEN w.deadline IS NOT NULL AND c.method='dispatch' THEN
      exp(-greatest(0,extract(epoch FROM (w.deadline-now()))/60-w.duration)/(c.atc_lookahead*c.mean_print))
      * power(1+w.print_minutes/c.mean_print,-c.page_penalty)/w.duration END DESC NULLS LAST,
    CASE WHEN w.deadline IS NOT NULL AND c.method='lifo' THEN w.created_at END DESC NULLS LAST,
    CASE WHEN c.method='edd' THEN w.deadline END ASC NULLS LAST,
    CASE WHEN c.method='ldd' THEN w.deadline END DESC NULLS LAST,
    CASE WHEN w.deadline IS NOT NULL AND c.method='spt' THEN w.duration END ASC NULLS LAST,
    CASE WHEN w.deadline IS NOT NULL AND c.method='lpt' THEN w.duration END DESC NULLS LAST,
    CASE WHEN c.method='cpm' THEN extract(epoch FROM (w.deadline-now()))/60-w.duration END ASC NULLS LAST,
    w.created_at,w.id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.save_queue_algorithm(p_lane text,p_algorithm text,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_lane IS DISTINCT FROM 'schedule' OR coalesce(p_algorithm,'') NOT IN('dispatch','fifo','lifo','edd','ldd','spt','lpt','cpm') THEN
    RAISE EXCEPTION 'Walk-ins always use FIFO. Choose a scheduled queue method';
  END IF;
  UPDATE public.queue_settings SET scheduled_algorithm=p_algorithm,updated_at=now() WHERE id=1;
  INSERT INTO public.audit_log(event_type,entity_type,actor_id,actor_role,metadata)
    VALUES('queue_algorithm_changed','queue_settings',p_actor_id,'admin',jsonb_build_object('lane',p_lane,'algorithm',p_algorithm));
END $$;

REVOKE ALL ON FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb),public.next_sop_order(),public.save_queue_algorithm(text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb),public.next_sop_order(),public.save_queue_algorithm(text,text,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
