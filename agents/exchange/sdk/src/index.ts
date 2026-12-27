export { SwarmExchangeClient } from './client';
export type { SwarmExchangeConfig } from './client';
export type {
  TrustLevel,
  AccessScope,
  CommandType,
  CommandPayload,
  CommandStatus,
  Command,
  WorkWeekPayload,
  LeadPayload,
  SchedulingRequestPayload,
  SchedulingOptionsPayload,
  BookingConfirmPayload,
  BookingConfirmedPayload,
  ClarificationNeededPayload,
  TicketCreatePayload,
  TicketCreatedPayload,
  AgentRegistration,
  SystemState,
  WorkWeekState,
  Signal,
  GatekeeperConfig,
  DeadLetter,           // internal shape written to /deadLetters — no SDK endpoint yet
  PostCommandRequest,
  PostCommandResponse,
  GetStateResponse,
  RegisterAgentRequest,
} from './types';
