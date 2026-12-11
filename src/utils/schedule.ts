import { Assignment, LabLockSchedule } from '../types.ts';

export interface WorkWindowStatus {
  isOpen: boolean;
  reason: 'open' | 'upcoming' | 'ended' | 'outside_slot_before' | 'outside_slot_after';
  message: string;
  slotStart: string;
  slotEnd: string;
}

export interface ScheduleWindowTarget {
  assigned_date?: string | null;
  due_date?: string | null;
  slot_start_time?: string | null;
  slot_end_time?: string | null;
  slot_timezone_offset?: number | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toShiftedDateStr(shiftedDate: Date): string {
  return `${shiftedDate.getUTCFullYear()}-${pad2(shiftedDate.getUTCMonth() + 1)}-${pad2(shiftedDate.getUTCDate())}`;
}

export function evaluateAssignmentWorkWindow(
  assignment: ScheduleWindowTarget,
  nowMs: number = Date.now(),
  kind: 'lab' | 'quiz' = 'lab'
): WorkWindowStatus {
  const slotStart = (assignment.slot_start_time || '00:00').trim();
  const slotEnd = (assignment.slot_end_time || '23:59').trim();
  const assignedDate = (assignment.assigned_date || '').trim();
  const dueDate = (assignment.due_date || assignedDate).trim();
  const actionLabel = kind === 'quiz' ? 'Quiz access' : 'Coding';

  if (!assignedDate) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active work slot (${slotStart} – ${slotEnd})`,
      slotStart,
      slotEnd
    };
  }

  const offsetMs = Number(assignment.slot_timezone_offset ?? 0) * 60_000;
  const localNow = new Date(nowMs - offsetMs);
  const localYesterday = new Date(nowMs - offsetMs - 86_400_000);
  const localDateStr = toShiftedDateStr(localNow);
  const localYesterdayStr = toShiftedDateStr(localYesterday);
  const localMinutes = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

  const startParts = slotStart.split(':').map(Number);
  const endParts = slotEnd.split(':').map(Number);
  const startMins =
    startParts.length >= 2 && Number.isFinite(startParts[0]) && Number.isFinite(startParts[1])
      ? startParts[0] * 60 + startParts[1]
      : 0;
  const endMins =
    endParts.length >= 2 && Number.isFinite(endParts[0]) && Number.isFinite(endParts[1])
      ? endParts[0] * 60 + endParts[1]
      : 23 * 60 + 59;

  const isFull24h = (startMins === 0 && endMins >= 23 * 60 + 59) || (slotStart === '00:00' && slotEnd === '23:59');
  const scheduleLabel = `${assignedDate}${dueDate && dueDate !== assignedDate ? ` to ${dueDate}` : ''} (${slotStart} – ${slotEnd} 24h)`;

  if (localDateStr < assignedDate) {
    return {
      isOpen: false,
      reason: 'upcoming',
      message: `${actionLabel} is disabled until the scheduled ${kind} window: ${scheduleLabel}.`,
      slotStart,
      slotEnd
    };
  }

  if (dueDate && localDateStr > dueDate) {
    if (!isFull24h && endMins < startMins && localYesterdayStr >= assignedDate && localYesterdayStr <= dueDate && localMinutes <= endMins) {
      return {
        isOpen: true,
        reason: 'open',
        message: `Active work slot (${slotStart} – ${slotEnd})`,
        slotStart,
        slotEnd
      };
    }
    return {
      isOpen: false,
      reason: 'ended',
      message: `The scheduled ${kind} deadline (${dueDate} ${slotEnd}) has ended. ${kind === 'quiz' ? 'Submitting the quiz' : 'Writing code'} is now disabled.`,
      slotStart,
      slotEnd
    };
  }

  if (isFull24h) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active 24-hour work window (${assignedDate} to ${dueDate})`,
      slotStart,
      slotEnd
    };
  }

  if (endMins >= startMins) {
    if (localMinutes >= startMins && localMinutes <= endMins) {
      return {
        isOpen: true,
        reason: 'open',
        message: `Active work slot (${slotStart} – ${slotEnd})`,
        slotStart,
        slotEnd
      };
    }
    const reason = localMinutes < startMins ? 'outside_slot_before' : 'outside_slot_after';
    return {
      isOpen: false,
      reason,
      message: `${actionLabel} is disabled outside your scheduled ${kind} slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
      slotStart,
      slotEnd
    };
  }

  // Overnight slot (e.g. 22:00 - 02:00)
  const inOvernightToday = localMinutes >= startMins;
  const inOvernightCarry = localYesterdayStr >= assignedDate && localMinutes <= endMins;
  if (inOvernightToday || inOvernightCarry) {
    return {
      isOpen: true,
      reason: 'open',
      message: `Active overnight slot (${slotStart} – ${slotEnd})`,
      slotStart,
      slotEnd
    };
  }

  return {
    isOpen: false,
    reason: localMinutes < startMins ? 'outside_slot_before' : 'outside_slot_after',
    message: `${actionLabel} is disabled outside your scheduled ${kind} slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
    slotStart,
    slotEnd
  };
}

export function isScheduledLockRuleActive(
  rule: Pick<LabLockSchedule, 'lock_date' | 'slot_start_time' | 'slot_end_time' | 'timezone_offset' | 'is_active'>,
  nowMs: number = Date.now()
): boolean {
  if (rule.is_active === 0 || rule.is_active === false) return false;
  const lockDate = String(rule.lock_date || '').trim();
  const slotStart = String(rule.slot_start_time || '00:00').trim();
  const slotEnd = String(rule.slot_end_time || '23:59').trim();
  if (!lockDate) return false;

  const offsetMs = Number(rule.timezone_offset ?? 0) * 60_000;
  const localNow = new Date(nowMs - offsetMs);
  const localYesterday = new Date(nowMs - offsetMs - 86_400_000);
  const localDateStr = toShiftedDateStr(localNow);
  const localYesterdayStr = toShiftedDateStr(localYesterday);
  const localMins = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

  const [sh, sm] = slotStart.split(':').map(Number);
  const [eh, em] = slotEnd.split(':').map(Number);
  const startMins = Number.isFinite(sh) && Number.isFinite(sm) ? sh * 60 + sm : 0;
  const endMins = Number.isFinite(eh) && Number.isFinite(em) ? eh * 60 + em : 23 * 60 + 59;

  if (endMins >= startMins) {
    return localDateStr === lockDate && localMins >= startMins && localMins <= endMins;
  }
  return (
    (localDateStr === lockDate && localMins >= startMins) ||
    (localYesterdayStr === lockDate && localMins <= endMins)
  );
}

export function getLockRuleLifecycleStatus(
  rule: Pick<LabLockSchedule, 'lock_date' | 'slot_start_time' | 'slot_end_time' | 'timezone_offset' | 'is_active'>,
  nowMs: number = Date.now()
): 'active' | 'scheduled' | 'ended' {
  if (isScheduledLockRuleActive(rule, nowMs)) return 'active';

  const lockDate = String(rule.lock_date || '').trim();
  const slotStart = String(rule.slot_start_time || '00:00').trim();
  const slotEnd = String(rule.slot_end_time || '23:59').trim();
  const offsetMs = Number(rule.timezone_offset ?? 0) * 60_000;
  const localNow = new Date(nowMs - offsetMs);
  const localYesterday = new Date(nowMs - offsetMs - 86_400_000);
  const localDateStr = toShiftedDateStr(localNow);
  const localYesterdayStr = toShiftedDateStr(localYesterday);
  const localMins = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

  const [sh, sm] = slotStart.split(':').map(Number);
  const [eh, em] = slotEnd.split(':').map(Number);
  const startMins = Number.isFinite(sh) && Number.isFinite(sm) ? sh * 60 + sm : 0;
  const endMins = Number.isFinite(eh) && Number.isFinite(em) ? eh * 60 + em : 23 * 60 + 59;

  if (localDateStr < lockDate) return 'scheduled';
  if (localDateStr === lockDate) {
    if (localMins < startMins) return 'scheduled';
    if (endMins >= startMins && localMins > endMins) return 'ended';
    return 'scheduled';
  }
  // localDateStr > lockDate
  if (endMins < startMins && localYesterdayStr === lockDate && localMins <= endMins) {
    return 'active';
  }
  return 'ended';
}

export function evaluateScheduledLockRules(
  locks?: LabLockSchedule[] | null,
  nowMs: number = Date.now()
): {
  isLocked: boolean;
  activeRule: LabLockSchedule | null;
  reason: string | null;
} {
  if (!Array.isArray(locks) || locks.length === 0) {
    return { isLocked: false, activeRule: null, reason: null };
  }
  const activeRule = locks.find((rule) => isScheduledLockRuleActive(rule, nowMs)) || null;
  if (!activeRule) {
    return { isLocked: false, activeRule: null, reason: null };
  }
  const customReason = String(activeRule.reason || '').trim();
  return {
    isLocked: true,
    activeRule,
    reason:
      customReason ||
      `Lab access is locked by faculty for ${activeRule.lock_date} (${activeRule.slot_start_time} – ${activeRule.slot_end_time} 24h).`
  };
}
