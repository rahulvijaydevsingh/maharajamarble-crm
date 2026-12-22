import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { StickyNote, Plus, Trash2, Pin } from 'lucide-react';
import { Lead } from '@/hooks/useLeads';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import { resolveCanonicalActivityActorName, sortLeadActivityNotes } from '@/lib/activityAttribution';
import { formatDistanceToNow } from 'date-fns';
import {
  clearLeadNoteDraft,
  restoreLeadNoteDraft,
  saveLeadNoteDraft,
} from '@/lib/leadNoteDraft';

interface LeadNotesTabProps {
  lead: Lead;
}

/**
 * The persisted metadata of a note is a JSON object. Anything else (a string,
 * a number, an array) is ignored so the UI never renders a non-object.
 */
function toNoteMetadata(value: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fallback;
}

interface Note {
  id: string;
  content: string;
  createdBy: string;
  createdAt: string;
  metadata: Record<string, unknown>;
  isInitial?: boolean;
}

export function LeadNotesTab({ lead }: LeadNotesTabProps) {
  const { user, profile, isAdmin } = useAuth();
  // The activity_log RLS policy allows UPDATE/DELETE for admins only.
  const canManageNotes = isAdmin();
  const { toast } = useToast();
  const [notes, setNotes] = useState<Note[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newNote, setNewNote] = useState('');
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);
  const loadedLeadIdRef = useRef<string | null>(null);

  useEffect(() => {
    loadedLeadIdRef.current = lead.id;
    setIsSaving(false);
    const draft = restoreLeadNoteDraft(lead.id);
    setNewNote(draft);
    setHasRestoredDraft(Boolean(draft.trim()));
    setIsAdding(Boolean(draft.trim()));
  }, [lead.id]);

  const handleDraftChange = (value: string) => {
    if (loadedLeadIdRef.current !== lead.id) return;
    setNewNote(value);
    setHasRestoredDraft(false);
    saveLeadNoteDraft(lead.id, value);
  };

  const handleDiscardDraft = () => {
    clearLeadNoteDraft(lead.id);
    setNewNote('');
    setHasRestoredDraft(false);
    setIsAdding(false);
  };

  const loadNotes = useCallback(async () => {
    const targetLeadId = lead.id;
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('activity_log')
        .select('id, description, user_name, activity_timestamp, metadata')
        .eq('lead_id', targetLeadId)
        .eq('activity_type', 'custom_note')
        .order('activity_timestamp', { ascending: false });
      if (error) throw error;
      if (loadedLeadIdRef.current !== targetLeadId) return;
      const savedNotes: Note[] = (data || []).map((row) => ({
        id: row.id,
        content: row.description || '',
        createdBy: row.user_name || 'Original staff member',
        createdAt: row.activity_timestamp || new Date().toISOString(),
        metadata: toNoteMetadata(row.metadata),
      }));
      setNotes(savedNotes);
    } catch (error) {
      if (loadedLeadIdRef.current !== targetLeadId) return;
      console.error('[lead notes] Failed to load persisted notes.', error);
      toast({
        title: 'Unable to load notes',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      if (loadedLeadIdRef.current === targetLeadId) setLoading(false);
    }
  }, [lead.id, toast]);

  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);

  const handleAddNote = async () => {
    const content = newNote.trim();
    if (!content || isSaving) return;
    const targetLeadId = lead.id;
    setIsSaving(true);
    try {
      const userName = await resolveCanonicalActivityActorName({
        userId: user?.id,
        userEmail: user?.email,
        profileFullName: profile?.full_name,
      });
      const { data, error } = await supabase
        .from('activity_log')
        .insert({
          lead_id: targetLeadId,
          activity_type: 'custom_note',
          activity_category: 'note',
          title: 'Note Added',
          description: content,
          is_manual: true,
          user_id: user?.id ?? null,
          user_name: userName,
          metadata: { pinned: false },
        })
        .select('id, description, user_name, activity_timestamp, metadata')
        .single();
      if (error) throw error;

      const saved: Note = {
        id: data.id,
        content: data.description || content,
        createdBy: data.user_name || userName,
        createdAt: data.activity_timestamp || new Date().toISOString(),
        metadata: toNoteMetadata(data.metadata, { pinned: false }),
      };
      clearLeadNoteDraft(targetLeadId);
      if (loadedLeadIdRef.current === targetLeadId) {
        setNotes((previous) => sortLeadActivityNotes([saved, ...previous]));
        setNewNote('');
        setHasRestoredDraft(false);
        setIsAdding(false);
      }

      try {
        if (user) {
          await logToStaffActivity('add_note', user.email || '', user.id, 'Added a lead note', 'lead', targetLeadId, {
            activity_id: saved.id,
          });
        }
      } catch (staffLogError) {
        console.warn('[lead notes] Staff audit mirror failed.', staffLogError);
      }
    } catch (error) {
      if (loadedLeadIdRef.current !== targetLeadId) return;
      console.error('[lead notes] Failed to save note.', error);
      toast({
        title: 'Unable to save note',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      if (loadedLeadIdRef.current === targetLeadId) setIsSaving(false);
    }
  };

  const handleDeleteNote = async (note: Note) => {
    if (note.isInitial || !canManageNotes) return;
    try {
      // A delete that matches no row is NOT an error for PostgREST, so the
      // affected row is requested explicitly: an empty result means the RLS
      // policy blocked the write.
      const { data: deletedRows, error } = await supabase
        .from('activity_log')
        .delete()
        .eq('id', note.id)
        .eq('lead_id', lead.id)
        .eq('activity_type', 'custom_note')
        .select('id');
      if (error) throw error;
      if (!deletedRows || deletedRows.length === 0) {
        throw new Error('You do not have permission to modify this note.');
      }
      setNotes((previous) => previous.filter((item) => item.id !== note.id));

      try {
        if (user) {
          await logToStaffActivity('delete_note', user.email || '', user.id, 'Deleted a lead note', 'lead', lead.id, {
            activity_id: note.id,
          });
        }
      } catch (staffLogError) {
        console.warn('[lead notes] Staff audit mirror failed.', staffLogError);
      }
    } catch (error) {
      console.error('[lead notes] RLS or delete failure.', error);
      toast({
        title: 'Unable to delete note',
        description: error instanceof Error ? error.message : 'You may not have permission to delete this note.',
        variant: 'destructive',
      });
    }
  };

  const handleTogglePin = async (note: Note) => {
    if (note.isInitial || !canManageNotes) return;
    const currentPinned = note.metadata?.pinned === true;
    const metadata = { ...note.metadata, pinned: !currentPinned };
    try {
      // Same as the delete: the affected row is requested explicitly so a
      // blocked write can never be reported as a success.
      const { data: updatedRows, error } = await supabase
        .from('activity_log')
        .update({ metadata: metadata as Json })
        .eq('id', note.id)
        .eq('lead_id', lead.id)
        .eq('activity_type', 'custom_note')
        .select('id');
      if (error) throw error;
      if (!updatedRows || updatedRows.length === 0) {
        throw new Error('You do not have permission to modify this note.');
      }
      setNotes((previous) => previous.map((item) => item.id === note.id ? { ...item, metadata } : item));
    } catch (error) {
      console.error('[lead notes] Failed to update note pin state.', error);
      toast({
        title: 'Unable to update note',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    }
  };

  const initialNote = useMemo<Note | null>(() => {
    const content = lead.notes?.trim();
    if (!content) return null;
    return {
      id: 'legacy-initial-lead-note',
      content,
      createdBy: lead.created_by || 'Original lead record',
      createdAt: lead.created_at,
      metadata: { pinned: false },
      isInitial: true,
    };
  }, [lead.notes, lead.created_by, lead.created_at]);

  const sortedNotes = sortLeadActivityNotes(notes);
  const noteCards = initialNote ? [initialNote, ...sortedNotes] : sortedNotes;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium">Notes</h3>
        {!isAdding && (
          <Button onClick={() => setIsAdding(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Add Note
          </Button>
        )}
      </div>

      {isAdding && (
        <div className="border rounded-lg p-4 space-y-3">
          {hasRestoredDraft && (
            <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground" role="status">
              <span>Unsaved draft restored</span>
              <Button type="button" size="sm" variant="ghost" disabled={isSaving} onClick={handleDiscardDraft}>
                Discard
              </Button>
            </div>
          )}
          <Textarea
            placeholder="Write a note..."
            value={newNote}
            onChange={(e) => handleDraftChange(e.target.value)}
            rows={4}
          />
          <div className="flex justify-end gap-2">
            {newNote.length > 0 && !hasRestoredDraft && (
              <Button type="button" variant="ghost" disabled={isSaving} onClick={handleDiscardDraft}>
                Discard
              </Button>
            )}
            <Button variant="outline" disabled={isSaving} onClick={() => {
              setIsAdding(false);
            }}>
              Cancel
            </Button>
            <Button onClick={handleAddNote} disabled={!newNote.trim() || isSaving}>
              {isSaving ? 'Saving…' : 'Save Note'}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-center py-8 text-sm text-muted-foreground">Loading notes…</div>
      ) : noteCards.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <StickyNote className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p>No notes yet.</p>
          <p className="text-sm mt-1">Add notes to keep track of important information.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {noteCards.map((note) => {
            const isPinned = note.metadata?.pinned === true;
            const initials = note.createdBy.split(' ').map((part) => part[0]).join('').slice(0, 2);
            return (
              <div
                key={note.id}
                className={`border rounded-lg p-4 ${isPinned ? 'bg-yellow-50 border-yellow-200' : ''}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <Avatar className="h-8 w-8 shrink-0">
                      <AvatarFallback className="text-xs">{initials || 'ST'}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-sm">{note.createdBy}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatDistanceToNow(new Date(note.createdAt), { addSuffix: true })}
                        </span>
                        {note.isInitial && <Badge variant="secondary">Initial Lead Note</Badge>}
                        {isPinned && <Pin className="h-3 w-3 text-yellow-600 fill-yellow-600" />}
                      </div>
                      <p className="text-sm mt-1 whitespace-pre-wrap">{note.content}</p>
                    </div>
                  </div>
                  {!note.isInitial && canManageNotes && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={isPinned ? 'Unpin note' : 'Pin note'}
                        onClick={() => void handleTogglePin(note)}
                      >
                        <Pin className={`h-4 w-4 ${isPinned ? 'fill-current' : ''}`} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive"
                        aria-label="Delete note"
                        onClick={() => void handleDeleteNote(note)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
