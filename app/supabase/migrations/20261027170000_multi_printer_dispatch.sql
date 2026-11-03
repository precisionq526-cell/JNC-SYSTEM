-- Let printing use the server's physical printer queues in parallel while
-- keeping queue wait estimates tied to active staff slots.
BEGIN;

CREATE INDEX IF NOT EXISTS order_print_runs_active_printer
  ON public.order_print_runs(printer_name,order_id)
  WHERE status IN('submitting','accepted','printing','unknown');

-- A claimed order remains pending until Windows confirms acceptance. Skip that
-- reservation when selecting the next order so a slow first submission cannot
-- block other printers from starting the next eligible order.
CREATE OR REPLACE FUNCTION public.next_sop_order_atcp()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  WITH cfg AS(
    SELECT s.policy,q.atc_lookahead,q.page_penalty,q.max_wait_minutes
    FROM public.sop_settings s CROSS JOIN public.queue_settings q WHERE s.id=1 AND q.id=1
  ),
  jobs AS(
    SELECT o.id,coalesce(o.ticket_released_at,o.created_at) AS arrival,
      CASE WHEN o.service_options->>'Transaction Type'='schedule' THEN coalesce(nullif(o.service_options->>'Pickup At','')::timestamptz,
        CASE WHEN o.service_options->>'Pickup Date' ~ '^\d{4}-\d{2}-\d{2}$' AND o.service_options->>'Pickup Time' ~ '^\d{2}:\d{2}$'
          THEN ((o.service_options->>'Pickup Date')||'T'||(o.service_options->>'Pickup Time')||':00+08:00')::timestamptz END) ELSE NULL END AS due,
      greatest(0.1,o.estimated_duration_minutes) AS duration,
      greatest(0.1,o.estimated_duration_minutes-o.setup_duration_minutes) AS print_minutes
    FROM public.orders o
    WHERE o.status IN('pending','queued') AND NOT public.sop_order_held(o)
      AND NOT EXISTS(SELECT 1 FROM public.order_print_runs r WHERE r.order_id=o.id AND r.status IN('submitting','accepted','printing','unknown'))
  ),
  means AS(SELECT coalesce(avg(print_minutes) FILTER(WHERE due IS NOT NULL),5) AS average FROM jobs),
  scored AS(
    SELECT jobs.*,cfg.*,
      CASE WHEN cfg.policy->>'dispatchMode'='walkins-first' THEN CASE WHEN due IS NULL THEN 0 ELSE 1 END
        WHEN extract(epoch FROM(now()-arrival))/60>=cfg.max_wait_minutes THEN 0
        WHEN due IS NOT NULL AND extract(epoch FROM(due-now()))/60<=duration THEN 1
        WHEN due IS NULL THEN 2 ELSE 3 END AS lane,
      CASE WHEN due IS NULL THEN 0 ELSE 1/duration*exp(-greatest(0,extract(epoch FROM(due-now()))/60-duration)/(atc_lookahead*average))/(1+page_penalty*print_minutes/average) END AS score
    FROM jobs CROSS JOIN cfg CROSS JOIN means
  )
  SELECT id FROM scored ORDER BY lane,
    CASE WHEN (policy->>'dispatchMode'='walkins-first' AND due IS NULL) OR (policy->>'dispatchMode'<>'walkins-first' AND (lane=0 OR due IS NULL)) THEN extract(epoch FROM arrival) ELSE NULL END ASC,
    score DESC,arrival,id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.next_sop_order()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE base_id uuid; base_order public.orders%ROWTYPE; method text; scheduled boolean; selected uuid;
BEGIN
  base_id:=public.next_sop_order_atcp();
  IF base_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT base_order FROM public.orders WHERE id=base_id;
  scheduled:=public.order_pickup_at(base_order.service_options) IS NOT NULL;
  SELECT CASE WHEN scheduled THEN scheduled_algorithm ELSE walkin_algorithm END INTO method FROM public.queue_settings WHERE id=1;
  IF method='dispatch' THEN RETURN base_id; END IF;
  SELECT o.id INTO selected FROM public.orders o WHERE o.status IN('pending','queued') AND NOT public.sop_order_held(o)
    AND (public.order_pickup_at(o.service_options) IS NOT NULL)=scheduled
    AND NOT EXISTS(SELECT 1 FROM public.order_print_runs r WHERE r.order_id=o.id AND r.status IN('submitting','accepted','printing','unknown'))
  ORDER BY
    CASE WHEN method='id' THEN regexp_replace(o.order_number,'[0-9]+$','') END ASC,
    CASE WHEN method='id' THEN substring(o.order_number FROM '[0-9]+$')::numeric END ASC NULLS LAST,
    CASE WHEN method='fifo' THEN o.created_at END ASC,
    CASE WHEN method='lifo' THEN o.created_at END DESC,
    CASE WHEN method='edd' THEN public.order_pickup_at(o.service_options) END ASC NULLS LAST,
    CASE WHEN method='ldd' THEN public.order_pickup_at(o.service_options) END DESC NULLS LAST,
    CASE WHEN method='spt' THEN o.estimated_duration_minutes END ASC NULLS LAST,
    CASE WHEN method='lpt' THEN o.estimated_duration_minutes END DESC NULLS LAST,
    CASE WHEN method='cpm' THEN public.workflow_critical_minutes(o.service_options->'Workflow tasks') END DESC,
    o.created_at,o.id LIMIT 1;
  RETURN selected;
END $$;

-- Replace the two-slot staff limit with the number of ready physical printer
-- queues. A zero staff setting still pauses new work; staff-based ETA math is unchanged.
DROP FUNCTION IF EXISTS public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid);
CREATE OR REPLACE FUNCTION public.claim_order_print(
  p_request_id uuid,p_order_id uuid,p_file_id uuid,p_printer text,p_run_key text,p_actor_id uuid,
  p_side text DEFAULT 'all',p_manual_copy integer DEFAULT 1,p_reprint_of uuid DEFAULT NULL,p_printer_capacity integer DEFAULT 1
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; staff_slots integer; capacity integer; occupied integer;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_printer_capacity<1 THEN RAISE EXCEPTION 'No ready physical printer capacity is available'; END IF;
  SELECT active_servers INTO STRICT staff_slots FROM public.queue_settings WHERE id=1 FOR UPDATE;
  IF staff_slots=0 THEN RAISE EXCEPTION 'The queue is paused. Enable at least one active processing staff slot'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF public.sop_order_held(o) THEN RAISE EXCEPTION 'Verify required payment and student checks before printing'; END IF;
  IF o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'This order is not in a printable stage'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE id=p_file_id AND order_id=p_order_id) THEN RAISE EXCEPTION 'File does not belong to this order'; END IF;
  IF length(p_printer) NOT BETWEEN 1 AND 256 OR length(p_run_key)<>64 THEN RAISE EXCEPTION 'Invalid print destination'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_request_id) THEN RAISE EXCEPTION 'This request is already claimed; check its saved receipt'; END IF;
  IF p_reprint_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_reprint_of AND order_id=p_order_id AND file_id=p_file_id AND status IN('completed','failed','cancelled','unknown')) THEN
    RAISE EXCEPTION 'Resolve the previous Windows job before preparing a reprint';
  END IF;
  SELECT count(DISTINCT r.printer_name) INTO occupied FROM public.order_print_runs r
    JOIN public.orders active_order ON active_order.id=r.order_id
    JOIN public.services s ON s.id=active_order.service_id
    WHERE r.status IN('submitting','accepted','printing','unknown') AND active_order.status IN('pending','queued','processing','finishing')
      AND s.slug IN('printing','id-picture');
  IF occupied>=p_printer_capacity AND NOT EXISTS(
    SELECT 1 FROM public.order_print_runs r WHERE r.printer_name=p_printer AND r.status IN('submitting','accepted','printing','unknown')
  ) THEN RAISE EXCEPTION 'All ready printer slots are occupied. Choose a busy printer to queue this job or wait for another printer'; END IF;
  IF o.status IN('pending','queued') AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=o.id AND status IN('submitting','accepted','printing','unknown'))
    AND p_order_id IS DISTINCT FROM public.next_sop_order() THEN RAISE EXCEPTION 'Confirm the first eligible order in the dispatch queue'; END IF;
  INSERT INTO public.order_print_runs(id,order_id,file_id,run_key,printer_name,actor_id,side,manual_copy,reprint_of)
    VALUES(p_request_id,p_order_id,p_file_id,p_run_key,p_printer,p_actor_id,p_side,p_manual_copy,p_reprint_of);
END $$;

REVOKE ALL ON FUNCTION public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid,integer) TO service_role;
CREATE OR REPLACE FUNCTION public.print_workflow_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 2 $$;
NOTIFY pgrst,'reload schema';
COMMIT;
