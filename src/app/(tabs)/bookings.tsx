import { Ionicons } from '@expo/vector-icons';
import { Link, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  Alert,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useAuthStore } from '@/store/auth.store';
import { useLanguage } from '@/i18n/LanguageProvider';
import { supabase } from '@/lib/supabase';
import { getCached, invalidateCached, loadCached } from '@/lib/query-cache';
import { archiveRecords, loadArchivedRecordIds } from '@/lib/record-archive';
import { confirmDestructiveAction } from '@/lib/confirm-destructive-action';
import { createPdfDownload } from '@/lib/reporting';

type BookingRow = {
  id: string;
  hotel_id: string;
  booking_status: string;
  payment_status: string;
  payment_method: 'monime' | 'pay_at_hotel';
  voucher_code: string | null;
  total_price: number;
  check_in: string;
  check_in_time: string | null;
  check_out: string;
  check_out_time: string | null;
  created_at: string;
  hotels: { name: string; city: string } | null;
};

type BookingDetailRow = {
  id: string;
  booking_status: string;
  payment_status: string;
  payment_method: 'monime' | 'pay_at_hotel';
  voucher_code: string | null;
  total_price: number;
  room_type: string | null;
  check_in: string;
  check_in_time: string | null;
  check_out: string;
  check_out_time: string | null;
  guests: number | null;
  rooms: number | null;
  created_at: string;
};

type TabName = 'active' | 'past' | 'cancelled';

const tabs: { key: TabName; label: string }[] = [
  { key: 'active', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
  { key: 'cancelled', label: 'Cancelled' },
];

const formatDate = (value: string) =>
  new Date(`${value}T00:00:00`).toLocaleDateString('en', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

const formatMoney = (value: number) =>
  new Intl.NumberFormat('en-SL', {
    style: 'currency',
    currency: 'SLE',
    maximumFractionDigits: 0,
  }).format(Number(value) || 0);

const formatDateTime = (value: string) =>
  new Date(value).toLocaleString('en-SL', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const isPastDate = (value: string) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(`${value}T00:00:00`) < today;
};

const getErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
};

export default function BookingsScreen() {
  const { t } = useLanguage();
  const router = useRouter();
  const session = useAuthStore((state) => state.session);
  const userId = session?.user.id;
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabName>('active');
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [archivingCancelled, setArchivingCancelled] = useState(false);

  const loadBookings = useCallback(async (pull = false) => {
    const cacheKey = `bookings:${userId ?? ''}`;
    if (pull) setRefreshing(true);
    else if (userId && !getCached<BookingRow[]>(cacheKey)) setLoading(true);
    setError(null);

    if (!userId) {
      setBookings([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    try {
      const data = await loadCached(cacheKey, async () => {
        const [{ data: rows, error: fetchError }, archivedIds] = await Promise.all([
          supabase
            .from('bookings')
            .select('id, hotel_id, booking_status, payment_status, payment_method, voucher_code, total_price, check_in, check_in_time, check_out, check_out_time, created_at, hotels(name, city)')
            .eq('user_id', userId)
            .order('created_at', { ascending: false }),
          loadArchivedRecordIds(userId, 'customer_booking'),
        ]);
        if (fetchError) throw fetchError;
        return ((rows ?? []) as BookingRow[]).filter((row: BookingRow) => !archivedIds.has(row.id));
      }, 20000, pull);
      setBookings(data);
    } catch (caughtError) {
      setError(getErrorMessage(caughtError, 'Unable to load your bookings.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  const refreshBookings = useCallback(() => {
    if (userId) invalidateCached(`bookings:${userId}`);
    void loadBookings(true);
  }, [loadBookings, userId]);

  useFocusEffect(useCallback(() => {
    if (userId) invalidateCached(`bookings:${userId}`);
    void loadBookings();
  }, [loadBookings, userId]));

  const performCancellation = async (booking: BookingRow) => {
    setCancellingId(booking.id);
    setError(null);
    try {
      const { error: cancelError } = await supabase.rpc('cancel_guest_booking', {
        p_booking_id: booking.id,
      });
      if (cancelError) throw cancelError;

      setBookings((current) => current.map((item) =>
        item.id === booking.id ? { ...item, booking_status: 'cancelled' } : item,
      ));
      invalidateCached(`bookings:${userId ?? ''}`);
      setActiveTab('cancelled');
      void loadBookings(true);
    } catch (caughtError) {
      setError(getErrorMessage(caughtError, 'Unable to cancel this booking.'));
    } finally {
      setCancellingId(null);
    }
  };

  const cancelBooking = (booking: BookingRow) => {
    const message = 'This will cancel your reservation and release the room for other guests.';
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') {
        setError('Booking cancellation is unavailable in this browser context.');
        return;
      }
      if (window.confirm(`Cancel this booking?\n\n${message}`)) {
        void performCancellation(booking);
      }
      return;
    }

    Alert.alert(
      'Cancel this booking?',
      message,
      [
        { text: 'Keep booking', style: 'cancel' },
        {
          text: 'Cancel booking',
          style: 'destructive',
          onPress: () => void performCancellation(booking),
        },
      ],
      { cancelable: true },
    );
  };

  const clearCancelledBookings = () => {
    if (!userId || archivingCancelled) return;
    const cancelledIds = bookings
      .filter((booking) => booking.booking_status === 'cancelled')
      .map((booking) => booking.id);
    if (cancelledIds.length === 0) return;

    confirmDestructiveAction(
      'Clear cancelled bookings?',
      'These bookings will be hidden from your list. Their records will be kept.',
      'Clear cancelled',
      () => {
        void (async () => {
          setArchivingCancelled(true);
          setError(null);
          try {
            await archiveRecords(userId, 'customer_booking', cancelledIds);
            invalidateCached(`bookings:${userId}`);
            setBookings((current) => current.filter((booking) => !cancelledIds.includes(booking.id)));
          } catch (caughtError) {
            setError(getErrorMessage(caughtError, 'Unable to clear cancelled bookings.'));
          } finally {
            setArchivingCancelled(false);
          }
        })();
      },
    );
  };

  const downloadBooking = async (booking: BookingRow) => {
    setDownloadingId(booking.id);
    setError(null);
    try {
      const { data, error: fetchError } = await supabase
        .from('bookings')
        .select('id, booking_status, payment_status, payment_method, voucher_code, total_price, room_type, check_in, check_in_time, check_out, check_out_time, guests, rooms, created_at')
        .eq('id', booking.id)
        .maybeSingle();
      if (fetchError) throw fetchError;
      const detail = data as BookingDetailRow | null;
      if (!detail) throw new Error('Booking details were not found.');

      const checkInTime = detail.check_in_time?.slice(0, 5) ?? '';
      const checkOutTime = detail.check_out_time?.slice(0, 5) ?? '';
      const paymentMethod = detail.payment_method === 'pay_at_hotel'
        ? 'Pay at hotel'
        : 'Monime';

      await createPdfDownload(
        'SL Stay Booking Details',
        booking.hotels?.name ?? 'Your hotel stay',
        [
          ['Booking ID', detail.id],
          ['Status', detail.booking_status.replaceAll('_', ' ')],
          ['Payment', detail.payment_status],
          ['Total', formatMoney(detail.total_price)],
        ],
        [{
          title: 'Booking information',
          headers: ['Detail', 'Information'],
          rows: [
            ['Hotel', booking.hotels?.name ?? 'Your hotel stay'],
            ['Location', booking.hotels?.city ?? 'Sierra Leone'],
            ['Room type', detail.room_type ?? 'Room'],
            ['Check-in', `${formatDate(detail.check_in)} ${checkInTime}`.trim()],
            ['Check-out', `${formatDate(detail.check_out)} ${checkOutTime}`.trim()],
            ['Guests', String(detail.guests ?? 1)],
            ['Rooms', String(detail.rooms ?? 1)],
            ['Payment method', paymentMethod],
            ['Payment status', detail.payment_status],
            ['Voucher', detail.voucher_code ?? 'None'],
            ['Booked on', formatDateTime(detail.created_at)],
          ],
        }],
        `sl-stay-booking-${booking.id}.pdf`,
      );
    } catch (caughtError) {
      setError(getErrorMessage(caughtError, 'Unable to download this booking.'));
    } finally {
      setDownloadingId(null);
    }
  };

  const visibleBookings = bookings.filter((booking) => {
    if (activeTab === 'cancelled') return booking.booking_status === 'cancelled';
    if (booking.booking_status === 'cancelled') return false;
    if (activeTab === 'past') {
      return ['completed', 'checked_out', 'no_show'].includes(booking.booking_status) || isPastDate(booking.check_out);
    }
    return (booking.booking_status === 'pending' || booking.booking_status === 'confirmed')
      && !isPastDate(booking.check_out);
  });

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshBookings} />}
      >
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>YOUR TRAVEL</Text>
            <Text style={styles.title}>{t('Trips')}</Text>
            <Text style={styles.subtitle}>{t('All your stays, together in one place.')}</Text>
          </View>
          <View style={styles.headerIcon}>
            <Ionicons name="briefcase-outline" size={23} color="#4B5563" />
          </View>
        </View>

        <View style={styles.filterBar}>
          {tabs.map((tab) => {
            const selected = activeTab === tab.key;
            const count = bookings.filter((booking) => {
              if (tab.key === 'cancelled') return booking.booking_status === 'cancelled';
              if (booking.booking_status === 'cancelled') return false;
              if (tab.key === 'past') {
                return ['completed', 'checked_out', 'no_show'].includes(booking.booking_status) || isPastDate(booking.check_out);
              }
              return (booking.booking_status === 'pending' || booking.booking_status === 'confirmed')
                && !isPastDate(booking.check_out);
            }).length;

            return (
              <TouchableOpacity
                key={tab.key}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[styles.filterButton, selected && styles.filterButtonSelected]}
                onPress={() => setActiveTab(tab.key)}
              >
                <Text style={[styles.filterText, selected && styles.filterTextSelected]}>
                  {tab.key === 'active' ? t('Upcoming') : tab.key === 'past' ? t('Past') : t('Cancelled')}
                </Text>
                <View style={[styles.countBadge, selected && styles.countBadgeSelected]}>
                  <Text style={[styles.countText, selected && styles.countTextSelected]}>{count}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        {loading ? (
          <View style={styles.stateCard}>
            <Ionicons name="hourglass-outline" size={22} color="#4B5563" />
            <Text style={styles.stateText}>{t('Loading your trips')}…</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.errorCard}>
            <View style={styles.errorIcon}><Ionicons name="alert-circle-outline" size={19} color="#B42318" /></View>
            <View style={styles.errorCopy}>
              <Text style={styles.errorTitle}>{t('Bookings unavailable')}</Text>
              <Text style={styles.errorText}>{error}</Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void loadBookings()}
              style={styles.retryButton}
            >
              <Text style={styles.retryText}>{t('Retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {!loading && !error && visibleBookings.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyArtwork}>
              <View style={styles.artworkCircle}>
                <Ionicons name="bed-outline" size={38} color="#4B5563" />
              </View>
              <View style={styles.artworkSparkle}><Ionicons name="sparkles" size={15} color="#C7892E" /></View>
              <View style={styles.artworkDot} />
            </View>
            <Text style={styles.emptyTitle}>
              {session
                ? activeTab === 'active'
                  ? t('Your next stay is waiting')
                  : activeTab === 'past'
                    ? t('Past stays')
                    : t('Cancelled stays')
                : t('Your trips start here')}
            </Text>
            <Text style={styles.emptyText}>
              {session
                ? activeTab === 'active'
                  ? t('When you book a stay, the details and updates will be right here.')
                  : activeTab === 'past'
                    ? t('You don’t have any past bookings yet.')
                    : t('You don’t have any cancelled bookings yet.')
                : t('Sign in to keep your bookings organized, or explore stays to plan your next trip.')}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.primaryButton}
              onPress={() => router.push(session ? '/search' : '/login')}
            >
              <Text style={styles.primaryButtonText}>{session ? t('Explore stays') : t('Sign in')}</Text>
              <Ionicons name="arrow-forward" size={16} color="#FFFFFF" />
            </TouchableOpacity>
            {!session ? (
              <TouchableOpacity
                accessibilityRole="button"
                style={styles.textButton}
                onPress={() => router.push('/search')}
              >
                <Text style={styles.textButtonText}>{t('Browse hotels first')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {!loading && !error && visibleBookings.length > 0 ? (
          <View style={styles.list}>
            <View style={styles.listHeading}>
              <View>
                <Text style={styles.listTitle}>
                  {activeTab === 'active' ? t('Upcoming stays') : activeTab === 'past' ? t('Past stays') : t('Cancelled stays')}
                </Text>
                <Text style={styles.listSubtitle}>
                  {visibleBookings.length} {visibleBookings.length === 1 ? t('reservation') : t('reservations')}
                </Text>
              </View>
              <View style={styles.listActions}>
                {activeTab === 'cancelled' ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    style={styles.clearButton}
                    onPress={clearCancelledBookings}
                    disabled={archivingCancelled}
                  >
                    <Text style={styles.clearButtonText}>{archivingCancelled ? `${t('Clearing')}…` : t('Clear cancelled')}</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  accessibilityRole="button"
                  style={styles.exploreButton}
                  onPress={() => router.push('/search')}
                >
                  <Ionicons name="add" size={16} color="#4B5563" />
                  <Text style={styles.exploreButtonText}>{t('Find a stay')}</Text>
                </TouchableOpacity>
              </View>
            </View>

            {visibleBookings.map((booking) => {
              const cancelled = booking.booking_status === 'cancelled';
              const paid = booking.payment_status === 'paid';
              const confirmed = paid || booking.booking_status === 'confirmed';
              const cancellable = !cancelled
                && !paid
                && ['pending', 'confirmed'].includes(booking.booking_status);
              return (
                <View key={booking.id} style={styles.bookingCard}>
                  <Link href={{ pathname: '/booking/[id]', params: { id: booking.id } }} asChild>
                    <TouchableOpacity style={styles.bookingCardMain} activeOpacity={0.86}>
                      <View style={styles.hotelIcon}>
                        <Ionicons name="bed-outline" size={21} color="#4B5563" />
                      </View>
                      <View style={styles.bookingDetails}>
                        <View style={styles.bookingTitleRow}>
                          <Text style={styles.hotelName} numberOfLines={1}>
                            {booking.hotels?.name ?? t('Your hotel stay')}
                          </Text>
                          <View style={[
                            styles.statusBadge,
                            cancelled ? styles.cancelledBadge : styles.confirmedBadge,
                          ]}>
                            <Text style={[
                              styles.statusText,
                              cancelled ? styles.cancelledText : styles.confirmedText,
                            ]}>
                              {booking.booking_status === 'cancelled'
                                ? t('Cancelled')
                                : confirmed
                                  ? t('Confirmed')
                                  : booking.booking_status === 'pending'
                                    ? t('Pending')
                                    : booking.booking_status.replaceAll('_', ' ')}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.hotelLocation}>
                          <Ionicons name="location-outline" size={12} color="#9CA3AF" /> {booking.hotels?.city ?? 'Sierra Leone'}
                        </Text>
                        <View style={styles.dateRow}>
                          <Ionicons name="calendar-outline" size={14} color="#4B5563" />
                          <Text style={styles.dateText}>
                            {formatDate(booking.check_in)} {booking.check_in_time?.slice(0, 5) ?? ''}
                            {' – '}{formatDate(booking.check_out)} {booking.check_out_time?.slice(0, 5) ?? ''}
                          </Text>
                        </View>
                        <View style={styles.bookingFooter}>
                          <View style={[styles.paymentBadge, paid ? styles.paidBadge : styles.unpaidBadge]}>
                            <View style={[styles.paymentDot, paid ? styles.paidDot : styles.unpaidDot]} />
                            <Text style={[styles.paymentText, paid ? styles.paidText : styles.unpaidText]}>
                              {booking.payment_method === 'pay_at_hotel' && !paid ? t('pay at hotel') : booking.payment_status === 'paid' ? t('Paid') : booking.payment_status === 'failed' ? t('Failed') : t('Pending')}
                            </Text>
                          </View>
                          <Text style={styles.price}>{formatMoney(booking.total_price)}</Text>
                        </View>
                        {booking.voucher_code ? <Text style={styles.voucher}>{t('Voucher')} {booking.voucher_code}</Text> : null}
                      </View>
                      <Ionicons name="chevron-forward" size={17} color="#9AA8AD" />
                    </TouchableOpacity>
                  </Link>
                  <View style={styles.cardActions}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Download booking details for ${booking.hotels?.name ?? 'this hotel'}`}
                      style={[styles.downloadButton, cancellable && styles.downloadButtonWithCancel]}
                      onPress={() => void downloadBooking(booking)}
                      disabled={downloadingId === booking.id}
                    >
                      <Ionicons
                        name={downloadingId === booking.id ? 'hourglass-outline' : 'download-outline'}
                        size={16}
                        color="#4B5563"
                      />
                      <Text style={styles.downloadButtonText}>
                        {downloadingId === booking.id ? 'Preparing…' : 'Download / Print'}
                      </Text>
                    </TouchableOpacity>
                    {cancellable ? (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Cancel booking at ${booking.hotels?.name ?? 'this hotel'}`}
                        style={styles.cancelButton}
                        onPress={() => cancelBooking(booking)}
                        disabled={cancellingId === booking.id}
                      >
                        <Ionicons
                          name={cancellingId === booking.id ? 'hourglass-outline' : 'close-circle-outline'}
                          size={16}
                          color="#B42318"
                        />
                        <Text style={styles.cancelButtonText}>
                          {cancellingId === booking.id ? 'Cancelling…' : 'Cancel booking'}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F5F7F8',
  },
  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 860,
    alignSelf: 'center',
    padding: 22,
    paddingBottom: 36,
    gap: 19,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
  },
  headerCopy: {
    flex: 1,
  },
  eyebrow: {
    color: '#4B5563',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 1.4,
  },
  title: {
    color: '#1F2937',
    fontSize: 30,
    fontWeight: '900',
    marginTop: 5,
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 4,
  },
  headerIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3F4F6',
  },
  filterBar: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 13,
    backgroundColor: '#E9EFF0',
  },
  filterButton: {
    flex: 1,
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  filterButtonSelected: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#1F2937',
    shadowOpacity: 0.07,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  filterText: {
    color: '#72848D',
    fontSize: 11,
    fontWeight: '700',
  },
  filterTextSelected: {
    color: '#1F2937',
    fontWeight: '800',
  },
  countBadge: {
    minWidth: 19,
    height: 19,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: '#DDE6E8',
  },
  countBadgeSelected: {
    backgroundColor: '#F3F4F6',
  },
  countText: {
    color: '#71838B',
    fontSize: 9,
    fontWeight: '800',
  },
  countTextSelected: {
    color: '#4B5563',
  },
  stateCard: {
    minHeight: 160,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  stateText: {
    color: '#64748B',
    fontSize: 12,
  },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#F5D6D3',
    borderRadius: 13,
    backgroundColor: '#FFF7F6',
  },
  errorIcon: {
    width: 33,
    height: 33,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: '#FDEAE8',
  },
  errorCopy: {
    flex: 1,
  },
  errorTitle: {
    color: '#8F241C',
    fontSize: 11,
    fontWeight: '800',
  },
  errorText: {
    color: '#A64339',
    fontSize: 10,
    lineHeight: 15,
    marginTop: 3,
  },
  retryButton: {
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#A84339',
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  emptyCard: {
    flex: 1,
    minHeight: 370,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 25,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 17,
    backgroundColor: '#FFFFFF',
  },
  emptyArtwork: {
    width: 124,
    height: 124,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 17,
  },
  artworkCircle: {
    width: 100,
    height: 100,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 50,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#F3F4F6',
  },
  artworkSparkle: {
    position: 'absolute',
    top: 10,
    right: 9,
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: '#FFF3DB',
  },
  artworkDot: {
    position: 'absolute',
    bottom: 14,
    left: 7,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: '#F2B544',
  },
  emptyTitle: {
    color: '#1F2937',
    fontSize: 18,
    fontWeight: '900',
    textAlign: 'center',
  },
  emptyText: {
    maxWidth: 390,
    color: '#94A3B8',
    fontSize: 12,
    lineHeight: 19,
    marginTop: 8,
    textAlign: 'center',
  },
  primaryButton: {
    minHeight: 45,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 20,
    paddingHorizontal: 18,
    borderRadius: 11,
    backgroundColor: '#4B5563',
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  textButton: {
    padding: 12,
  },
  textButtonText: {
    color: '#4B5563',
    fontSize: 11,
    fontWeight: '800',
  },
  list: {
    gap: 11,
  },
  listHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  listActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  listTitle: {
    color: '#1F2937',
    fontSize: 15,
    fontWeight: '800',
  },
  listSubtitle: {
    color: '#94A3B8',
    fontSize: 10,
    marginTop: 4,
  },
  exploreButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 9,
    backgroundColor: '#F3F4F6',
  },
  exploreButtonText: {
    color: '#4B5563',
    fontSize: 10,
    fontWeight: '800',
  },
  clearButton: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 9, backgroundColor: '#FEF3F2' },
  clearButtonText: { color: '#B42318', fontSize: 10, fontWeight: '800' },
  bookingCard: {
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  bookingCardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    padding: 14,
  },
  cancelButton: {
    minHeight: 40,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FFFAFA',
  },
  cancelButtonText: {
    color: '#B42318',
    fontSize: 11,
    fontWeight: '800',
  },
  cardActions: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
  },
  downloadButton: {
    minHeight: 40,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#F8FAFC',
  },
  downloadButtonWithCancel: {
    borderRightWidth: 1,
    borderRightColor: '#E5E7EB',
  },
  downloadButtonText: {
    color: '#4B5563',
    fontSize: 11,
    fontWeight: '800',
  },
  hotelIcon: {
    width: 45,
    height: 45,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 13,
    backgroundColor: '#F3F4F6',
  },
  bookingDetails: {
    flex: 1,
    minWidth: 0,
  },
  bookingTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  hotelName: {
    flex: 1,
    color: '#1F2937',
    fontSize: 12,
    fontWeight: '800',
  },
  hotelLocation: {
    color: '#9CA3AF',
    fontSize: 10,
    marginTop: 4,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 8,
  },
  confirmedBadge: {
    backgroundColor: '#E8F5EC',
  },
  cancelledBadge: {
    backgroundColor: '#FDEAE8',
  },
  statusText: {
    fontSize: 8,
    fontWeight: '800',
    textTransform: 'capitalize',
  },
  confirmedText: {
    color: '#2B8051',
  },
  cancelledText: {
    color: '#B42318',
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  dateText: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '600',
  },
  bookingFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  paymentBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 8,
  },
  paidBadge: {
    backgroundColor: '#F3F4F6',
  },
  unpaidBadge: {
    backgroundColor: '#FFF3E5',
  },
  paymentDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  paidDot: {
    backgroundColor: '#4B5563',
  },
  unpaidDot: {
    backgroundColor: '#C47A2C',
  },
  paymentText: {
    fontSize: 8,
    fontWeight: '800',
    textTransform: 'capitalize',
  },
  paidText: {
    color: '#4B5563',
  },
  unpaidText: {
    color: '#AE6B20',
  },
  price: {
    color: '#1F2937',
    fontSize: 12,
    fontWeight: '900',
  },
  voucher: {
    marginTop: 7,
    color: '#4B5563',
    fontSize: 11,
    fontWeight: '800',
  },
});
