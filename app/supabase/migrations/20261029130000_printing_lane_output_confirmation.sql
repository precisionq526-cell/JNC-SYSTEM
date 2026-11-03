-- A Windows spooler completion is not proof that the physical output is ready.
-- Show submission immediately in production and require staff output approval.
BEGIN;
CREATE OR REPLACE FUNCTION public.begin_order_print(p_request_id uuid,p_actor_id uuid,p_server_name text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.order_print_runs%ROWTYPE; o public.orders%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  SELECT * INTO STRICT r FROM public.order_print_runs WHERE id=p_request_id FOR UPDATE;
  IF r.actor_id IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'The print request belongs to another administrator'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=r.order_id FOR UPDATE;
  IF public.sop_order_held(o) OR o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'This order is not eligible for printing'; END IF;
  IF r.accepted_at IS NOT NULL OR r.evidence ? 'submissionStartedAt' THEN RETURN; END IF;
  IF r.status<>'submitting' THEN RAISE EXCEPTION 'Review the previous print attempt before submitting'; END IF;
  UPDATE public.order_print_runs SET evidence=coalesce(evidence,'{}'::jsonb)||jsonb_strip_nulls(jsonb_build_object(
    'state','submitting','requestId',r.id,'printerName',r.printer_name,'serverName',left(p_server_name,256),'submissionStartedAt',now())) WHERE id=r.id;
  IF o.status IN('pending','queued') THEN
    UPDATE public.orders SET status='processing',confirmed_at=coalesce(confirmed_at,now()),started_at=coalesce(started_at,now()),processed_by=p_actor_id WHERE id=o.id;
    UPDATE public.queue_entries SET status='serving',called_at=coalesce(called_at,now()),served_at=coalesce(served_at,now()),position=NULL,estimated_wait_minutes=0,
      wait_time_minutes=greatest(0,extract(epoch FROM(now()-coalesce(o.ticket_released_at,o.created_at)))/60) WHERE order_id=o.id;
    INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('order_transition','order',o.id,p_actor_id,'admin',
      jsonb_build_object('from',o.status,'to','processing','source','print_submission_started','printRunId',r.id));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.reconcile_order_print(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; missing boolean;
BEGIN
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.status NOT IN('processing','finishing') OR public.sop_order_held(o) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE order_id=o.id) THEN RETURN; END IF;
  SELECT EXISTS(SELECT 1 FROM public.order_files f WHERE f.order_id=o.id AND NOT EXISTS(
    SELECT 1 FROM public.order_print_runs r WHERE r.file_id=f.id AND r.order_id=o.id AND r.status='completed' AND r.side='all'
    AND NOT EXISTS(SELECT 1 FROM public.order_print_runs newer WHERE newer.reprint_of=r.id))) INTO missing;
  IF missing OR EXISTS(SELECT 1 FROM public.order_print_runs r WHERE r.order_id=o.id AND r.status<>'completed'
    AND NOT EXISTS(SELECT 1 FROM public.order_print_runs newer WHERE newer.reprint_of=r.id)) THEN RETURN; END IF;
  IF o.status='processing' THEN
    UPDATE public.orders SET status='finishing',finishing_at=coalesce(finishing_at,now()) WHERE id=o.id;
    INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_role,metadata) VALUES('order_transition','order',o.id,'system',
      '{"from":"processing","to":"finishing","source":"windows_queue_finished_awaiting_output_check"}');
  END IF;
  -- Keep the order in the Printing / finishing lane. Only the explicit
  -- complete_print_order_by_staff operation records inspected physical output.
END $$;

CREATE OR REPLACE FUNCTION public.reopen_order_print_for_check(p_order_id uuid,p_actor_id uuid,p_confirmed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Confirm that the physical output is still unfinished'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.status IN('processing','finishing') THEN RETURN; END IF;
  IF o.status<>'completed' OR o.collected_at IS NOT NULL OR o.disposal_recorded_at IS NOT NULL THEN RAISE EXCEPTION 'Only an uncollected completed print can return to the Printing lane'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=o.id) THEN RAISE EXCEPTION 'No print run exists for this order'; END IF;
  UPDATE public.orders SET status='processing',completed_at=NULL WHERE id=o.id;
  UPDATE public.queue_entries SET status='serving',finished_at=NULL,position=NULL,estimated_wait_minutes=0 WHERE order_id=o.id;
  UPDATE public.print_job_assignments SET status='processing',completed_at=NULL WHERE order_id=o.id AND status='completed';
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('order_transition','order',o.id,p_actor_id,'admin',
    jsonb_build_object('from','completed','to','processing','source','staff_reported_unfinished_output','previousCompletedAt',o.completed_at));
END $$;
REVOKE ALL ON FUNCTION public.begin_order_print(uuid,uuid,text),public.reconcile_order_print(uuid),public.reopen_order_print_for_check(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_order_print(uuid,uuid,text),public.reconcile_order_print(uuid),public.reopen_order_print_for_check(uuid,uuid,boolean) TO service_role;
CREATE OR REPLACE FUNCTION public.print_workflow_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 6 $$;
NOTIFY pgrst,'reload schema';
COMMIT;
