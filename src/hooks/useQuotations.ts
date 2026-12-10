import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Quotation, QuotationInsert, QuotationItem } from '@/types/quotation';
import { useToast } from '@/hooks/use-toast';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import { useAuth } from '@/contexts/AuthContext';
import { resolveCanonicalActivityActorName } from '@/lib/activityAttribution';

export function useQuotations() {
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, profile } = useAuth();

  const mirrorQuotationActivity = async (
    activityType: 'quotation_created' | 'quotation_updated' | 'quotation_deleted',
    // `items` is widened: a persisted quotation carries item ids while an
    // update payload does not. The mirror only reads the scalar fields.
    quotation: Omit<Partial<Quotation>, 'items'> & { items?: Array<Omit<QuotationItem, 'id'> | QuotationItem>; id?: string; client_id?: string; client_type?: string; client_name?: string; quotation_number?: string; total?: number },
  ) => {
    try {
      const entityType = quotation.client_type || 'lead';
      const clientId = quotation.client_id;
      if (!clientId || (entityType !== 'lead' && entityType !== 'customer')) return;
      const userName = await resolveCanonicalActivityActorName({
        userId: user?.id,
        userEmail: user?.email,
        profileFullName: profile?.full_name,
      });
      const title = activityType === 'quotation_created'
        ? 'Quotation Created'
        : activityType === 'quotation_updated'
          ? 'Quotation Updated'
          : 'Quotation Deleted';
      const { error } = await supabase.from('activity_log' as any).insert({
        ...(entityType === 'lead' ? { lead_id: clientId } : { customer_id: clientId }),
        activity_type: activityType,
        activity_category: 'quotation',
        title,
        description: `${title}: ${quotation.quotation_number || quotation.id || 'Quotation'}`,
        user_id: user?.id ?? null,
        user_name: userName,
        metadata: {
          quotation_id: quotation.id ?? null,
          quotation_number: quotation.quotation_number ?? null,
          client_name: quotation.client_name ?? null,
          total: quotation.total ?? null,
        },
      });
      if (error) throw error;
    } catch (activityError) {
      console.warn('[quotations] Activity timeline mirror failed.', activityError);
    }
  };

  const fetchQuotations = async () => {
    setLoading(true);
    try { const { data, error } = await supabase.from('quotations').select('*').order('created_at', { ascending: false }); if (error) throw error; setQuotations((data as unknown as Quotation[]) || []); }
    catch (error: any) { console.error('Error fetching quotations:', error); toast({ title: 'Error', description: 'Failed to fetch quotations', variant: 'destructive' }); }
    finally { setLoading(false); }
  };

  const addQuotation = async (quotation: QuotationInsert, items: Omit<QuotationItem, 'id'>[]) => {
    try {
      const subtotal = items.reduce((sum, item) => sum + (item.quantity * item.rate), 0);
      const freightAmount = Math.max(0, quotation.freight_amount ?? 0);
      const gstBase = subtotal + (quotation.freight_taxable === false ? 0 : freightAmount);
      const gstAmount = gstBase * ((quotation.gst_percentage ?? 18) / 100);
      const total = subtotal + gstAmount + freightAmount;
      const { data: newQuotation, error: quotationError } = await supabase.from('quotations').insert({ client_type: quotation.client_type || 'lead', client_id: quotation.client_id, client_name: quotation.client_name, client_phone: quotation.client_phone, client_email: quotation.client_email, client_address: quotation.client_address, quotation_date: quotation.quotation_date || new Date().toISOString().split('T')[0], subtotal, gst_percentage: quotation.gst_percentage ?? 18, gst_amount: gstAmount, freight_amount: freightAmount, freight_taxable: quotation.freight_taxable !== false, terms_and_conditions: quotation.terms_and_conditions, total, status: quotation.status || 'draft', notes: quotation.notes, valid_until: quotation.valid_until, assigned_to: quotation.assigned_to } as any).select().single();
      if (quotationError) throw quotationError;
      if (items.length > 0 && newQuotation) { const itemsToInsert = items.map((item, index) => ({ quotation_id: (newQuotation as any).id, item_name: item.item_name, description: item.description, quantity: item.quantity, unit: item.unit, rate: item.rate, amount: item.quantity * item.rate, sort_order: index })); const { error: itemsError } = await supabase.from('quotation_items').insert(itemsToInsert as any); if (itemsError) throw itemsError; }
      await fetchQuotations();
      void mirrorQuotationActivity('quotation_created', newQuotation as unknown as Quotation);
      try { const session = await supabase.auth.getSession(); const u = session.data.session?.user; if (u) await logToStaffActivity('create_quotation', u.email || '', u.id, `Created quotation: ${(newQuotation as any).quotation_number} for ${quotation.client_name}`, 'quotation', (newQuotation as any).id, { quotation_number: (newQuotation as any).quotation_number, client_name: quotation.client_name, total }); } catch (_) {}
      toast({ title: 'Success', description: `Quotation ${(newQuotation as any).quotation_number} created successfully` }); return newQuotation as unknown as Quotation;
    } catch (error: any) { console.error('Error adding quotation:', error); toast({ title: 'Error', description: error.message || 'Failed to create quotation', variant: 'destructive' }); throw error; }
  };

  const updateQuotation = async (id: string, updates: Partial<QuotationInsert>, items?: Omit<QuotationItem, 'id'>[]) => {
    try {
      const previousQuotation = quotations.find((quotation) => quotation.id === id);
      let subtotal = updates.subtotal; let gstAmount = updates.gst_amount; let total = updates.total; const freightAmount = Math.max(0, updates.freight_amount ?? 0); const freightTaxable = updates.freight_taxable !== false;
      if (items) { subtotal = items.reduce((sum, item) => sum + (item.quantity * item.rate), 0); const gstBase = subtotal + (freightTaxable ? freightAmount : 0); gstAmount = gstBase * ((updates.gst_percentage ?? 18) / 100); total = subtotal + gstAmount + freightAmount; }
      const { error: quotationError } = await supabase.from('quotations').update({ ...updates, freight_amount: freightAmount, freight_taxable: freightTaxable, subtotal, gst_amount: gstAmount, total } as any).eq('id', id); if (quotationError) throw quotationError;
      if (items) { const { error: deleteError } = await supabase.from('quotation_items').delete().eq('quotation_id', id); if (deleteError) throw deleteError; if (items.length > 0) { const itemsToInsert = items.map((item, index) => ({ quotation_id: id, item_name: item.item_name, description: item.description, quantity: item.quantity, unit: item.unit, rate: item.rate, amount: item.quantity * item.rate, sort_order: index })); const { error: itemsError } = await supabase.from('quotation_items').insert(itemsToInsert as any); if (itemsError) throw itemsError; } }
      if (previousQuotation) {
        void mirrorQuotationActivity('quotation_updated', {
          ...previousQuotation,
          ...updates,
          id,
          total: total ?? previousQuotation.total,
        });
      }
      if (updates.status) { try { const prevQuotation = previousQuotation; if (prevQuotation && prevQuotation.status !== updates.status) { const session = await supabase.auth.getSession(); const u = session.data.session?.user; if (u) await logToStaffActivity('quotation_status_changed', u.email || '', u.id, `Quotation ${prevQuotation.quotation_number} status: ${prevQuotation.status} → ${updates.status}`, 'quotation', id, { quotation_id: id, old_status: prevQuotation.status, new_status: updates.status, client_name: prevQuotation.client_name, amount: prevQuotation.total }); } } catch (_) {} }
      await fetchQuotations(); toast({ title: 'Success', description: 'Quotation updated successfully' });
    } catch (error: any) { console.error('Error updating quotation:', error); toast({ title: 'Error', description: error.message || 'Failed to update quotation', variant: 'destructive' }); throw error; }
  };

  const deleteQuotation = async (id: string) => { try { const quotation = quotations.find(q => q.id === id); const { data: deletedRows, error } = await supabase.from('quotations').delete().eq('id', id).select('id'); if (error) throw error; if (!deletedRows || deletedRows.length === 0) throw new Error('You do not have permission to delete this quotation.'); if (quotation) void mirrorQuotationActivity('quotation_deleted', quotation); await fetchQuotations(); try { const session = await supabase.auth.getSession(); const u = session.data.session?.user; if (u) await logToStaffActivity('delete_quotation', u.email || '', u.id, `Deleted quotation: ${quotation?.quotation_number || id}`, 'quotation', id, { quotation_number: quotation?.quotation_number, client_name: quotation?.client_name }); } catch (_) {} toast({ title: 'Success', description: 'Quotation deleted successfully' }); } catch (error: any) { console.error('Error deleting quotation:', error); toast({ title: 'Error', description: error.message || 'Failed to delete quotation', variant: 'destructive' }); throw error; } };

  const getQuotationWithItems = async (id: string): Promise<Quotation | null> => { try { const { data: quotation, error: quotationError } = await supabase.from('quotations').select('*').eq('id', id).single(); if (quotationError) throw quotationError; const { data: items, error: itemsError } = await supabase.from('quotation_items').select('*').eq('quotation_id', id).order('sort_order', { ascending: true }); if (itemsError) throw itemsError; return { ...(quotation as unknown as Quotation), items: (items as unknown as QuotationItem[]) || [] }; } catch (error: any) { console.error('Error fetching quotation:', error); toast({ title: 'Error', description: 'Failed to fetch quotation details', variant: 'destructive' }); return null; } };
  useEffect(() => { fetchQuotations(); }, []);
  return { quotations, loading, addQuotation, updateQuotation, deleteQuotation, getQuotationWithItems, refetch: fetchQuotations };
}
