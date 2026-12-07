import { supabase } from '@/lib/supabase';

export type ArchivedRecordType = 'notification' | 'customer_booking' | 'vendor_booking' | 'admin_booking' | 'payout';

export const loadArchivedRecordIds = async (
  userId: string,
  recordType: ArchivedRecordType,
): Promise<Set<string>> => {
  const { data, error } = await supabase
    .from('record_archives')
    .select('record_id')
    .eq('user_id', userId)
    .eq('record_type', recordType);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((record: { record_id: string }) => record.record_id));
};

export const archiveRecords = async (
  userId: string,
  recordType: ArchivedRecordType,
  recordIds: string[],
): Promise<void> => {
  const uniqueIds = [...new Set(recordIds)];
  if (uniqueIds.length === 0) return;

  const { error } = await supabase
    .from('record_archives')
    .upsert(
      uniqueIds.map((recordId) => ({
        user_id: userId,
        record_type: recordType,
        record_id: recordId,
      })),
      { onConflict: 'user_id,record_type,record_id', ignoreDuplicates: true },
    );
  if (error) throw new Error(error.message);
};
