import React, { useEffect, useState } from 'react';
import { Clock, X } from 'lucide-react';

import { ClockInOutModal } from '@/components/hr/ClockInOutModal';
import { useAuth } from '@/contexts/AuthContext';
import { useHRModule } from '@/contexts/HRModuleContext';
import type { AttendanceShiftStatus } from '@/mobile/lib/clockMode';
import {
  dismissMobileClockInReminderToday,
  getCrmDateKey,
  isClockInExemptRole,
  isMobileClockInDismissedToday,
  shouldShowMobileClockInReminder,
} from '@/mobile/lib/clockInReminder';

/**
 * The mobile clock-in reminder.
 *
 * It mirrors the desktop attendance rules (the HR module has to be enabled,
 * the role must not be a read-only `sales_viewer`, and the day must be
 * missing a clock-in) and adds ONE mobile-only rule: the banner can be
 * dismissed for the rest of the CRM day.
 *
 * The banner is compact, sits at the very top of the Today screen and opens
 * the live `ClockInOutModal` — the same modal the desktop uses.
 */

export interface MobileClockInReminderBannerProps {
  attendanceStatus?: AttendanceShiftStatus;
  onClockSuccess?: () => void | Promise<void>;
}

export const MobileClockInReminderBanner: React.FC<MobileClockInReminderBannerProps> = ({
  attendanceStatus,
  onClockSuccess,
}) => {
  const { role, user } = useAuth();
  const { hrEnabled } = useHRModule();
  const [todayKey, setTodayKey] = useState(() => getCrmDateKey());
  const [dismissed, setDismissed] = useState(() => {
    if (!user?.id || typeof window === 'undefined' || !window.localStorage) return false;
    return isMobileClockInDismissedToday(window.localStorage, user.id);
  });
  const [modalOpen, setModalOpen] = useState(false);
  const [clockedInDateKey, setClockedInDateKey] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const refreshTodayKey = () => setTodayKey(getCrmDateKey());
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshTodayKey();
    };
    window.addEventListener('focus', refreshTodayKey);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', refreshTodayKey);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!user?.id || typeof window === 'undefined' || !window.localStorage) {
      setDismissed(false);
      return;
    }
    setDismissed(isMobileClockInDismissedToday(window.localStorage, user.id));
  }, [user?.id, todayKey]);

  const visible = shouldShowMobileClockInReminder({
    isClockedIn: clockedInDateKey === todayKey || attendanceStatus === 'clocked_in',
    isClockedOut: attendanceStatus === 'clocked_out',
    isLoading: attendanceStatus === undefined || attendanceStatus === 'loading' || attendanceStatus === 'error',
    isDismissedToday: dismissed,
    isExemptRole: isClockInExemptRole(role),
    isHrEnabled: hrEnabled,
  });

  if (!visible) return null;

  const handleDismiss = () => {
    if (typeof window !== 'undefined' && window.localStorage) {
      dismissMobileClockInReminderToday(window.localStorage, user?.id);
    }
    setDismissed(true);
  };

  return (
    <>
      <div className="bg-[#1A1A2E] rounded-[12px] p-3.5 shadow-[0_1px_3px_rgba(26,26,46,0.15)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-[10px] bg-[#C9A84C]/20 border border-[#C9A84C]/40 flex items-center justify-center text-[#C9A84C] shrink-0">
            <Clock className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white leading-snug">
              You haven&apos;t clocked in today
            </p>
            <p className="text-xs text-[#C6C4DF]">Mark your attendance to start your shift</p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="min-h-[44px] px-3.5 rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-sm whitespace-nowrap"
          >
            Clock In
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss clock-in reminder"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#C6C4DF] hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <ClockInOutModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        mode="clock-in"
        onSuccess={() => {
          // The banner disappears the moment the clock-in succeeded.
          setClockedInDateKey(todayKey);
          setModalOpen(false);
          void onClockSuccess?.();
        }}
      />
    </>
  );
};

export default MobileClockInReminderBanner;
