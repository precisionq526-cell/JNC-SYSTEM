-- Windows queues schedule their own jobs. Historical runs (including renamed,
-- disconnected and other-PC queues) are evidence, not physical capacity leases.
BEGIN;
CREATE OR REPLACE FUNCTION public.claim_order_print(
  p_request_id uuid,p_order_id uuid,p_file_id uuid,p_printer text,p_run_key text,p_actor_id uuid,
  p_side text DEFAULT 'all',p_manual_copy integer DEFAULT 1,p_reprint_of uuid DEFAULT NULL,p_printer_capacity integer DEFAULT 1
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o public.orders%ROWTYPE; staff_slots integer;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor_id AND role='admin') THEN RAISE EXCEPTION 'Administrator access required'; END IF;
  IF p_printer_capacity IS NULL OR p_printer_capacity<1 THEN RAISE EXCEPTION 'No ready physical printer capacity is available'; END IF;
  SELECT active_servers INTO STRICT staff_slots FROM public.queue_settings WHERE id=1 FOR UPDATE;
  IF staff_slots=0 THEN RAISE EXCEPTION 'The queue is paused. Enable at least one active processing staff slot'; END IF;
  SELECT * INTO STRICT o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF public.sop_order_held(o) THEN RAISE EXCEPTION 'Verify required payment and student checks before printing'; END IF;
  IF o.status NOT IN('pending','queued','processing') THEN RAISE EXCEPTION 'This order is not in a printable stage'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_files WHERE id=p_file_id AND order_id=p_order_id) THEN RAISE EXCEPTION 'File does not belong to this order'; END IF;
  IF p_printer IS NULL OR length(p_printer) NOT BETWEEN 1 AND 256 OR p_run_key IS NULL OR length(p_run_key)<>64 THEN RAISE EXCEPTION 'Invalid print destination'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_request_id) THEN RAISE EXCEPTION 'This request is already claimed; check its saved receipt'; END IF;
  IF p_reprint_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE id=p_reprint_of AND order_id=p_order_id AND file_id=p_file_id AND status IN('completed','failed','cancelled','unknown')) THEN
    RAISE EXCEPTION 'Resolve the previous Windows job before preparing a reprint';
  END IF;
  -- The trusted server has checked the selected installed Windows queue.
  -- Never count unrelated unresolved records against that destination.
  IF o.status IN('pending','queued') AND NOT EXISTS(SELECT 1 FROM public.order_print_runs WHERE order_id=o.id AND status IN('submitting','accepted','printing','unknown'))
    AND p_order_id IS DISTINCT FROM public.next_sop_order() THEN RAISE EXCEPTION 'Confirm the first eligible order in the dispatch queue'; END IF;
  INSERT INTO public.order_print_runs(id,order_id,file_id,run_key,printer_name,actor_id,side,manual_copy,reprint_of)
    VALUES(p_request_id,p_order_id,p_file_id,p_run_key,p_printer,p_actor_id,p_side,p_manual_copy,p_reprint_of);
END $$;
REVOKE ALL ON FUNCTION public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid,integer) TO service_role;
CREATE OR REPLACE FUNCTION public.print_workflow_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 4 $$;
NOTIFY pgrst,'reload schema';
COMMIT;
