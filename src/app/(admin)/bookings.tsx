import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { loadAdminBookings, type AdminBooking } from '@/services/admin';
import type { BookingStatus } from '@/types/database';
import TableRowSkeleton from '@/components/skeletons/TableRowSkeleton';
import useDelayedLoading from '@/hooks/useDelayedLoading';
import { releaseAdminTestBookingFunds, releaseAllAdminTestBookingFunds } from '@/lib/backend';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/auth.store';
import { archiveRecords, loadArchivedRecordIds } from '@/lib/record-archive';
import { confirmDestructiveAction } from '@/lib/confirm-destructive-action';

type BookingFilter = BookingStatus | 'all' | 'unpaid_commissions';
type VendorCommissionSummary = {
  vendor_id: string;
  commission_due: number;
  total_earnings: number;
  can_receive_bookings: boolean;
  users: { fullname: string | null; email: string } | null;
};
const filters: BookingFilter[] = ['pending', 'confirmed', 'checked_out', 'no_show', 'completed', 'cancelled', 'unpaid_commissions', 'all'];
const columns = [
  { key: 'booking', label: 'Booking', width: 110 },
  { key: 'guest', label: 'Customer contact', width: 220 },
  { key: 'hotel', label: 'Hotel', width: 170 },
  { key: 'voucher', label: 'Voucher', width: 120 },
  { key: 'checkin', label: 'Check-in date/time', width: 125 },
  { key: 'checkout', label: 'Check-out date/time', width: 135 },
  { key: 'occupancy', label: 'Guests / rooms', width: 110 },
  { key: 'payment', label: 'Payment', width: 135 },
  { key: 'amount', label: 'Total', width: 125 },
  { key: 'commission', label: 'Commission', width: 145 },
  { key: 'status', label: 'Booking / funds', width: 190 },
  { key: 'actions', label: 'Actions', width: 175 },
] as const;

const formatMoney = (amount: number) =>
  new Intl.NumberFormat('en-SL', { style: 'currency', currency: 'SLL', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount) || 0);

export default function AdminBookingsScreen() {
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const [bookings, setBookings] = useState<AdminBooking[]>([]);
  const [vendorWallets, setVendorWallets] = useState<VendorCommissionSummary[]>([]);
  const [filter, setFilter] = useState<BookingFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyBookingIds, setBusyBookingIds] = useState<string[]>([]);
  const [releasingAll, setReleasingAll] = useState(false);
  const [archivingBookings, setArchivingBookings] = useState(false);
  const showSkeleton = useDelayedLoading(loading);

  const refresh = useCallback(async (pull = false, silent = false) => {
    if (pull) setRefreshing(true);
    else if (!silent) setLoading(true);
    setError(null);
    try {
      const [bookingRows, archivedBookingIds, walletResponse] = await Promise.all([
        loadAdminBookings(filter),
        userId ? loadArchivedRecordIds(userId, 'admin_booking') : Promise.resolve(new Set<string>()),
        supabase
          .from('vendor_wallets')
          .select('vendor_id, commission_due, total_earnings, can_receive_bookings, users(fullname, email)')
          .order('commission_due', { ascending: false }),
      ]);
      if (walletResponse.error) throw walletResponse.error;
      setBookings(bookingRows.filter((booking) => !archivedBookingIds.has(booking.id)));
      setVendorWallets((walletResponse.data ?? []) as VendorCommissionSummary[]);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load bookings.');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [filter, userId]);

  const releaseBooking = async (booking: AdminBooking) => {
    setBusyBookingIds((current) => [...current, booking.id]);
    setError(null);
    setNotice(null);
    try {
      const [release] = await releaseAdminTestBookingFunds(booking.id);
      if (!release) throw new Error('The server did not return the release details.');
      const recipient = release.vendorPhone || release.vendorName || release.vendorId;
      await refresh(true);
      setNotice(`Released ${formatMoney(release.amount)} to vendor ${recipient}.`);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to release TEST funds.');
    } finally {
      setBusyBookingIds((current) => current.filter((id) => id !== booking.id));
    }
  };

  const releaseAllTestBookings = async () => {
    setReleasingAll(true);
    setError(null);
    setNotice(null);
    try {
      const releases = await releaseAllAdminTestBookingFunds();
      const total = releases.reduce((sum, release) => sum + Number(release.amount), 0);
      setNotice(
        releases.length === 0
          ? 'No paid pending TEST bookings are available to release.'
          : `Released ${releases.length} TEST booking(s), totaling ${formatMoney(total)}. Vendors: ${
            [...new Set(releases.map((release) => release.vendorPhone || release.vendorName || release.vendorId))].join(', ')
          }.`,
      );
      await refresh(true);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to release pending TEST funds.');
    } finally {
      setReleasingAll(false);
    }
  };

  const archiveVisibleBookings = () => {
    if (!userId || bookings.length === 0 || archivingBookings || busyBookingIds.length > 0 || releasingAll) return;
    const bookingIds = bookings.map((booking) => booking.id);
    confirmDestructiveAction(
      'Clear these bookings?',
      'These bookings will be hidden from your admin list only. Their records and financial history will be kept.',
      'Clear bookings',
      () => {
        void (async () => {
          setArchivingBookings(true);
          setError(null);
          setNotice(null);
          try {
            await archiveRecords(userId, 'admin_booking', bookingIds);
            setBookings((current) => current.filter((booking) => !bookingIds.includes(booking.id)));
            setNotice(`Archived ${bookingIds.length} booking(s) from your admin list.`);
          } catch (caughtError) {
            setError(caughtError instanceof Error ? caughtError.message : 'Unable to clear bookings.');
          } finally {
            setArchivingBookings(false);
          }
        })();
      },
    );
  };

  useEffect(() => {
    const timeout = setTimeout(() => void refresh(), 0);
    const interval = setInterval(() => void refresh(false, true), 60000);
    return () => {
      clearTimeout(timeout);
      clearInterval(interval);
    };
  }, [refresh]);

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh(true)} />}
    >
      <Text style={styles.heading}>All bookings</Text>
      <View style={styles.actions}>
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.releaseAllButton, (releasingAll || busyBookingIds.length > 0 || archivingBookings) && styles.releaseButtonDisabled]}
          onPress={() => void releaseAllTestBookings()}
          disabled={releasingAll || busyBookingIds.length > 0 || archivingBookings}
        >
          {releasingAll ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
          <Text style={styles.releaseButtonText}>{releasingAll ? 'Releasing TEST funds…' : 'Release All TEST'}</Text>
        </TouchableOpacity>
        {bookings.length > 0 ? (
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.archiveButton, archivingBookings && styles.releaseButtonDisabled]}
            onPress={archiveVisibleBookings}
            disabled={archivingBookings || releasingAll || busyBookingIds.length > 0}
          >
            <Text style={styles.archiveButtonText}>{archivingBookings ? 'Clearing…' : 'Clear visible bookings'}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <View style={styles.filters}>
        {filters.map((item) => (
          <TouchableOpacity
            key={item}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === item }}
            style={[styles.filter, filter === item && styles.filterSelected]}
            onPress={() => setFilter(item)}
          >
            <Text style={[styles.filterText, filter === item && styles.filterTextSelected]}>
              {item === 'all' ? 'All' : item === 'unpaid_commissions' ? 'Unpaid commissions' : item}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {loading && showSkeleton ? <TableRowSkeleton /> : null}
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error}>{error}</Text>
          <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={() => void refresh()}>
            <Text style={styles.buttonText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      <View style={styles.walletPanel}>
        <Text style={styles.walletHeading}>Commission due per vendor</Text>
        {vendorWallets.filter((wallet) => Number(wallet.commission_due) > 0).length === 0 ? (
          <Text style={styles.meta}>No unpaid vendor commissions.</Text>
        ) : vendorWallets.filter((wallet) => Number(wallet.commission_due) > 0).map((wallet) => (
          <View key={wallet.vendor_id} style={styles.walletRow}>
            <Text style={styles.meta}>{wallet.users?.fullname ?? wallet.users?.email ?? wallet.vendor_id}</Text>
            <Text style={styles.walletDue}>{formatMoney(Number(wallet.commission_due))}</Text>
          </View>
        ))}
      </View>
      {!loading && !error && bookings.length === 0 ? <Text style={styles.state}>No bookings match this filter.</Text> : null}
      {!(loading && showSkeleton) && bookings.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View style={styles.table}>
            <View style={styles.tableHeader}>
              {columns.map((column) => (
                <Text key={column.key} style={[styles.cell, styles.headerCell, { width: column.width }]}>
                  {column.label}
                </Text>
              ))}
            </View>
            {bookings.map((booking) => (
              <View key={booking.id} style={styles.tableRow}>
                <View style={[styles.bookingCell, { width: columns[0].width }]}>
                  <Text style={styles.id}>{booking.id.slice(0, 8)}</Text>
                  {booking.is_test || Number(booking.total_price) === 1
                    ? <Text style={styles.testBadge}>TEST</Text>
                    : null}
                </View>
                <Text style={[styles.cell, { width: columns[1].width }]}>
                  {booking.users?.fullname ?? booking.users?.email ?? 'Deleted account'}
                  {'\n'}{booking.users?.phone ?? 'No phone'}
                  {booking.users?.email ? `\n${booking.users.email}` : ''}
                </Text>
                <Text style={[styles.cell, { width: columns[2].width }]}>{booking.hotels?.name ?? 'Hotel unavailable'}</Text>
                <Text style={[styles.cell, { width: columns[3].width }]}>{booking.voucher_code ?? '—'}</Text>
                <Text style={[styles.cell, { width: columns[4].width }]}>{booking.check_in}\n{booking.check_in_time?.slice(0, 5) ?? '—'}</Text>
                <Text style={[styles.cell, { width: columns[5].width }]}>{booking.check_out}\n{booking.check_out_time?.slice(0, 5) ?? '—'}</Text>
                <Text style={[styles.cell, { width: columns[6].width }]}>{booking.guests} guests\n{booking.rooms} room(s)</Text>
                <Text style={[styles.cell, { width: columns[7].width }]}>
                  {booking.payment_status.replaceAll('_', ' ')}\n{booking.payment_method === 'pay_at_hotel' ? 'Pay at hotel' : 'Paid online'}
                </Text>
                <Text style={[styles.cell, styles.amount, { width: columns[8].width }]}>{formatMoney(booking.total_price)}</Text>
                <Text style={[styles.cell, { width: columns[9].width }]}>
                  {formatMoney(booking.commission)}\n{booking.commission_status}
                </Text>
                <Text style={[styles.cell, styles.statusCell, { width: columns[10].width }]}>
                  {booking.booking_status === 'completed' && booking.is_test
                    ? 'Completed (TEST)'
                    : booking.transaction?.status === 'pending_test'
                      ? 'Pending (TEST)'
                      : booking.booking_status.replaceAll('_', ' ')}
                  {'\n'}Funds: {booking.transaction?.vendor_payout_status?.replaceAll('_', ' ') ?? 'not available'}
                </Text>
                <View style={[styles.actionCell, { width: columns[11].width }]}>
                  {booking.is_test
                    && booking.payment_method !== 'pay_at_hotel'
                    && booking.booking_status !== 'completed'
                    && (
                      booking.booking_status === 'pending'
                      || booking.transaction?.status === 'pending_test'
                      || booking.transaction?.vendor_payout_status === 'pending'
                    ) ? (
                    <TouchableOpacity
                      accessibilityRole="button"
                      style={[styles.releaseButton, (busyBookingIds.includes(booking.id) || releasingAll || booking.payment_status !== 'paid') && styles.releaseButtonDisabled]}
                      onPress={() => void releaseBooking(booking)}
                      disabled={busyBookingIds.includes(booking.id) || releasingAll || booking.payment_status !== 'paid'}
                    >
                      {busyBookingIds.includes(booking.id) ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
                      <Text style={styles.releaseButtonText}>
                        {busyBookingIds.includes(booking.id)
                          ? 'Releasing…'
                          : booking.payment_status === 'paid' ? 'Release TEST funds' : 'Awaiting payment'}
                      </Text>
                    </TouchableOpacity>
                  ) : <Text style={styles.muted}>Automatic</Text>}
                </View>
              </View>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  heading: { fontSize: 24, fontWeight: '700', color: '#0F172A' },
  table: { width: columns.reduce((total, column) => total + column.width, 0), overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, backgroundColor: '#FFFFFF' },
  tableHeader: { flexDirection: 'row', backgroundColor: '#F1F5F9', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  tableRow: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  cell: { paddingHorizontal: 10, paddingVertical: 12, color: '#475569', fontSize: 11, lineHeight: 16, borderRightWidth: 1, borderRightColor: '#F1F5F9' },
  headerCell: { color: '#334155', fontWeight: '800', fontSize: 10, textTransform: 'uppercase' },
  bookingCell: { padding: 10, gap: 6, borderRightWidth: 1, borderRightColor: '#F1F5F9' },
  statusCell: { textTransform: 'capitalize', fontWeight: '700' },
  testBadge: { backgroundColor: '#FEF3C7', color: '#92400E', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, fontSize: 10, fontWeight: '900' },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filter: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 20, backgroundColor: '#E2E8F0' },
  filterSelected: { backgroundColor: '#374151' },
  filterText: { color: '#334155', textTransform: 'capitalize', fontWeight: '600' },
  filterTextSelected: { color: '#FFFFFF' },
  state: { color: '#475569', paddingVertical: 16 },
  errorBox: { padding: 12, borderRadius: 10, backgroundColor: '#FEF2F2' },
  error: { color: '#B91C1C' },
  notice: { color: '#166534', backgroundColor: '#DCFCE7', borderRadius: 10, padding: 12, fontWeight: '700' },
  walletPanel: { gap: 8, padding: 14, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' },
  walletHeading: { color: '#0F172A', fontSize: 16, fontWeight: '800' },
  walletRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  walletDue: { color: '#B42318', fontWeight: '800' },
  id: { color: '#64748B', fontSize: 11, fontWeight: '800' },
  meta: { color: '#475569' },
  amount: { color: '#374151', fontWeight: '800' },
  actionCell: { padding: 8, gap: 6, alignItems: 'flex-start', justifyContent: 'center' },
  muted: { color: '#64748B', fontSize: 11 },
  button: { alignSelf: 'flex-start', marginTop: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8, backgroundColor: '#374151' },
  buttonText: { color: '#FFFFFF', fontWeight: '700' },
  releaseAllButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42, paddingHorizontal: 14, borderRadius: 9, backgroundColor: '#15803D' },
  archiveButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 9, backgroundColor: '#FEF3F2' },
  archiveButtonText: { color: '#B42318', fontWeight: '800' },
  releaseButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 14, borderRadius: 8, backgroundColor: '#15803D' },
  releaseButtonDisabled: { opacity: 0.6 },
  releaseButtonText: { color: '#FFFFFF', fontWeight: '800' },
});
