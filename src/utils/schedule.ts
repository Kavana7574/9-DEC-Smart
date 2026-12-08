import { Assignment } from '../types.ts';

export interface WorkWindowStatus {
  isOpen: boolean;
  reason: 'open' | 'upcoming' | 'ended' | 'outside_slot_before' | 'outside_slot_after';
  message: string;
  slotStart: string;
  slotEnd: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toShiftedDateStr(shiftedDate: Date): string {
  return `${shiftedDate.getUTCFullYear()}-${pad2(shiftedDate.getUTCMonth() + 1)}-${pad2(shiftedDate.getUTCDate())}`;
}

export function evaluateAssignmentWorkWindow(
  assignment: Pick<
    Assignment,
    'assigned_date' | 'due_date' | 'slot_start_time' | 'slot_end_time' | 'slot_timezone_offset'
  >,
  nowMs: number = Date.now()
): WorkWindowStatus {
  const slotStart = (assignment.slot_start_time || '00:00').trim();
  const slotEnd = (assignment.slot_end_time || '23:59').trim();
  const assignedDate = (assignment.assigned_date || '').trim();
  const dueDate = (assignment.due_date || assignedDate).trim();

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
      message: `Coding is disabled until the scheduled lab window: ${scheduleLabel}.`,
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
      message: `The scheduled lab deadline (${dueDate} ${slotEnd}) has ended. Writing code is now disabled.`,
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
      message: `Coding is disabled outside your scheduled lab slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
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
    message: `Coding is disabled outside your scheduled lab slot (${slotStart} – ${slotEnd} 24h). Schedule: ${scheduleLabel}.`,
    slotStart,
    slotEnd
  };
}
