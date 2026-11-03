-- Additive workflow upgrade. Existing orders, payments, tickets and files are retained.
BEGIN;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS history_archived_at timestamptz;
ALTER TABLE public.queue_settings ADD COLUMN IF NOT EXISTS walkin_algorithm text NOT NULL DEFAULT 'dispatch' CHECK(walkin_algorithm IN('dispatch','id','fifo','lifo','edd','ldd','spt','lpt','cpm'));
ALTER TABLE public.queue_settings ADD COLUMN IF NOT EXISTS scheduled_algorithm text NOT NULL DEFAULT 'dispatch' CHECK(scheduled_algorithm IN('dispatch','id','fifo','lifo','edd','ldd','spt','lpt','cpm'));
CREATE INDEX IF NOT EXISTS orders_history_lookup ON public.orders(status,created_at DESC) WHERE history_archived_at IS NULL;
CREATE INDEX IF NOT EXISTS orders_service_options_lookup ON public.orders USING gin(service_options jsonb_path_ops);
CREATE TABLE IF NOT EXISTS public.order_print_runs (
  id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES public.orders(id), file_id uuid NOT NULL REFERENCES public.order_files(id),
  run_key text NOT NULL UNIQUE, printer_name text NOT NULL, actor_id uuid NOT NULL REFERENCES public.profiles(id),
  reprint_of uuid REFERENCES public.order_print_runs(id), side text NOT NULL DEFAULT 'all' CHECK(side IN('all','front','back')),
  manual_copy integer NOT NULL DEFAULT 1 CHECK(manual_copy>0),
  status text NOT NULL DEFAULT 'submitting' CHECK(status IN('submitting','accepted','printing','completed','failed','cancelled','unknown')),
  evidence jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, completed_at timestamptz, error text
);
CREATE INDEX IF NOT EXISTS order_print_runs_pending ON public.order_print_runs(status,created_at);
CREATE TABLE IF NOT EXISTS public.order_finishing_checks (
  order_id uuid NOT NULL REFERENCES public.orders(id), operation text NOT NULL, verified_by uuid NOT NULL REFERENCES public.profiles(id),
  verified_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(order_id,operation)
);
CREATE TABLE IF NOT EXISTS public.imported_order_history (
  id uuid PRIMARY KEY, order_number text NOT NULL UNIQUE, payload jsonb NOT NULL, imported_by uuid NOT NULL REFERENCES public.profiles(id),
  imported_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS imported_history_number_unique ON public.imported_order_history(lower(order_number));
ALTER TABLE public.order_print_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_finishing_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imported_order_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_print_runs,public.order_finishing_checks,public.imported_order_history FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.order_print_runs,public.order_finishing_checks,public.imported_order_history TO service_role;

-- Preserve the existing quote/payment implementation; pass layout through its strict legacy validator.
DO $$ BEGIN
  IF to_regprocedure('public.commit_order_submission_v3(uuid,uuid,jsonb,jsonb)') IS NULL THEN
    ALTER FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb) RENAME TO commit_order_submission_v3;
  END IF;
  IF to_regprocedure('public.transition_queue_order_v3(uuid,text,uuid)') IS NULL THEN
    ALTER FUNCTION public.transition_queue_order(uuid,text,uuid) RENAME TO transition_queue_order_v3;
  END IF;
  IF to_regprocedure('public.next_sop_order_atcp()') IS NULL THEN
    ALTER FUNCTION public.next_sop_order() RENAME TO next_sop_order_atcp;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.commit_order_submission_v3(uuid,uuid,jsonb,jsonb),public.transition_queue_order_v3(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.next_sop_order_atcp() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.workflow_critical_minutes(p_tasks jsonb)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE task jsonb; dependency jsonb; done jsonb:='{}'; longest numeric:=0; duration numeric; dependency_end numeric; progressed boolean; task_count integer;
BEGIN
  IF jsonb_typeof(p_tasks)='string' THEN p_tasks:=(p_tasks#>>'{}')::jsonb; END IF;
  IF coalesce(jsonb_typeof(p_tasks),'')<>'array' OR jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'CPM requires saved workflow tasks and dependencies'; END IF;
  task_count:=jsonb_array_length(p_tasks);
  IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_tasks))<>task_count THEN RAISE EXCEPTION 'CPM task IDs must be unique'; END IF;
  FOR task IN SELECT * FROM jsonb_array_elements(p_tasks) LOOP
    IF coalesce(length(task->>'id'),0) NOT BETWEEN 1 AND 100 OR coalesce(jsonb_typeof(task->'minutes'),'')<>'number'
      OR (task->>'minutes')::numeric<=0 OR (task->>'minutes')::numeric>10080 OR coalesce(jsonb_typeof(task->'dependsOn'),'')<>'array' THEN RAISE EXCEPTION 'Invalid CPM task or duration'; END IF;
    FOR dependency IN SELECT * FROM jsonb_array_elements(task->'dependsOn') LOOP
      IF jsonb_typeof(dependency)<>'string' OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_tasks) t WHERE t->>'id'=dependency#>>'{}') THEN RAISE EXCEPTION 'A CPM dependency is missing'; END IF;
    END LOOP;
  END LOOP;
  WHILE (SELECT count(*) FROM jsonb_object_keys(done))<task_count LOOP
    progressed:=false;
    FOR task IN SELECT * FROM jsonb_array_elements(p_tasks) LOOP
      IF done ? (task->>'id') THEN CONTINUE; END IF;
      IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(task->'dependsOn') d WHERE NOT done ? d) THEN CONTINUE; END IF;
      SELECT coalesce(max((done->>d)::numeric),0) INTO dependency_end FROM jsonb_array_elements_text(task->'dependsOn') d;
      duration:=(task->>'minutes')::numeric+dependency_end;
      done:=jsonb_set(done,ARRAY[task->>'id'],to_jsonb(duration));longest:=greatest(longest,duration);progressed:=true;
    END LOOP;
    IF NOT progressed THEN RAISE EXCEPTION 'CPM dependencies contain a cycle'; END IF;
  END LOOP;
  RETURN longest;
END $$;

CREATE OR REPLACE FUNCTION public.order_pickup_at(p_options jsonb)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path=public AS $$
  SELECT CASE WHEN p_options->>'Transaction Type'='schedule' THEN coalesce(nullif(p_options->>'Pickup At','')::timestamptz,
    CASE WHEN p_options->>'Pickup Date' ~ '^\d{4}-\d{2}-\d{2}$' AND p_options->>'Pickup Time' ~ '^\d{2}:\d{2}$' THEN ((p_options->>'Pickup Date')||'T'||(p_options->>'Pickup Time')||':00+08:00')::timestamptz END) ELSE NULL END
$$;

CREATE OR REPLACE FUNCTION public.next_sop_order() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE base_id uuid; base_order public.orders%ROWTYPE; method text; scheduled boolean; selected uuid;
BEGIN
  base_id:=public.next_sop_order_atcp();
  IF base_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT base_order FROM public.orders WHERE id=base_id;
  scheduled:=public.order_pickup_at(base_order.service_options) IS NOT NULL;
  SELECT CASE WHEN scheduled THEN scheduled_algorithm ELSE walkin_algorithm END INTO method FROM public.queue_settings WHERE id=1;
  IF method='dispatch' THEN RETURN base_id; END IF;
  -- Keep the existing dispatch policy's lane selection; apply the chosen algorithm within that lane.
  SELECT o.id INTO selected FROM public.orders o WHERE o.status IN('pending','queued') AND NOT public.sop_order_held(o)
    AND (public.order_pickup_at(o.service_options) IS NOT NULL)=scheduled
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

CREATE OR REPLACE FUNCTION public.save_queue_algorithm(p_lane text,p_algorithm text,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE job record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_lane NOT IN('walk-in','schedule') OR p_algorithm NOT IN('dispatch','id','fifo','lifo','edd','ldd','spt','lpt','cpm') THEN RAISE EXCEPTION 'Choose a valid queue algorithm'; END IF;
  PERFORM 1 FROM public.queue_settings WHERE id=1 FOR UPDATE;
  IF p_algorithm='cpm' THEN
    FOR job IN SELECT service_options FROM public.orders o WHERE status IN('pending','queued') AND NOT public.sop_order_held(o) AND (public.order_pickup_at(service_options) IS NOT NULL)=(p_lane='schedule') LOOP
      PERFORM public.workflow_critical_minutes(job.service_options->'Workflow tasks');
    END LOOP;
  END IF;
  IF p_lane='walk-in' THEN UPDATE public.queue_settings SET walkin_algorithm=p_algorithm,updated_at=now() WHERE id=1;
  ELSE UPDATE public.queue_settings SET scheduled_algorithm=p_algorithm,updated_at=now() WHERE id=1; END IF;
  INSERT INTO public.audit_log(event_type,entity_type,actor_id,actor_role,metadata) VALUES('queue_algorithm_changed','queue_settings',p_actor_id,'admin',jsonb_build_object('lane',p_lane,'algorithm',p_algorithm));
END $$;
REVOKE ALL ON FUNCTION public.workflow_critical_minutes(jsonb),public.order_pickup_at(jsonb),public.next_sop_order(),public.save_queue_algorithm(text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_critical_minutes(jsonb),public.order_pickup_at(jsonb),public.next_sop_order(),public.save_queue_algorithm(text,text,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.commit_order_submission(p_submission_key uuid,p_order_id uuid,p_meta jsonb,p_files jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; layout text; original_options jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_submission_key::text,0));
  original_options:=coalesce(p_meta->'serviceOptions','{}'); layout:=original_options->>'Page layout';
  IF layout IS NOT NULL AND (length(layout)>12000 OR jsonb_typeof(layout::jsonb)<>'object') THEN RAISE EXCEPTION 'Invalid page layout'; END IF;
  -- A retry must never replace already accepted customer settings.
  IF EXISTS(SELECT 1 FROM public.orders WHERE submission_key=p_submission_key) THEN
    RETURN public.commit_order_submission_v3(p_submission_key,p_order_id,jsonb_set(p_meta,'{serviceOptions}',original_options-'Page layout'),p_files);
  END IF;
  IF EXISTS(SELECT 1 FROM public.imported_order_history WHERE id=p_order_id) THEN RAISE EXCEPTION 'This Order ID is reserved by imported history'; END IF;
  IF lower(coalesce(original_options->>'Back to back','no')) IN('yes','true') THEN RAISE EXCEPTION 'Back-to-Back printing is no longer offered for new orders. Refresh the print options'; END IF;
  result:=public.commit_order_submission_v3(p_submission_key,p_order_id,jsonb_set(p_meta,'{serviceOptions}',original_options-'Page layout'),p_files);
  UPDATE public.orders SET service_options=original_options WHERE id=p_order_id;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.transition_queue_order(p_order_id uuid,p_status text,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM 1 FROM public.queue_settings WHERE id=1 FOR UPDATE;
  PERFORM 1 FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF p_status IN('processing','finishing','completed') AND EXISTS(SELECT 1 FROM public.orders o JOIN public.services s ON s.id=o.service_id WHERE o.id=p_order_id AND s.slug IN('printing','id-picture')) THEN RAISE EXCEPTION 'Use Confirm Print and verified printer/finishing events. Production stages cannot be changed manually'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=p_order_id AND status IN('submitting','accepted','printing','unknown')) AND p_status IN('cancelled','failed','pending','queued') THEN
    RAISE EXCEPTION 'Resolve the active Windows print job before changing this order';
  END IF;
  PERFORM public.transition_queue_order_v3(p_order_id,p_status,p_actor_id);
END $$;

CREATE OR REPLACE FUNCTION public.claim_order_print(p_request_id uuid,p_order_id uuid,p_file_id uuid,p_printer text,p_run_key text,p_actor_id uuid,p_side text DEFAULT 'all',p_manual_copy integer DEFAULT 1,p_reprint_of uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; capacity integer; occupied integer;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  SELECT active_servers INTO STRICT capacity FROM public.queue_settings WHERE id=1 FOR UPDATE;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF public.sop_order_held(o) THEN RAISE EXCEPTION 'Verify required payment and student checks before printing'; END IF;
  IF o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'This order is not in a printable stage'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE id=p_file_id AND order_id=p_order_id) THEN RAISE EXCEPTION 'File does not belong to this order'; END IF;
  IF length(p_printer) NOT BETWEEN 1 AND 256 OR length(p_run_key)<>64 THEN RAISE EXCEPTION 'Invalid print destination'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_request_id) THEN RAISE EXCEPTION 'This request is already claimed; check its saved receipt'; END IF;
  IF p_reprint_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_reprint_of AND order_id=p_order_id AND file_id=p_file_id AND status IN('completed','failed','cancelled','unknown')) THEN
    RAISE EXCEPTION 'Resolve the previous Windows job before preparing a reprint';
  END IF;
  IF o.status IN('pending','queued') AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=p_order_id AND status IN('submitting','accepted','printing','unknown')) THEN
    SELECT count(*) INTO occupied FROM public.orders x WHERE x.status IN('processing','finishing') OR x.status IN('pending','queued') AND EXISTS(SELECT 1 FROM public.order_print_runs r WHERE r.order_id=x.id AND r.status IN('submitting','accepted','printing','unknown'));
    IF occupied>=capacity THEN RAISE EXCEPTION 'All active staff slots are occupied'; END IF;
    IF p_order_id IS DISTINCT FROM public.next_sop_order() THEN RAISE EXCEPTION 'Confirm the first eligible order in the dispatch queue'; END IF;
  END IF;
  INSERT INTO public.order_print_runs(id,order_id,file_id,run_key,printer_name,actor_id,side,manual_copy,reprint_of)
    VALUES(p_request_id,p_order_id,p_file_id,p_run_key,p_printer,p_actor_id,p_side,p_manual_copy,p_reprint_of);
END $$;

-- Only an explicit staff recovery/reprint adopts an older receipt. It remains unverified.
CREATE OR REPLACE FUNCTION public.adopt_legacy_print(p_request_id uuid,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE saved public.audit_log%ROWTYPE; meta jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_request_id) THEN RETURN; END IF;
  SELECT * INTO STRICT saved FROM public.audit_log WHERE id=p_request_id AND event_type='print_submitted';meta:=saved.metadata;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE id=(meta->>'fileId')::uuid AND order_id=(meta->>'orderId')::uuid)
    OR coalesce(length(meta->>'printerName'),0) NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'Legacy print receipt cannot be linked to its saved order file'; END IF;
  INSERT INTO public.order_print_runs(id,order_id,file_id,run_key,printer_name,actor_id,side,manual_copy,status,created_at,error)
  VALUES(p_request_id,(meta->>'orderId')::uuid,(meta->>'fileId')::uuid,encode(sha256(convert_to('legacy:'||p_request_id::text,'UTF8')),'hex'),meta->>'printerName',p_actor_id,
    coalesce(meta->>'side','all'),coalesce((meta->>'manualCopy')::integer,1),'unknown',saved.created_at,'Legacy submission has no verified completion evidence') ON CONFLICT DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION public.accept_order_print(p_request_id uuid,p_evidence jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.order_print_runs%ROWTYPE; o public.orders%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM public.order_print_runs WHERE id=p_request_id FOR UPDATE;
  IF r.accepted_at IS NOT NULL THEN RETURN; END IF;
  IF r.status NOT IN('submitting','unknown','failed') OR p_evidence->>'requestId' IS DISTINCT FROM r.id::text OR p_evidence->>'printerName' IS DISTINCT FROM r.printer_name
    OR coalesce((p_evidence->>'jobId')::integer,0)<1 OR coalesce(p_evidence->>'state','') NOT IN('accepted','printing','completed') THEN RAISE EXCEPTION 'Windows print acceptance evidence is required'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=r.order_id FOR UPDATE;
  IF public.sop_order_held(o) THEN RAISE EXCEPTION 'Order verification changed after submission. Resolve its hold without resending the Windows job'; END IF;
  IF o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'Order changed while submitting. Review the actual Windows job'; END IF;
  UPDATE public.order_print_runs SET status='accepted',accepted_at=now(),evidence=p_evidence WHERE id=r.id;
  IF o.status IN('pending','queued') THEN
    UPDATE public.orders SET status='processing',confirmed_at=now(),started_at=coalesce(started_at,now()),processed_by=r.actor_id WHERE id=o.id;
    UPDATE public.queue_entries SET status='serving',wait_time_minutes=greatest(0,extract(epoch FROM(now()-coalesce(o.ticket_released_at,o.created_at)))/60) WHERE order_id=o.id;
    INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('order_transition','order',o.id,r.actor_id,'admin',jsonb_build_object('from',o.status,'to','processing','printRunId',r.id));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.reconcile_order_print(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; missing boolean; required_operation text;
BEGIN
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.status NOT IN('processing','finishing') OR public.sop_order_held(o) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE order_id=o.id) THEN RETURN; END IF;
  -- Every file needs an entire successful run. Legacy manual duplex is held for review.
  SELECT EXISTS(SELECT 1 FROM public.order_files f WHERE f.order_id=o.id AND NOT EXISTS(
    SELECT 1 FROM public.order_print_runs r WHERE r.file_id=f.id AND r.order_id=o.id AND r.status='completed' AND r.side='all'
    AND NOT EXISTS(SELECT 1 FROM public.order_print_runs newer WHERE newer.reprint_of=r.id))) INTO missing;
  IF missing OR EXISTS(SELECT 1 FROM public.order_print_runs r WHERE r.order_id=o.id AND r.status<>'completed'
    AND NOT EXISTS(SELECT 1 FROM public.order_print_runs newer WHERE newer.reprint_of=r.id)) THEN RETURN; END IF;
  IF o.status='processing' THEN
    UPDATE public.orders SET status='finishing',finishing_at=now() WHERE id=o.id;
    INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_role,metadata) VALUES('order_transition','order',o.id,'system','{"from":"processing","to":"finishing","source":"verified_print_runs"}');
  END IF;
  FOR required_operation IN SELECT btrim(value) FROM regexp_split_to_table(coalesce(o.service_options->>'Finishing','None'),',') value WHERE btrim(value) NOT IN('','None') LOOP
    IF NOT EXISTS(SELECT 1 FROM public.order_finishing_checks c WHERE c.order_id=o.id AND c.operation=required_operation) THEN RETURN; END IF;
  END LOOP;
  UPDATE public.orders SET status='completed',completed_at=now() WHERE id=o.id;
  UPDATE public.queue_entries SET status='served' WHERE order_id=o.id;
  UPDATE public.print_job_assignments SET status='completed',completed_at=now() WHERE order_id=o.id;
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_role,metadata) VALUES('order_transition','order',o.id,'system','{"from":"finishing","to":"completed","source":"verified_print_runs_and_finishing"}');
END $$;

CREATE OR REPLACE FUNCTION public.observe_order_print(p_request_id uuid,p_state text,p_evidence jsonb,p_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.order_print_runs%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM public.order_print_runs WHERE id=p_request_id FOR UPDATE;
  IF r.status='completed' THEN RETURN; END IF;
  IF p_state NOT IN('printing','completed','failed','cancelled','unknown') THEN RAISE EXCEPTION 'Invalid print observation'; END IF;
  IF p_state<>'unknown' AND (p_evidence->>'requestId' IS DISTINCT FROM r.id::text OR p_evidence->>'printerName' IS DISTINCT FROM r.printer_name OR coalesce((p_evidence->>'jobId')::integer,0)<1) THEN RAISE EXCEPTION 'Print observation does not match the request'; END IF;
  IF p_state='completed' AND (r.accepted_at IS NULL OR coalesce(p_evidence->>'completionSource','') NOT IN('windows-event-307','windows-job-completed')) THEN RAISE EXCEPTION 'Positive Windows completion evidence is required'; END IF;
  IF r.accepted_at IS NOT NULL AND p_state<>'unknown' AND p_evidence->>'jobId' IS DISTINCT FROM r.evidence->>'jobId' THEN RAISE EXCEPTION 'Windows job ID changed for this print request'; END IF;
  UPDATE public.order_print_runs SET status=p_state,evidence=p_evidence,error=left(p_error,2000),completed_at=CASE WHEN p_state='completed' THEN now() ELSE NULL END WHERE id=r.id;
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_role,metadata) VALUES('print_'||p_state,'order',r.order_id,'system',jsonb_build_object('requestId',r.id,'evidence',p_evidence,'error',p_error));
  PERFORM public.reconcile_order_print(r.order_id);
END $$;

CREATE OR REPLACE FUNCTION public.verify_order_finishing(p_order_id uuid,p_operation text,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.status<>'finishing' OR NOT EXISTS(SELECT 1 FROM regexp_split_to_table(coalesce(o.service_options->>'Finishing',''),',') value WHERE btrim(value)=p_operation AND btrim(value) NOT IN('','None')) THEN RAISE EXCEPTION 'This finishing operation is not awaiting verification'; END IF;
  INSERT INTO public.order_finishing_checks VALUES(o.id,p_operation,p_actor_id,now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('finishing_verified','order',o.id,p_actor_id,'admin',jsonb_build_object('operation',p_operation));
  PERFORM public.reconcile_order_print(o.id);
END $$;

CREATE OR REPLACE FUNCTION public.manage_order_history(p_action text,p_actor_id uuid,p_id uuid DEFAULT NULL,p_payload jsonb DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; item jsonb; affected integer:=0; before_value jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_action='import' THEN
    IF jsonb_typeof(p_payload)<>'array' OR jsonb_array_length(p_payload) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Import 1 to 500 historical records'; END IF;
    FOR item IN SELECT * FROM jsonb_array_elements(p_payload) LOOP
      IF item->>'status' IS NULL OR item->>'status' NOT IN('completed','collected','cancelled','failed') OR coalesce(length(item->>'order_number'),0) NOT BETWEEN 1 AND 100
        OR (item->>'id')::uuid IS NULL OR (item->>'created_at')::timestamptz IS NULL OR jsonb_typeof(item->'service_options')<>'object'
        OR item->>'total_price' IS NULL OR (item->>'total_price')::numeric<0 OR item->>'source' IS NULL OR item->>'source' NOT IN('online','kiosk') THEN RAISE EXCEPTION 'Invalid historical record'; END IF;
      IF item->>'status' IN('completed','collected') AND (item->>'completed_at')::timestamptz IS NULL THEN RAISE EXCEPTION 'Completed history needs its completion timestamp'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(item->>'id',0));
      PERFORM pg_advisory_xact_lock(hashtextextended(lower(item->>'order_number'),1));
      IF EXISTS(SELECT 1 FROM public.orders WHERE id=(item->>'id')::uuid OR lower(order_number)=lower(item->>'order_number')) THEN RAISE EXCEPTION 'Order ID or number already exists: %',item->>'order_number'; END IF;
      INSERT INTO public.imported_order_history(id,order_number,payload,imported_by) VALUES((item->>'id')::uuid,item->>'order_number',item,p_actor_id);
      -- Reserve imported canonical numbers so a future live ticket cannot duplicate them.
      IF item->>'order_number' ~ '^ORD-[0-9]{8}-[0-9]{1,9}$' THEN
        INSERT INTO public.daily_ticket_counters(ticket_date,last_order) VALUES(to_date(split_part(item->>'order_number','-',2),'YYYYMMDD'),split_part(item->>'order_number','-',3)::integer)
          ON CONFLICT(ticket_date) DO UPDATE SET last_order=greatest(daily_ticket_counters.last_order,excluded.last_order);
      END IF;
      INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('history_imported','history',(item->>'id')::uuid,p_actor_id,'admin',jsonb_build_object('orderNumber',item->>'order_number'));
      affected:=affected+1;
    END LOOP;
    RETURN affected;
  END IF;
  SELECT * INTO o FROM public.orders WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF o.status NOT IN('completed','collected','cancelled','failed') THEN RAISE EXCEPTION 'Only closed or completed history may be edited'; END IF;
    before_value:=jsonb_build_object('customer_name',o.customer_name,'customer_email',o.customer_email,'customer_phone',o.customer_phone,'admin_notes',o.admin_notes);
    IF p_action='archive' THEN UPDATE public.orders SET history_archived_at=now() WHERE id=p_id;
    ELSIF p_action='edit' THEN
      IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_payload) key WHERE key NOT IN('customer_name','customer_email','customer_phone','admin_notes')) THEN RAISE EXCEPTION 'Print completion, payment and configuration history is immutable'; END IF;
      UPDATE public.orders SET customer_name=p_payload->>'customer_name',customer_email=p_payload->>'customer_email',customer_phone=p_payload->>'customer_phone',admin_notes=p_payload->>'admin_notes' WHERE id=p_id;
    ELSE RAISE EXCEPTION 'Unknown history action'; END IF;
  ELSE
    SELECT payload INTO before_value FROM public.imported_order_history WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'History record not found'; END IF;
    IF p_action='archive' THEN UPDATE public.imported_order_history SET archived_at=now() WHERE id=p_id;
    ELSIF p_action='edit' THEN
      IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_payload) key WHERE key NOT IN('customer_name','customer_email','customer_phone','admin_notes')) THEN RAISE EXCEPTION 'Critical history fields are immutable'; END IF;
      UPDATE public.imported_order_history SET payload=payload||p_payload WHERE id=p_id;
    ELSE RAISE EXCEPTION 'Unknown history action'; END IF;
  END IF;
  INSERT INTO public.audit_log(event_type,entity_type,entity_id,actor_id,actor_role,metadata) VALUES('history_'||p_action,'history',p_id,p_actor_id,'admin',jsonb_build_object('before',before_value,'changes',p_payload));
  RETURN 1;
END $$;

CREATE OR REPLACE FUNCTION public.list_order_history(p_search text DEFAULT '',p_offset integer DEFAULT 0,p_limit integer DEFAULT 50)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT payload FROM (
    SELECT to_jsonb(o)||jsonb_build_object('history_origin','order') AS payload,o.created_at FROM public.orders o WHERE o.status IN('completed','collected','cancelled','failed') AND o.history_archived_at IS NULL AND (o.order_number ILIKE '%'||p_search||'%' OR o.id::text ILIKE '%'||p_search||'%')
    UNION ALL SELECT h.payload||jsonb_build_object('history_origin','imported') AS payload,(h.payload->>'created_at')::timestamptz FROM public.imported_order_history h WHERE h.archived_at IS NULL AND (h.order_number ILIKE '%'||p_search||'%' OR h.id::text ILIKE '%'||p_search||'%')
  ) records ORDER BY created_at DESC,payload->>'id' LIMIT least(501,greatest(1,p_limit)) OFFSET greatest(0,p_offset)
$$;

REVOKE ALL ON FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb),public.transition_queue_order(uuid,text,uuid),
  public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid),public.accept_order_print(uuid,jsonb),public.reconcile_order_print(uuid),
  public.adopt_legacy_print(uuid,uuid),
  public.observe_order_print(uuid,text,jsonb,text),public.verify_order_finishing(uuid,text,uuid),public.manage_order_history(text,uuid,uuid,jsonb),public.list_order_history(text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commit_order_submission(uuid,uuid,jsonb,jsonb),public.transition_queue_order(uuid,text,uuid),
  public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid),public.accept_order_print(uuid,jsonb),public.reconcile_order_print(uuid),
  public.adopt_legacy_print(uuid,uuid),
  public.observe_order_print(uuid,text,jsonb,text),public.verify_order_finishing(uuid,text,uuid),public.manage_order_history(text,uuid,uuid,jsonb),public.list_order_history(text,integer,integer) TO service_role;
CREATE OR REPLACE FUNCTION public.print_workflow_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 1 $$;
REVOKE ALL ON FUNCTION public.print_workflow_version() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.print_workflow_version() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
