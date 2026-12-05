import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  storageUpload: vi.fn(),
  storageRemove: vi.fn(),
  insert: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: { from: vi.fn(() => ({upload:mocks.storageUpload,remove:mocks.storageRemove})) },
    from: vi.fn(() => ({insert:mocks.insert})),
  },
}));

import {
  buildEntityAttachmentPath,
  uploadMobileEntityAttachmentFile,
  uploadMobileEntityAttachmentFiles,
} from '@/mobile/lib/entityAttachments';

function makeFile(name: string, content: string, type: string): File {
  return Object.assign(new Blob([content],{type}),{name,lastModified:Date.now()}) as File;
}

describe('shared mobile entity attachment uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageUpload.mockResolvedValue({error:null});
    mocks.storageRemove.mockResolvedValue({error:null});
    mocks.insert.mockResolvedValue({error:null});
  });

  it('builds separate lead and professional storage paths', () => {
    expect(buildEntityAttachmentPath('lead','lead-1',makeFile('site photo.jpg','x','image/jpeg')))
      .toMatch(/^lead\/lead-1\/[a-zA-Z0-9-]+-site-photo\.jpg$/);
    expect(buildEntityAttachmentPath('professional','pro-1',makeFile('portfolio.pdf','%PDF-1.7','application/pdf')))
      .toMatch(/^professional\/pro-1\/[a-zA-Z0-9-]+-portfolio\.pdf$/);
  });

  it('writes common attachment columns with a safe staff name', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType:'professional',entityId:'pro-1',
      file:makeFile('photo.jpg','image-bytes','image/jpeg'),uploadedBy:'Mandeep singh',
    });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      entity_type:'professional',entity_id:'pro-1',file_name:'photo.jpg',
      mime_type:'image/jpeg',file_size:11,uploaded_by:'Mandeep singh',storage_missing:false,
    }));
  });

  it('tries orphan cleanup best-effort and rethrows the original insert error', async () => {
    const insertError = new Error('metadata insert failed');
    mocks.insert.mockResolvedValue({error:insertError});
    mocks.storageRemove.mockRejectedValue(new Error('admin-only Storage delete'));
    await expect(uploadMobileEntityAttachmentFile({
      entityType:'lead',entityId:'lead-1',file:makeFile('site.jpg','image-bytes','image/jpeg'),
      uploadedBy:'Mandeep singh',
    })).rejects.toBe(insertError);
    expect(mocks.storageRemove).toHaveBeenCalledWith([mocks.storageUpload.mock.calls[0][0]]);
  });

  it('continues a batch after one file fails', async () => {
    mocks.insert.mockResolvedValueOnce({error:new Error('first insert failed')}).mockResolvedValueOnce({error:null});
    const result = await uploadMobileEntityAttachmentFiles({
      entityType:'lead',entityId:'lead-1',
      files:[makeFile('first.jpg','first','image/jpeg'),makeFile('second.jpg','second','image/jpeg')],
      uploadedBy:'Mandeep singh',
    });
    expect(result).toEqual({uploaded:1,failed:1});
    expect(mocks.storageUpload).toHaveBeenCalledTimes(2);
  });

  it('blocks a spoofed PDF before Storage upload', async () => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType:'lead',entityId:'lead-1',
      file:makeFile('spoof.pdf','<html>not a pdf</html>','application/pdf'),
      uploadedBy:'Mandeep singh',
    })).rejects.toThrow('This is not a valid PDF document.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });
});
