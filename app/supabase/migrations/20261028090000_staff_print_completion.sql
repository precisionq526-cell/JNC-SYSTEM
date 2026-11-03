-- Submission can succeed without access to Windows completion logs. Staff may
-- verify the physical output explicitly; this never fabricates a Windows event.
BEGIN;
CREATE OR REPLACE FUNCTION public.submit_order_print(p_request_id uuid,p_evidence jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.order_print_runs%ROWTYPE; o public.orders%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM public.order_print_runs WHERE id=p_request_id FOR UPDATE;
  SELECT * INTO STRICT o FROM public.orders WHERE id=r.order_id FOR UPDATE;
  IF o.status IN('completed','collected') OR r.accepted_at IS NOT NULL THEN RETURN; END IF;
  IF p_evidence->>'requestId' IS DISTINCT FROM r.id::text OR p_evidence->>'printerName' IS DISTINCT FROM r.printer_name
    OR p_evidence->>'state' IS DISTINCT FROM 'submitted' OR p_evidence->>'engine' IS DISTINCT FROM 'sumatra'
    OR p_evidence->>'exitCode' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'A successful PDF engine submission receipt is required'; END IF;
  IF public.sop_order_held(o) OR o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'This order is not eligible for printing'; END IF;
  IF r.evidence->>'state'='submitted' AND o.status='processing' THEN RETURN; END IF;
  UPDATE public.order_print_runs SET status='unknown',evidence=p_evidence,
    error='Sent to the printer. Windows completion is unavailable; inspect the output and use Print is done.' WHERE id=r.id;
  IF o.status IN('pending','queued') THEN
    UPDATE public.orders SET status='processing',confirmed_at=now(),started_at=coalesce(started_at,now()),processed_by=r.actor_id WHERE id=o.id;
    UPDATE public.queue_entries SET status='serving',called_at=coalesce(called_at,now()),served_at=coalesce(served_at,now()),position=NULL,
      wait_time_minutes=greatest(0,extract(epoch FROM(now()-coalesce(o.ticket_released_at,o.created_at)))/60),estimated_wait_minutes=0 WHERE order_id=o.id;
    INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata)
      VALUES('order_transition','order',o.id,r.actor_id,'admin',jsonb_build_object('from',o.status,'to','processing','source','pdf_engine_submission','printRunId',r.id));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.complete_print_order_by_staff(p_order_id uuid,p_actor_id uuid,p_confirmed boolean,p_note text DEFAULT '')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; operation text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Confirm that all pages, copies and finishing work are physically complete'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.status IN('completed','collected') THEN RETURN; END IF;
  IF o.status NOT IN('pending','queued','processing','finishing') OR public.sop_order_held(o) THEN RAISE EXCEPTION 'Resolve the order hold before recording completion'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.services WHERE id=o.service_id AND slug IN('printing','id-picture')) THEN RAISE EXCEPTION 'Use the service completion controls for this order'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM public.audit_log WHERE event_type='print_submitted' AND metadata->>'orderId'=o.id::text) THEN
    RAISE EXCEPTION 'Send this order to a printer before confirming the output';
  END IF;
  FOR operation IN SELECT btrim(value) FROM regexp_split_to_table(coalesce(o.service_options->>'Finishing','None'),',') value WHERE btrim(value) NOT IN('','None') LOOP
    INSERT INTO public.order_finishing_checks(order_id,operation,verified_by,verified_at) VALUES(o.id,operation,p_actor_id,now()) ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE public.orders SET status='completed',finishing_at=coalesce(finishing_at,now()),completed_at=now() WHERE id=o.id;
  UPDATE public.queue_entries SET status='served',finished_at=now(),position=NULL,estimated_wait_minutes=0 WHERE order_id=o.id;
  UPDATE public.print_job_assignments SET status='completed',completed_at=now() WHERE order_id=o.id;
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata)
    VALUES('order_transition','order',o.id,p_actor_id,'admin',jsonb_build_object('from',o.status,'to','completed',
      'source','staff_verified_output','confirmedAllFilesCopiesAndFinishing',true,'note',left(coalesce(p_note,''),500)));
  -- Preserve each run's original Windows evidence, including unknown/failure states.
END $$;
REVOKE ALL ON FUNCTION public.submit_order_print(uuid,jsonb),public.complete_print_order_by_staff(uuid,uuid,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_order_print(uuid,jsonb),public.complete_print_order_by_staff(uuid,uuid,boolean,text) TO service_role;
CREATE OR REPLACE FUNCTION public.print_workflow_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 3 $$;
NOTIFY pgrst,'reload schema';
COMMIT;
