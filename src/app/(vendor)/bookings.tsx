import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/auth.store';
import { getCached, invalidateCached, loadCached } from '@/lib/query-cache';
import { archiveRecords, loadArchivedRecordIds } from '@/lib/record-archive';
import { confirmDestructiveAction } from '@/lib/confirm-destructive-action';

interface VendorBooking {
  id: string;
  booking_status: string;
  payment_status: string;
  payment_method: 'monime' | 'pay_at_hotel';
  commission: number;
  commission_status: 'paid' | 'unpaid' | 'not_applicable';
  voucher_code: string | null;
  room_type: string | null;
  check_in: string;
  check_in_time: string | null;
  check_out: string;
  check_out_time: string | null;
  guests: number;
  rooms: number;
  total_price: number;
  created_at: string;
  hotels: { name: string; owner_id: string } | null;
  guest: { name: string; phone: string | null; email: string } | null;
}

type VendorBookingContact = {
  booking_id: string;
  guest_name: string;
  guest_phone: string | null;
  guest_email: string;
};

const columns = [
  { key: 'booking', label: 'Booking', width: 110 },
  { key: 'customer', label: 'Customer contact', width: 210 },
  { key: 'property', label: 'Property / room', width: 175 },
  { key: 'voucher', label: 'Voucher', width: 115 },
  { key: 'checkin', label: 'Check-in date/time', width: 125 },
  { key: 'checkout', label: 'Check-out date/time', width: 135 },
  { key: 'guests', label: 'Guests / rooms', width: 110 },
  { key: 'amount', label: 'Amount', width: 125 },
  { key: 'payment', label: 'Payment', width: 125 },
  { key: 'commission', label: 'Commission', width: 140 },
  { key: 'status', label: 'Status', width: 120 },
  { key: 'actions', label: 'Actions', width: 170 },
] as const;

const formatMoney = (value: number) =>
  new Intl.NumberFormat('en-SL', {
    style: 'currency',
    currency: 'SLE',
    maximumFractionDigits: 0,
  }).format(Number(value) || 0);

export default function VendorBookingsScreen() {
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const [bookings, setBookings] = useState<VendorBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [archivingBookings, setArchivingBookings] = useState(false);

  const loadBookings = useCallback(async (pull = false, silent = false) => {
    if (!userId) {
      setBookings([]);
      setError('Sign in again to view your bookings.');
      setLoading(false);
      return;
    }
    const cacheKey = `vendor-bookings:${userId}`;
    if (pull) setRefreshing(true);
    else if (!silent && !getCached<VendorBooking[]>(cacheKey)) setLoading(true);
    setError(null);

    try {
      const data = await loadCached(cacheKey, async () => {
        const [{ data: rows, error: fetchError }, archivedIds] = await Promise.all([
          supabase
            .from('bookings')
            .select('id, booking_status, payment_status, payment_method, commission, commission_status, voucher_code, room_type, check_in, check_in_time, check_out, check_out_time, guests, rooms, total_price, created_at, hotels!inner(name, owner_id)')
            .eq('hotels.owner_id', userId)
            .order('created_at', { ascending: false }),
          loadArchivedRecordIds(userId, 'vendor_booking'),
        ]);
        if (fetchError) throw fetchError;
        const visibleRows = ((rows ?? []) as Omit<VendorBooking, 'guest'>[])
          .filter((row) => !archivedIds.has(row.id));
        if (visibleRows.length === 0) return [];

        const { data: contactRows, error: contactError } = await supabase.rpc('get_vendor_booking_contacts', {
          p_booking_ids: visibleRows.map((row) => row.id),
        });
        if (contactError) throw contactError;
        const contactsByBooking = new Map(
          ((contactRows ?? []) as VendorBookingContact[]).map((contact) => [contact.booking_id, contact]),
        );
        return visibleRows.map((row) => {
          const contact = contactsByBooking.get(row.id);
          return {
            ...row,
            guest: contact
              ? { name: contact.guest_name, phone: contact.guest_phone, email: contact.guest_email }
              : null,
          };
        });
      }, 20000, pull);
      setBookings(data);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load bookings.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  const refreshBookings = useCallback(() => {
    if (userId) invalidateCached(`vendor-bookings:${userId}`);
    void loadBookings(true);
  }, [loadBookings, userId]);

  const currentDate = new Date();
  const today = new Date(currentDate.getTime() - currentDate.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const currentTime = currentDate.toTimeString().slice(0, 5);

  const updateBookingStatus = async (bookingId: string, status: 'confirmed' | 'checked_out' | 'no_show') => {
    setActionBusyId(bookingId);
    setError(null);
    const { data, error: statusError } = await supabase.rpc('vendor_update_booking_status', {
      p_booking_id: bookingId,
      p_status: status,
    });
    if (statusError) {
      setError(statusError.message);
    } else if (data) {
      setBookings((current) => current.map((booking) => booking.id === bookingId ? {
        ...booking,
        booking_status: data.booking_status,
        payment_status: data.payment_status,
        voucher_code: data.voucher_code,
      } : booking));
      if (userId) invalidateCached(`vendor-dashboard:${userId}`);
      if (userId) invalidateCached(`vendor-bookings:${userId}`);
    }
    setActionBusyId(null);
  };

  const clearVendorBookings = () => {
    if (!userId || bookings.length === 0 || archivingBookings || actionBusyId) return;
    const bookingIds = bookings.map((booking) => booking.id);
    confirmDestructiveAction(
      'Clear vendor bookings?',
      'These bookings will be hidden from your vendor list only. The booking records will be kept for guests and administrators.',
      'Clear bookings',
      () => {
        void (async () => {
          setArchivingBookings(true);
          setError(null);
          try {
            await archiveRecords(userId, 'vendor_booking', bookingIds);
            invalidateCached(`vendor-bookings:${userId}`);
            setBookings((current) => current.filter((booking) => !bookingIds.includes(booking.id)));
          } catch (caughtError) {
            setError(caughtError instanceof Error ? caughtError.message : 'Unable to clear bookings.');
          } finally {
            setArchivingBookings(false);
          }
        })();
      },
    );
  };

  useFocusEffect(useCallback(() => {
    void loadBookings();
    const interval = setInterval(() => void loadBookings(false, true), 60000);
    return () => clearInterval(interval);
  }, [loadBookings]));

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshBookings} />}
    >
      <View style={styles.headerRow}>
        <Text style={styles.heading}>Bookings</Text>
        {bookings.length > 0 ? (
          <TouchableOpacity
            accessibilityRole="button"
            style={styles.clearButton}
            onPress={clearVendorBookings}
            disabled={archivingBookings || Boolean(actionBusyId)}
          >
            <Text style={styles.clearButtonText}>{archivingBookings ? 'Clearing…' : 'Clear list'}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <Text style={styles.subtitle}>Guest reservations across your properties.</Text>
      {loading ? <Text style={styles.state}>Loading bookings…</Text> : null}
      {error ? (
        <View style={styles.errorCard}>
          <Text style={styles.error}>{error}</Text>
          <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={() => void loadBookings()}>
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {!loading && !error && bookings.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No bookings yet</Text>
          <Text style={styles.emptyText}>Guest bookings for your properties will appear here.</Text>
        </View>
      ) : null}
      {bookings.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View style={styles.table}>
            <View style={styles.tableHeader}>
              {columns.map((column) => (
                <Text key={column.key} style={[styles.cell, styles.headerCell, { width: column.width }]}>
                  {column.label}
                </Text>
              ))}
            </View>
            {bookings.map((booking) => {
              const checkInPassed = booking.check_in < today
                || (booking.check_in === today && (booking.check_in_time ?? '15:00') <= currentTime);
              const checkOutPassed = booking.check_out < today
                || (booking.check_out === today && (booking.check_out_time ?? '11:00') <= currentTime);
              return (
                <View key={booking.id} style={styles.tableRow}>
                  <Text style={[styles.cell, styles.bookingCode, { width: columns[0].width }]}>{booking.id.slice(0, 8)}</Text>
                  <Text style={[styles.cell, { width: columns[1].width }]}>
                    {booking.guest
                      ? `${booking.guest.name}\n${booking.guest.phone ?? 'No phone'}\n${booking.guest.email}`
                      : 'Contact available after confirmation or payment'}
                  </Text>
                  <Text style={[styles.cell, { width: columns[2].width }]}>
                    {booking.hotels?.name ?? 'Deleted property'}\n{booking.room_type ?? 'Room'}
                  </Text>
                  <Text style={[styles.cell, { width: columns[3].width }]}>{booking.voucher_code ?? '—'}</Text>
                  <Text style={[styles.cell, { width: columns[4].width }]}>{booking.check_in}\n{booking.check_in_time?.slice(0, 5) ?? '—'}</Text>
                  <Text style={[styles.cell, { width: columns[5].width }]}>{booking.check_out}\n{booking.check_out_time?.slice(0, 5) ?? '—'}</Text>
                  <Text style={[styles.cell, { width: columns[6].width }]}>{booking.guests} guests\n{booking.rooms} room(s)</Text>
                  <Text style={[styles.cell, styles.amount, { width: columns[7].width }]}>{formatMoney(booking.total_price)}</Text>
                  <Text style={[styles.cell, { width: columns[8].width }]}>
                    {booking.payment_status.replaceAll('_', ' ')}\n{booking.payment_method === 'pay_at_hotel' ? 'Pay at hotel' : 'Paid online'}
                  </Text>
                  <Text style={[styles.cell, { width: columns[9].width }]}>
                    {formatMoney(booking.commission)}\n{booking.commission_status}
                  </Text>
                  <Text style={[styles.cell, styles.status, { width: columns[10].width }]}>
                    {booking.booking_status.replaceAll('_', ' ')}
                  </Text>
                  <View style={[styles.actionCell, { width: columns[11].width }]}>
                    {booking.booking_status === 'pending' && booking.payment_method === 'pay_at_hotel' ? (
                      <TouchableOpacity
                        style={styles.actionButton}
                        disabled={actionBusyId === booking.id}
                        onPress={() => void updateBookingStatus(booking.id, 'confirmed')}
                        accessibilityRole="button"
                      >
                        <Text style={styles.actionText}>{actionBusyId === booking.id ? 'Saving…' : 'Confirm'}</Text>
                      </TouchableOpacity>
                    ) : null}
                    {booking.booking_status === 'confirmed'
                      && checkInPassed
                      && booking.check_out > today ? (
                        <TouchableOpacity
                          style={styles.noShowButton}
                          disabled={actionBusyId === booking.id}
                          onPress={() => void updateBookingStatus(booking.id, 'no_show')}
                          accessibilityRole="button"
                        >
                          <Text style={styles.noShowText}>{actionBusyId === booking.id ? 'Saving…' : 'Mark no-show'}</Text>
                        </TouchableOpacity>
                      ) : null}
                    {booking.booking_status === 'confirmed'
                      && booking.payment_method === 'pay_at_hotel'
                      && checkOutPassed ? (
                        <TouchableOpacity
                          style={styles.actionButton}
                          disabled={actionBusyId === booking.id}
                          onPress={() => void updateBookingStatus(booking.id, 'checked_out')}
                          accessibilityRole="button"
                        >
                          <Text style={styles.actionText}>{actionBusyId === booking.id ? 'Saving…' : 'Check out & paid'}</Text>
                        </TouchableOpacity>
                      ) : null}
                    {booking.booking_status !== 'pending'
                      && booking.booking_status !== 'confirmed' ? <Text style={styles.muted}>No action</Text> : null}
                  </View>
                </View>
              );
            })}
          </View>
        </ScrollView>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, gap: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  heading: { fontSize: 24, fontWeight: '800', color: '#1F2937' },
  clearButton: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: '#FEF3F2' },
  clearButtonText: { color: '#B42318', fontSize: 11, fontWeight: '800' },
  subtitle: { marginTop: -6, color: '#64748B', fontSize: 12 },
  table: { width: columns.reduce((total, column) => total + column.width, 0), overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, backgroundColor: '#FFFFFF' },
  tableHeader: { flexDirection: 'row', backgroundColor: '#F1F5F9', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  tableRow: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  cell: { paddingHorizontal: 10, paddingVertical: 12, color: '#475569', fontSize: 11, lineHeight: 16, borderRightWidth: 1, borderRightColor: '#F1F5F9' },
  headerCell: { color: '#334155', fontWeight: '800', fontSize: 10, textTransform: 'uppercase' },
  bookingCode: { fontWeight: '800', color: '#1F2937' },
  amount: { fontWeight: '800', color: '#1F2937' },
  status: { fontWeight: '800', color: '#1F2937', textTransform: 'capitalize' },
  actionCell: { padding: 8, gap: 6, alignItems: 'flex-start', justifyContent: 'center' },
  actionButton: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 7, backgroundColor: '#4B5563' },
  actionText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  noShowButton: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 7, backgroundColor: '#FEF3F2' },
  noShowText: { color: '#B42318', fontSize: 11, fontWeight: '800' },
  muted: { color: '#94A3B8', fontSize: 11 },
  state: { color: '#64748B', paddingVertical: 16 },
  errorCard: { padding: 14, gap: 10, borderRadius: 11, backgroundColor: '#FFF7F6' },
  error: { color: '#A64339', fontSize: 12 },
  retry: { alignSelf: 'flex-start', paddingHorizontal: 13, paddingVertical: 8, borderRadius: 8, backgroundColor: '#A84339' },
  retryText: { color: '#FFFFFF', fontWeight: '800', fontSize: 11 },
  empty: { alignItems: 'center', padding: 26, borderRadius: 13, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  emptyTitle: { color: '#1F2937', fontSize: 15, fontWeight: '800' },
  emptyText: { color: '#64748B', fontSize: 12, textAlign: 'center', marginTop: 6 },
});
