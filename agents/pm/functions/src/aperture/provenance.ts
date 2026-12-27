export function provenanceForRunMode(runMode: string): string {
  switch (runMode) {
    case 'production': return 'scheduled_production_eval';
    case 'eval':       return 'manual_production_run';
    case 'test':       return 'pre_deploy_gate';
    case 'local_dev':  return 'local_dev';
    case 'replay':     return 'replay';
    default:           return 'manual_production_run';
  }
}
