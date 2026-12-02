// In-process only: HTTP payloads cannot manufacture this non-serializable gate.
const key = Symbol('publication-rehearsal');
const states = new WeakSet();
function armPublicationRehearsal(job, onReady = () => {}) {
  if (job.lease_job_id || job.action !== 'rehearse' || !(Number(job.record_id) > 0)) throw new Error('rehearsal_requires_unleased_reference_task');
  const state = {ready:false};states.add(state);
  const stop = async () => {
    if (!state.ready) {state.ready=true;state.readyAt=Date.now();await onReady();}
    const error = new Error('rehearsal_stopped_before_final_submission');error.code='publication_rehearsal_ready';throw error;
  };
  return {job:{...job,[key]:state,beforeSubmit:stop},state,stop};
}
function isPublicationRehearsal(job) {return !!job && states.has(job[key]);}
function recordPublicationRehearsalRuntime(job,runtime) {
  if(!isPublicationRehearsal(job))throw new Error('rehearsal_runtime_requires_private_gate');
  job[key].runtime=runtime;
}
function continuePublicationRehearsalStage(job,stage) {
  if(!isPublicationRehearsal(job)||!stage?.full_body_matched||stage.source_article_id!==job.payload?.source_article_id
    ||stage.task_id!==job.record_id||stage.source_body_sha256!==job.payload?.source_content_sha256)
    throw new Error('rehearsal_prepared_stage_binding_changed');
  job[key].stage=stage;
  // Adapter preparation may open a final confirmation after its quality stage.
  // This test-only return never authorizes publishing: beforeSubmit still throws.
  return {approved:true,prepare_only:true};
}
module.exports={armPublicationRehearsal,isPublicationRehearsal,recordPublicationRehearsalRuntime,continuePublicationRehearsalStage};
