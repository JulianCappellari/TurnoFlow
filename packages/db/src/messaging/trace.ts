export interface WorkerEvent {
  stage: 'webhook.process' | 'agent.process' | 'message.dispatch';
  eventId: string;
  correlationId: string;
  outcome: 'done' | 'retry' | 'failed' | 'sent' | 'suppressed' | 'skipped';
}

export type WorkerTrace = (event: WorkerEvent) => void;
