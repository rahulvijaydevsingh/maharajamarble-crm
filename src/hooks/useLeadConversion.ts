import { useCallback, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveStaff } from '@/hooks/useActiveStaff';
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { useCustomers } from '@/hooks/useCustomers';
import { useLeads } from '@/hooks/useLeads';
import { useLogActivity } from '@/hooks/useActivityLog';
import { useSystemSettings } from '@/hooks/useSystemSettings';
import { useTasks } from '@/hooks/useTasks';
import { supabase } from '@/integrations/supabase/client';
import { importLeadFiles } from '@/lib/customerAttachmentsApi';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import type { StaffIdentityRecord } from '@/lib/staffIdentity';
import {
  executeLeadConversion,
  findDuplicateCustomerByPhone,
  isInvalidActorName,
  resolveActorStaffName,
  type DuplicateCustomerMatch,
  type LeadConversionRequest,
  type LeadConversionResult,
} from '@/lib/leadConversionPipeline';

export type LeadConversionInput = Omit<
  LeadConversionRequest,
  'actorName' | 'staffMembers' | 'sourceOptions'
>;

export interface ActiveConversionStaffOption {
  id: string;
  name: string;
  email: string | null;
  label: string;
}

export function useLeadConversion() {
  const { user, profile } = useAuth();
  const { staffMembers } = useActiveStaff();
  const { getFieldOptions } = useControlPanelSettings();
  const { defaultRemindersEnabled } = useSystemSettings();
  const { addCustomer } = useCustomers();
  const { refetch: refetchLeads } = useLeads();
  const { refetch: refetchTasks } = useTasks();
  const { logActivity } = useLogActivity();
  const [isConverting, setIsConverting] = useState(false);
  const convertingRef = useRef(false);

  const staffIdentityRecords = useMemo<StaffIdentityRecord[]>(
    () =>
      staffMembers
        .map((member) => {
          const rawName = typeof member.name === 'string' ? member.name.trim() : '';
          const safeName = isInvalidActorName(rawName) ? null : rawName;
          return {
            id: member.id,
            user_id: member.id,
            name: safeName,
            full_name: safeName,
            email: member.email,
          };
        })
        .filter((member) => Boolean(member.full_name)),
    [staffMembers],
  );

  const actorName = useMemo(() => {
    const candidates = [profile?.full_name, user?.id, user?.email];
    for (const candidate of candidates) {
      const resolved = resolveActorStaffName(candidate, staffIdentityRecords);
      if (resolved) return resolved;
    }
    return '';
  }, [profile?.full_name, user?.email, user?.id, staffIdentityRecords]);

  const activeStaffOptions = useMemo<ActiveConversionStaffOption[]>(
    () =>
      staffMembers.map((member) => ({
        id: member.id,
        name: member.name,
        email: member.email,
        label: member.name,
      })),
    [staffMembers],
  );

  const checkDuplicate = useCallback(
    async (phone: string): Promise<DuplicateCustomerMatch | null> =>
      findDuplicateCustomerByPhone(supabase, phone),
    [],
  );

  const convertLead = useCallback(
    async (input: LeadConversionInput): Promise<LeadConversionResult> => {
      if (convertingRef.current) {
        throw new Error('A lead conversion is already in progress.');
      }
      convertingRef.current = true;
      setIsConverting(true);

      try {
        const sourceOptions = getFieldOptions('leads', 'source').map((option) => ({
          value: option.value,
          label: option.label,
        }));
        const request: LeadConversionRequest = {
          ...input,
          actorName,
          staffMembers: staffIdentityRecords,
          sourceOptions,
        };

        const result = await executeLeadConversion(request, {
          supabase,
          createCustomer: async (payload) => {
            const created = await addCustomer(payload);
            if (!created?.id) {
              throw new Error('The customer record could not be created.');
            }
            return { id: created.id, name: created.name };
          },
          importLeadFiles,
          logActivity: async (payload) => {
            await logActivity({
              ...payload,
              user_name: actorName,
              throwOnError: true,
            });
          },
          logStaffConversion: async (params) => {
            if (!user) return;
            await logToStaffActivity(
              'convert_lead',
              user.email || '',
              user.id,
              `Converted lead: ${params.leadName}`,
              'lead',
              params.leadId,
              {
                lead_id: params.leadId,
                customer_id: params.customerId,
                customer_name: params.customerName,
                linked_existing: params.wasLinkedExisting,
                conversion_option: params.conversionOption,
                converted_at: new Date().toISOString(),
              },
            );
          },
        });

        // Refresh the shared lead and task caches so Desktop and Mobile lists, badges and
        // counters reflect the conversion immediately instead of waiting for the Realtime echo.
        void Promise.allSettled([refetchLeads(), refetchTasks()]);

        return result;
      } finally {
        convertingRef.current = false;
        setIsConverting(false);
      }
    },
    [
      actorName,
      addCustomer,
      getFieldOptions,
      logActivity,
      refetchLeads,
      refetchTasks,
      staffIdentityRecords,
      user,
    ],
  );

  return {
    checkDuplicate,
    convertLead,
    isConverting,
    defaultRemindersEnabled,
    activeStaffOptions,
    actorName,
    isActorReady: Boolean(actorName),
  };
}
