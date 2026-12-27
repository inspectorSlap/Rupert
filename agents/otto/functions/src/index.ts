/**
 * Otto Cloud Functions — entry point.
 *
 * Firebase discovers deployed functions from this module's exports. Each
 * function's implementation lives under callables/, scheduled/, or triggers/
 * and is re-exported here; the testable service cores live under services/.
 */
import './source-maps';
import './function-defaults';
export { completeItem } from './callables/completeItem';
export { heartbeat } from './callables/heartbeat';
export { addNote } from './callables/addNote';
export { markDone } from './callables/markDone';
export { setChoice } from './callables/setChoice';
export { skipBlock } from './callables/skipBlock';
export { scheduleMakeup } from './callables/scheduleMakeup';
export { setHold } from './callables/setHold';
export { awardTokens } from './callables/awardTokens';
export { awardBadge } from './callables/awardBadge';
export { riddleAction } from './callables/riddleAction';
export { notifyParents } from './callables/notifyParents';
export { provisionDevice } from './callables/provisionDevice';
export { resumeDevice } from './callables/resumeDevice';
export { setRoomLights, refreshRoomLights } from './callables/roomLights';
export { setAlarm, alarmAction, testAlarm } from './callables/alarm';
export { alarmTick } from './scheduled/alarmTick';
export { evaluateSchedules } from './scheduled/evaluateSchedules';
export { pruneSchedule } from './scheduled/pruneSchedule';
export { postRiddle } from './scheduled/postRiddle';
export { pollInbox } from './scheduled/pollInbox';
export { judgeJobWorker } from './triggers/judgeJob';
export { ottoStatusHeartbeat } from './scheduled/statusHeartbeat';
export { swarmSignal } from './exchange/swarmSignal';
export { exchangeKeyRotation } from './exchange/keyRotation';
// The HTTP admin API and the Exchange's OTTO_ADMIN webhook: both
// doors run the same ops (admin/ops.ts).
export { adminGetConfig, adminSetConfig } from './admin/adminApi';
export { composeSkinTest } from './admin/composeSkinTest';
export { composeApplySkin } from './admin/composeApplySkin';
export {
  adminGetSchedule,
  adminSetSchedule,
  adminPreviewDay,
  adminSendNudge,
  adminSetDayState,
} from './admin/adminV2Api';
