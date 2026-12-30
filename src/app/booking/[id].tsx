import { Ionicons } from '@expo/vector-icons';
import QRCode from 'react-native-qrcode-svg';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createBackendPayment, verifyBackendPayment } from '@/lib/backend';
import { supabase } from '@/lib/supabase';
import { invalidateCached } from '@/lib/query-cache';
import { useLanguage } from '@/i18n/LanguageProvider';
import { createPdfDownload } from '@/lib/reporting';
import { useAuthStore } from '@/store/auth.store';

const HOLD_DURATION_MS = 15 * 60 * 1000;

type BookingRow = {
  id: string;
  hotel_id: string | null;
  booking_status: string | null;
  payment_status: string | null;
  is_test: boolean;
  payment_method: 'monime' | 'pay_at_hotel';
  voucher_code: string | null;
  checked_out_at: string | null;
  total_price: number | null;
  room_type: string | null;
  check_in: string | null;
  check_in_time: string | null;
  check_out: string | null;
  check_out_time: string | null;
  guests: number | null;
  rooms: number | null;
  created_at: string;
};

type GuestReview = {
  id: string;
  rating: number;
  review: string;
  created_at: string;
};

const prettyDate = (value: string | null) => {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

const getNights = (checkIn: string | null, checkOut: string | null) => {
  if (!checkIn || !checkOut) return 0;
  return Math.max(0, Math.round((new Date(`${checkOut}T00:00:00`).getTime() - new Date(`${checkIn}T00:00:00`).getTime()) / 86400000));
};

export default function BookingDetailsScreen() {
  const { t } = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const params = useLocalSearchParams<{
    id: string;
    paymentReference?: string;
    paymentMode?: string;
    authorizationUrl?: string;
    paymentSetupError?: string;
  }>();
  const bookingId = Array.isArray(params.id) ? params.id[0] : params.id;
  const [booking, setBooking] = useState<BookingRow | null>(null);
  const [hotelName, setHotelName] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);
  const [paymentVerifyError, setPaymentVerifyError] = useState<string | null>(null);
  const [paymentNotice] = useState(
    typeof params.paymentSetupError === 'string' ? params.paymentSetupError : null,
  );
  const [paymentAuthorizationUrl, setPaymentAuthorizationUrl] = useState<string | null>(
    typeof params.authorizationUrl === 'string' ? params.authorizationUrl : null,
  );
  const [paymentCode, setPaymentCode] = useState<string | null>(null);
  const [activePaymentReference, setActivePaymentReference] = useState(
    typeof params.paymentReference === 'string' ? params.paymentReference : null,
  );
  const [isTestPayment, setIsTestPayment] = useState(params.paymentMode === 'TEST');
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [downloadingBooking, setDownloadingBooking] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(
    Boolean(params.paymentReference),
  );
  const [now, setNow] = useState(0);
  const [existingReview, setExistingReview] = useState<GuestReview | null>(null);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const loadBooking = useCallback(async () => {
    try {
      const { data, error: fetchError } = await supabase
        .from('bookings')
        .select('id, hotel_id, booking_status, payment_status, is_test, payment_method, voucher_code, checked_out_at, total_price, room_type, check_in, check_in_time, check_out, check_out_time, guests, rooms, created_at')
        .eq('id', bookingId)
        .maybeSingle();
      if (fetchError) throw fetchError;
      const result = data as BookingRow | null;
      setBooking(result);
      setError(null);
      if (result?.hotel_id) {
        const { data: hotel, error: hotelError } = await supabase
          .from('hotels')
          .select('name')
          .eq('id', result.hotel_id)
          .maybeSingle();
        if (hotelError) throw hotelError;
        setHotelName(hotel?.name ?? '');
        if (userId) {
          const { data: reviewData, error: reviewError } = await supabase
            .from('reviews')
            .select('id, rating, review, created_at')
            .eq('user_id', userId)
            .eq('hotel_id', result.hotel_id)
            .maybeSingle();
          if (reviewError) throw reviewError;
          setExistingReview(reviewData as GuestReview | null);
        } else {
          setExistingReview(null);
        }
      }
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load booking');
    } finally {
      setLoading(false);
    }
  }, [bookingId, userId]);

  useFocusEffect(useCallback(() => {
    void loadBooking();
  }, [loadBooking]));

  useEffect(() => {
    if (!activePaymentReference) return;
    let isMounted = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const pollUntil = Date.now() + HOLD_DURATION_MS;
    let retryDelayMs = 5000;
    const verifyPayment = async () => {
      let isTerminal = false;
      try {
        const response = await verifyBackendPayment(activePaymentReference);
        if (!isMounted) return;
        const status = String(response?.data?.status ?? 'pending').toLowerCase();
        setPaymentStatus(status);
        setPaymentVerifyError(null);
        if (['success', 'paid'].includes(status)) {
          invalidateCached('bookings:');
        }
        isTerminal = ['success', 'paid', 'failed', 'refunded'].includes(status);
        if (['failed', 'refunded'].includes(status)) {
          setActivePaymentReference(null);
        }
        await loadBooking();
      } catch (caughtError) {
        if (isMounted) {
          setPaymentVerifyError(caughtError instanceof Error ? caughtError.message : 'Payment verification failed');
        }
      } finally {
        if (isMounted) setVerifyingPayment(false);
      }
      if (isMounted && !isTerminal && Date.now() < pollUntil) {
        retryTimer = setTimeout(() => void verifyPayment(), retryDelayMs);
        if (!isTestPayment) {
          retryDelayMs = Math.min(retryDelayMs * 2, 30000);
        }
      }
    };
    void verifyPayment();
    return () => {
      isMounted = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [activePaymentReference, isTestPayment, loadBooking]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const bookingTotal = Number(booking?.total_price ?? 0);
  const formattedBookingTotal = bookingTotal.toLocaleString('en-SL');
  const paymentLabel = (paymentStatus && ['paid', 'success', 'pending', 'failed'].includes(paymentStatus.toLowerCase())
    ? paymentStatus
    : booking?.payment_status) ?? 'pending';
  const paymentComplete = ['paid', 'success'].includes(paymentLabel.toLowerCase());
  const paymentFailed = ['failed', 'refunded'].includes(paymentLabel.toLowerCase());
  const bookingCancelled = booking?.booking_status?.toLowerCase() === 'cancelled';
  const bookingCheckedOut = booking?.booking_status?.toLowerCase() === 'checked_out';
  const bookingCompleted = booking?.booking_status?.toLowerCase() === 'completed';
  const noShow = booking?.booking_status?.toLowerCase() === 'no_show';
  const bookingConfirmed = !noShow && !bookingCheckedOut && (paymentComplete || booking?.booking_status?.toLowerCase() === 'confirmed');
  const createdAt = booking ? new Date(booking.created_at).getTime() : Number.NaN;
  const holdExpiresAt = createdAt + HOLD_DURATION_MS;
  const holdExpired = booking?.payment_method !== 'pay_at_hotel' && (!Number.isFinite(createdAt) || now >= holdExpiresAt);
  const holdRemaining = Math.max(0, holdExpiresAt - now);
  const holdMinutes = Math.floor(holdRemaining / 60000);
  const holdSeconds = Math.floor((holdRemaining % 60000) / 1000);
  const nights = getNights(booking?.check_in ?? null, booking?.check_out ?? null);
  const canRecoverFailedTestPayment = booking?.payment_status === 'failed'
    && booking.booking_status?.toLowerCase() === 'cancelled'
    && !holdExpired;
  const canPay = booking?.payment_method === 'monime'
    && !paymentComplete
    && !['completed', 'checked_out', 'no_show'].includes(booking?.booking_status?.toLowerCase() ?? '')
    && (!activePaymentReference || (isTestPayment && !paymentCode))
    && (!paymentFailed && !bookingCancelled || canRecoverFailedTestPayment)
    && !noShow
    && !holdExpired
    && !verifyingPayment;

  const submitReview = async () => {
    if (!booking?.hotel_id || !userId || submittingReview || existingReview) return;
    if (reviewRating < 1 || reviewText.trim().length < 10) {
      setError('Choose a rating and write at least 10 characters.');
      return;
    }
    setSubmittingReview(true);
    setError(null);
    try {
      const { data, error: insertError } = await supabase
        .from('reviews')
        .insert({
          user_id: userId,
          hotel_id: booking.hotel_id,
          rating: reviewRating,
          review: reviewText.trim(),
        })
        .select('id, rating, review, created_at')
        .single();
      if (insertError) throw insertError;
      setExistingReview(data as GuestReview);
      setReviewText('');
      setReviewRating(0);
      invalidateCached('hotel:');
      invalidateCached('hotels:home');
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to submit your review.');
    } finally {
      setSubmittingReview(false);
    }
  };

  const downloadBookingDetails = async () => {
    if (!booking || downloadingBooking) return;
    setDownloadingBooking(true);
    setError(null);
    try {
      const status = booking.booking_status?.replaceAll('_', ' ') ?? 'Pending';
      const paymentMethod = booking.payment_method === 'pay_at_hotel'
        ? 'Pay at hotel'
        : 'Monime';
      await createPdfDownload(
        'SL Stay Booking Details',
        hotelName || 'Your hotel stay',
        [
          ['Booking ID', booking.id],
          ['Status', status],
          ['Payment', booking.payment_status ?? 'pending'],
          ['Total', `Le ${Number(booking.total_price ?? 0).toLocaleString('en-SL')}`],
        ],
        [{
          title: 'Booking information',
          headers: ['Detail', 'Information'],
          rows: [
            ['Hotel', hotelName || 'Your hotel stay'],
            ['Room type', booking.room_type ?? 'Room'],
            ['Check-in', `${prettyDate(booking.check_in)} ${booking.check_in_time?.slice(0, 5) ?? ''}`.trim()],
            ['Check-out', `${prettyDate(booking.check_out)} ${booking.check_out_time?.slice(0, 5) ?? ''}`.trim()],
            ['Guests', String(booking.guests ?? 1)],
            ['Rooms', String(booking.rooms ?? 1)],
            ['Payment method', paymentMethod],
            ['Payment status', booking.payment_status ?? 'pending'],
            ['Voucher', booking.voucher_code ?? 'None'],
            ['Booked on', new Date(booking.created_at).toLocaleString('en-SL')],
          ],
        }],
        `sl-stay-booking-${booking.id}.pdf`,
      );
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to download booking details.');
    } finally {
      setDownloadingBooking(false);
    }
  };

  const startPayment = async () => {
    if (!booking || !canPay) return;
    setError(null);
    setPaymentBusy(true);
    try {
      let authorizationUrl = paymentAuthorizationUrl;
      if (!authorizationUrl) {
        const payment = await createBackendPayment({ bookingId: booking.id });
        if (!payment.authorization_url) {
          if (payment.payment_code) {
            setActivePaymentReference(payment.reference);
            setIsTestPayment(payment.mode === 'TEST');
            setPaymentCode(payment.payment_code);
            setVerifyingPayment(true);
            return;
          }
          throw new Error('Monime did not return a checkout URL or test payment code.');
        }
        setActivePaymentReference(payment.reference);
        setIsTestPayment(payment.mode === 'TEST');
        setVerifyingPayment(true);
        authorizationUrl = payment.authorization_url;
        setPaymentAuthorizationUrl(authorizationUrl);
      }
      if (!authorizationUrl) throw new Error('Monime did not return a checkout URL.');
      const checkoutUrl = new URL(authorizationUrl);
      if (checkoutUrl.protocol !== 'https:' && !checkoutUrl.hostname.includes('localhost')) {
        throw new Error('The secure payment URL is invalid. Retry payment.');
      }
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to start payment');
    } finally {
      setPaymentBusy(false);
    }
  };

  if (loading) {
    return <View style={styles.centerScreen}><ActivityIndicator color="#4B5563" /><Text style={styles.centerText}>Loading your booking…</Text></View>;
  }
  if (error && !booking) {
    return <View style={styles.centerScreen}><Ionicons name="alert-circle-outline" size={32} color="#B42318" /><Text style={styles.centerText}>{error}</Text><TouchableOpacity style={styles.secondaryButton} onPress={() => void loadBooking()}><Text style={styles.secondaryButtonText}>Try again</Text></TouchableOpacity></View>;
  }
  if (!booking) {
    return <View style={styles.centerScreen}><Text style={styles.centerText}>Booking not found.</Text><TouchableOpacity style={styles.secondaryButton} onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/bookings'))}><Text style={styles.secondaryButtonText}>Go back</Text></TouchableOpacity></View>;
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.container, { paddingTop: 10, paddingBottom: insets.bottom + 28 }]}
    >
      <TouchableOpacity style={styles.backButton} onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/bookings'))} accessibilityRole="button">
        <Ionicons name="arrow-back" size={20} color="#0F172A" /><Text style={styles.backText}>Back</Text>
      </TouchableOpacity>

      <View style={[styles.statusHero, (paymentComplete || bookingConfirmed || bookingCheckedOut) && styles.statusHeroPaid, (paymentFailed || bookingCancelled || noShow) && styles.statusHeroFailed]}>
        <View style={[styles.statusIcon, (paymentComplete || bookingConfirmed || bookingCheckedOut) && styles.statusIconPaid, (paymentFailed || bookingCancelled || noShow) && styles.statusIconFailed]}>
          <Ionicons
            name={(paymentComplete || bookingConfirmed || bookingCheckedOut) && !noShow ? 'checkmark' : (paymentFailed || bookingCancelled || noShow) ? 'close' : 'card-outline'}
            size={25}
            color={(paymentComplete || bookingConfirmed || bookingCheckedOut) && !noShow ? '#027A48' : (paymentFailed || bookingCancelled || noShow) ? '#B42318' : '#4B5563'}
          />
        </View>
        <Text style={styles.eyebrow}>{bookingCheckedOut ? 'STAY COMPLETE' : booking.payment_method === 'pay_at_hotel' && !bookingCancelled && !noShow ? 'BOOKING RESERVED' : noShow ? 'NO-SHOW RECORDED' : paymentComplete ? 'YOU’RE ALL SET' : bookingConfirmed ? 'RESERVATION CONFIRMED' : bookingCancelled ? 'BOOKING CANCELLED' : paymentFailed ? 'PAYMENT NOT COMPLETED' : 'ALMOST THERE'}</Text>
        <Text style={styles.heading}>{bookingCheckedOut ? 'Checked out' : booking.payment_method === 'pay_at_hotel' && !bookingCancelled && !noShow ? 'Booking Reserved!' : noShow ? 'This booking was marked no-show' : paymentComplete ? t('Booking Successful') : bookingConfirmed ? 'Reservation confirmed' : bookingCancelled ? 'This booking is cancelled' : paymentFailed ? 'Payment failed' : 'Complete your booking'}</Text>
        <Text style={styles.subtitle}>
          {booking.payment_method === 'pay_at_hotel' && !bookingCancelled && !noShow
            ? `You will pay Le ${Number(booking.total_price ?? 0).toLocaleString('en-SL')} cash at hotel. Booking Code: ${booking.id.slice(0, 8).toUpperCase()}`
            : hotelName || `Booking #${booking.id.slice(0, 8).toUpperCase()}`}
        </Text>
      </View>

      {booking.payment_method === 'monime' && !paymentComplete && !paymentFailed && !bookingCancelled ? (
        <View style={[styles.holdBanner, holdExpired && styles.holdExpiredBanner]}>
          <Ionicons name={holdExpired ? 'time-outline' : 'hourglass-outline'} size={19} color={holdExpired ? '#B42318' : '#9A6700'} />
          <View style={styles.holdTextGroup}>
            <Text style={[styles.holdTitle, holdExpired && styles.holdExpiredText]}>
              {holdExpired ? 'Your room hold has expired' : `Room held for ${String(holdMinutes).padStart(2, '0')}:${String(holdSeconds).padStart(2, '0')}`}
            </Text>
            <Text style={[styles.holdSubtitle, holdExpired && styles.holdExpiredText]}>
              {holdExpired ? 'Choose the room and dates again to check current availability.' : 'Finish payment before the timer ends to keep this room.'}
            </Text>
          </View>
        </View>
      ) : null}
      {paymentCode && !paymentComplete && !paymentFailed && !holdExpired ? (
        <View style={styles.qrCard}>
          <Text style={styles.qrTitle}>Monime TEST payment</Text>
          <Text style={styles.qrSubtitle}>This is a sandbox payment code. Monime test mode uses simulated payment rails, so it cannot be redeemed by dialing from a real phone.</Text>
          <Text selectable style={[styles.paymentStateValue, { marginTop: 12, fontSize: 22 }]}>{paymentCode}</Text>
          <Text style={styles.qrSubtitle}>Complete it using Monime’s test/sandbox tools, or switch to a live Monime key for a real payment.</Text>
        </View>
      ) : null}

      <View style={styles.card}>
        <View style={styles.cardHeadingRow}>
          <View><Text style={styles.cardEyebrow}>STAY DETAILS</Text><Text style={styles.cardTitle}>Your reservation</Text></View>
          <View style={[styles.statusPill, (paymentComplete || bookingConfirmed) && styles.paidPill, (paymentFailed || bookingCancelled || noShow) && styles.failedPill]}>
            <View style={[styles.statusDot, (paymentComplete || bookingConfirmed) && styles.paidDot, (paymentFailed || bookingCancelled || noShow) && styles.failedDot]} />
            <Text style={[styles.statusPillText, (paymentComplete || bookingConfirmed || bookingCheckedOut) && styles.paidText, (paymentFailed || bookingCancelled || noShow) && styles.failedText]}>
              {bookingCheckedOut ? 'Checked out' : noShow ? 'No-show' : paymentComplete ? 'Paid' : bookingConfirmed ? 'Confirmed' : bookingCancelled ? 'Cancelled' : paymentFailed ? 'Failed' : 'Pending'}
            </Text>
          </View>
        </View>
        <View style={styles.detailRow}>
          <View style={styles.detailIcon}><Ionicons name="bed-outline" size={17} color="#4B5563" /></View>
          <View style={styles.detailCopy}><Text style={styles.detailLabel}>ROOM TYPE</Text><Text style={styles.detailValue}>{booking.room_type ?? t('Room')}</Text></View>
        </View>
        <View style={styles.detailRow}>
          <View style={styles.detailIcon}><Ionicons name="calendar-outline" size={17} color="#4B5563" /></View>
          <View style={styles.detailCopy}>
            <Text style={styles.detailLabel}>YOUR DATES · {nights} {nights === 1 ? 'NIGHT' : 'NIGHTS'}</Text>
            <Text style={styles.detailValue}>
              {prettyDate(booking.check_in)} {booking.check_in_time?.slice(0, 5) ?? ''}
              {' — '}{prettyDate(booking.check_out)} {booking.check_out_time?.slice(0, 5) ?? ''}
            </Text>
          </View>
        </View>
        <View style={styles.detailRow}>
          <View style={styles.detailIcon}><Ionicons name="people-outline" size={17} color="#4B5563" /></View>
          <View style={styles.detailCopy}><Text style={styles.detailLabel}>GUESTS & ROOMS</Text><Text style={styles.detailValue}>{booking.guests ?? 1} guests · {booking.rooms ?? 1} {booking.rooms === 1 ? 'room' : 'rooms'}</Text></View>
        </View>
        <View style={styles.cardDivider} />
        <View style={styles.totalRow}>
          <View><Text style={styles.totalLabel}>Total price</Text><Text style={styles.totalHint}>Sierra Leonean leones (SLE)</Text></View>
          <Text style={styles.totalAmount}>Le {formattedBookingTotal}</Text>
        </View>
      </View>

      <View style={styles.paymentCard}>
        <View style={styles.paymentHeading}>
          <View style={styles.paymentHeadingIcon}><Ionicons name="shield-checkmark-outline" size={19} color="#4B5563" /></View>
          <View>
            <Text style={styles.paymentTitle}>{booking.payment_method === 'pay_at_hotel' ? 'Pay at the hotel' : 'Secure payment'}</Text>
            <Text style={styles.paymentSubtitle}>{booking.payment_method === 'pay_at_hotel' ? 'Payment is recorded by the hotel at checkout.' : 'Protected checkout powered by Monime'}</Text>
          </View>
        </View>

        {paymentAuthorizationUrl && !paymentComplete && !paymentFailed && !holdExpired ? (
          <View style={styles.qrCard}>
            <Text style={styles.qrTitle}>Scan to pay</Text>
            <Text style={styles.qrSubtitle}>Open the secure Monime checkout with your phone camera.</Text>
            <View style={styles.qrWrap}>
              <QRCode
                value={paymentAuthorizationUrl}
                size={190}
                color="#111827"
                backgroundColor="#FFFFFF"
                ecl="M"
              />
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.qrOpenButton}
              onPress={() => void Linking.openURL(paymentAuthorizationUrl)}
            >
              <Ionicons name="open-outline" size={18} color="#FFFFFF" />
              <Text style={styles.qrOpenButtonText}>Open secure checkout</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        <View style={styles.paymentDivider} />
        <View style={styles.paymentStateRow}>
          <Text style={styles.paymentStateLabel}>{t('Payment')}</Text>
          <Text style={[styles.paymentStateValue, paymentComplete && styles.paidText, paymentFailed && styles.failedText]}>{paymentComplete ? 'Paid' : paymentFailed ? 'Failed' : booking.payment_method === 'pay_at_hotel' ? 'Due at checkout' : paymentStatus === 'pending' ? 'Awaiting payment' : 'Not paid yet'}</Text>
        </View>
      </View>

      {booking.voucher_code ? (
        <View style={styles.voucherCard}>
          <View style={styles.voucherIcon}><Ionicons name="ticket-outline" size={20} color="#4B5563" /></View>
          <View style={styles.voucherCopy}>
            <Text style={styles.voucherLabel}>BOOKING VOUCHER</Text>
            <Text selectable style={styles.voucherCode}>{booking.voucher_code}</Text>
            <Text style={styles.voucherHint}>Show this code to the property when you arrive.</Text>
          </View>
        </View>
      ) : null}

      {(bookingCheckedOut || bookingCompleted) && userId ? (
        <View style={styles.reviewCard}>
          <Text style={styles.reviewTitle}>{existingReview ? 'Your guest review' : 'How was your stay?'}</Text>
          <Text style={styles.reviewSubtitle}>
            {existingReview ? 'Thank you for sharing your experience.' : 'Leave a rating and review for other guests.'}
          </Text>
          {existingReview ? (
            <View style={styles.existingReview}>
              <Text style={styles.reviewStars}>{'★'.repeat(existingReview.rating)}{'☆'.repeat(5 - existingReview.rating)}</Text>
              <Text style={styles.existingReviewText}>{existingReview.review}</Text>
              <Text style={styles.reviewDate}>{new Date(existingReview.created_at).toLocaleDateString('en-SL')}</Text>
            </View>
          ) : (
            <>
              <View style={styles.ratingButtons}>
                {[1, 2, 3, 4, 5].map((rating) => (
                  <TouchableOpacity
                    key={rating}
                    accessibilityRole="button"
                    accessibilityLabel={`${rating} stars`}
                    style={[styles.ratingButton, reviewRating >= rating && styles.ratingButtonActive]}
                    onPress={() => setReviewRating(rating)}
                  >
                    <Ionicons name={reviewRating >= rating ? 'star' : 'star-outline'} size={24} color={reviewRating >= rating ? '#F2B544' : '#94A3B8'} />
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                value={reviewText}
                onChangeText={setReviewText}
                placeholder="Tell other guests about your stay…"
                placeholderTextColor="#94A3B8"
                multiline
                style={styles.reviewInput}
                maxLength={1000}
              />
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.reviewSubmitButton, submittingReview && styles.buttonBusy]}
                onPress={() => void submitReview()}
                disabled={submittingReview}
              >
                {submittingReview ? <ActivityIndicator color="#FFFFFF" /> : <Ionicons name="send-outline" size={17} color="#FFFFFF" />}
                <Text style={styles.reviewSubmitText}>{submittingReview ? 'Submitting…' : 'Submit review'}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      ) : null}

      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Download or print booking details"
        style={[styles.downloadButton, downloadingBooking && styles.buttonBusy]}
        onPress={() => void downloadBookingDetails()}
        disabled={downloadingBooking}
      >
        {downloadingBooking
          ? <ActivityIndicator color="#4B5563" />
          : <Ionicons name="download-outline" size={19} color="#4B5563" />}
        <Text style={styles.downloadButtonText}>
          {downloadingBooking ? 'Preparing booking file…' : 'Download / Print booking details'}
        </Text>
      </TouchableOpacity>

      {paymentComplete || bookingConfirmed ? (
        <TouchableOpacity style={styles.primaryButton} onPress={() => router.replace('/(tabs)/bookings')}>
          <Ionicons name="receipt-outline" size={19} color="#FFFFFF" /><Text style={styles.primaryButtonText}>View my bookings</Text>
        </TouchableOpacity>
      ) : holdExpired && !paymentFailed && !bookingCancelled ? (
        <TouchableOpacity style={styles.primaryButton} onPress={() => router.replace({ pathname: '/booking/new', params: { hotelId: booking.hotel_id ?? '' } })} disabled={!booking.hotel_id}>
          <Ionicons name="refresh-outline" size={19} color="#FFFFFF" /><Text style={styles.primaryButtonText}>Check availability again</Text>
        </TouchableOpacity>
      ) : canPay ? (
        <TouchableOpacity style={[styles.primaryButton, paymentBusy && styles.buttonBusy]} onPress={() => void startPayment()} disabled={paymentBusy}>
          {paymentBusy ? <ActivityIndicator color="#FFFFFF" /> : <Ionicons name="lock-closed-outline" size={19} color="#FFFFFF" />}
          <Text style={styles.primaryButtonText}>{paymentBusy ? 'Opening secure checkout…' : paymentAuthorizationUrl ? 'Continue to payment' : canRecoverFailedTestPayment ? 'Retry payment' : t('Pay')}</Text>
          {!paymentBusy ? <Ionicons name="arrow-forward" size={17} color="#FFFFFF" /> : null}
        </TouchableOpacity>
      ) : null}

      {paymentFailed || bookingCancelled ? (
        <TouchableOpacity style={styles.secondaryButton} onPress={() => booking.hotel_id && router.replace({ pathname: '/booking/new', params: { hotelId: booking.hotel_id } })} disabled={!booking.hotel_id}>
          <Text style={styles.secondaryButtonText}>Book this hotel again</Text>
        </TouchableOpacity>
      ) : null}

      {paymentNotice ? <View style={styles.notice}><Ionicons name="information-circle-outline" size={18} color="#4B5563" /><Text style={styles.noticeText}>{paymentNotice} You can retry while your room hold is active.</Text></View> : null}
      {paymentVerifyError ? <View style={styles.errorNotice}><Ionicons name="warning-outline" size={18} color="#B42318" /><Text style={styles.errorNoticeText}>Payment status could not be verified: {paymentVerifyError}</Text></View> : null}
      {error ? <View style={styles.errorNotice}><Ionicons name="warning-outline" size={18} color="#B42318" /><Text style={styles.errorNoticeText}>{error}</Text></View> : null}
      {verifyingPayment ? <View style={styles.verifying}><ActivityIndicator color="#4B5563" /><Text style={styles.verifyingText}>Verifying your payment securely…</Text></View> : null}
      <Text style={styles.footerNote}>{booking.payment_method === 'pay_at_hotel' ? 'Your voucher is issued once the hotel confirms the reservation.' : 'Your room is only confirmed once payment is complete.'}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F5F8FA' },
  container: { paddingHorizontal: 20, gap: 14 },
  centerScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 28, backgroundColor: '#F5F8FA' },
  centerText: { color: '#475569', textAlign: 'center', fontSize: 14, lineHeight: 21 },
  backButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 8, paddingRight: 10 },
  backText: { color: '#334155', fontSize: 14, fontWeight: '600' },
  statusHero: { alignItems: 'center', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 20, backgroundColor: '#F3F4F6' },
  statusHeroPaid: { backgroundColor: '#ECFDF3' },
  statusHeroFailed: { backgroundColor: '#FEF3F2' },
  statusIcon: { width: 48, height: 48, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F3F4F6', marginBottom: 11 },
  statusIconPaid: { backgroundColor: '#D1FADF' },
  statusIconFailed: { backgroundColor: '#FEE4E2' },
  eyebrow: { color: '#4B5563', fontSize: 9, fontWeight: '800', letterSpacing: 1.5 },
  heading: { color: '#1F2937', fontSize: 23, fontWeight: '800', marginTop: 4, textAlign: 'center' },
  subtitle: { color: '#64748B', fontSize: 13, marginTop: 4 },
  holdBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFFAEB', borderColor: '#FDE68A', borderWidth: 1, borderRadius: 15, padding: 13 },
  holdExpiredBanner: { backgroundColor: '#FEF3F2', borderColor: '#FECDCA' },
  holdTextGroup: { flex: 1 },
  holdTitle: { color: '#854A0E', fontSize: 12, fontWeight: '800' },
  holdSubtitle: { color: '#8A6A30', fontSize: 10, lineHeight: 15, marginTop: 3 },
  holdExpiredText: { color: '#B42318' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 19, borderWidth: 1, borderColor: '#E5E7EB', padding: 16 },
  cardHeadingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 13, marginBottom: 1, borderBottomWidth: 1, borderBottomColor: '#EDF2F4' },
  cardEyebrow: { color: '#94A3B8', fontSize: 9, fontWeight: '800', letterSpacing: 1.2 },
  cardTitle: { color: '#1F2937', fontSize: 16, fontWeight: '800', marginTop: 3 },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FFFAEB', borderRadius: 20, paddingVertical: 6, paddingHorizontal: 9 },
  paidPill: { backgroundColor: '#ECFDF3' },
  failedPill: { backgroundColor: '#FEF3F2' },
  statusDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#F79009' },
  paidDot: { backgroundColor: '#12B76A' },
  failedDot: { backgroundColor: '#F04438' },
  statusPillText: { color: '#B54708', fontSize: 10, fontWeight: '800' },
  paidText: { color: '#027A48' },
  failedText: { color: '#B42318' },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 15 },
  detailIcon: { width: 35, height: 35, borderRadius: 11, backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center' },
  detailCopy: { flex: 1 },
  detailLabel: { color: '#94A3B8', fontSize: 8, fontWeight: '800', letterSpacing: 1 },
  detailValue: { color: '#374151', fontSize: 12, fontWeight: '600', marginTop: 4 },
  cardDivider: { height: 1, backgroundColor: '#EDF2F4', marginTop: 16, marginBottom: 13 },
  totalRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  totalLabel: { color: '#1F2937', fontSize: 13, fontWeight: '800' },
  totalHint: { color: '#94A3B8', fontSize: 9, marginTop: 3 },
  totalAmount: { color: '#4B5563', fontSize: 20, fontWeight: '800' },
  paymentCard: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E5E7EB', padding: 15 },
  qrCard: { alignItems: 'center', gap: 10, backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E5E7EB', padding: 18 },
  qrTitle: { color: '#111827', fontSize: 18, fontWeight: '800' },
  qrSubtitle: { color: '#64748B', fontSize: 12, textAlign: 'center' },
  qrWrap: { marginVertical: 4, padding: 12, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E7EB' },
  qrOpenButton: { minHeight: 44, width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 10, backgroundColor: '#374151' },
  qrOpenButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  paymentHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  paymentHeadingIcon: { width: 37, height: 37, borderRadius: 12, backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center' },
  paymentTitle: { color: '#1F2937', fontSize: 13, fontWeight: '800' },
  paymentSubtitle: { color: '#94A3B8', fontSize: 10, marginTop: 3 },
  paymentDivider: { height: 1, backgroundColor: '#EDF2F4', marginVertical: 13 },
  paymentStateRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  paymentStateLabel: { color: '#64748B', fontSize: 11 },
  paymentStateValue: { color: '#B54708', fontSize: 11, fontWeight: '800' },
  testPendingText: { color: '#B54708' },
  voucherCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 15, borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 14, backgroundColor: '#F3F4F6' },
  voucherIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#F3F4F6' },
  voucherCopy: { flex: 1 },
  voucherLabel: { color: '#4B5563', fontSize: 9, fontWeight: '900', letterSpacing: 0.6 },
  voucherCode: { marginTop: 4, color: '#1F2937', fontSize: 19, fontWeight: '900', letterSpacing: 0.5 },
  voucherHint: { marginTop: 3, color: '#64748B', fontSize: 10 },
  primaryButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, backgroundColor: '#4B5563', borderRadius: 15, paddingVertical: 16, shadowColor: '#4B5563', shadowOpacity: 0.16, shadowRadius: 9, shadowOffset: { width: 0, height: 5 }, elevation: 3 },
  buttonBusy: { opacity: 0.75 },
  primaryButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  secondaryButton: { alignItems: 'center', justifyContent: 'center', paddingVertical: 13, borderRadius: 13, borderWidth: 1, borderColor: '#C9DADD', backgroundColor: '#FFFFFF' },
  secondaryButtonText: { color: '#4B5563', fontSize: 12, fontWeight: '800' },
  downloadButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 48, paddingVertical: 13, borderRadius: 13, borderWidth: 1, borderColor: '#C9DADD', backgroundColor: '#FFFFFF' },
  downloadButtonText: { color: '#4B5563', fontSize: 12, fontWeight: '800' },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 13, backgroundColor: '#F3F4F6' },
  noticeText: { flex: 1, color: '#49616B', fontSize: 11, lineHeight: 17 },
  errorNotice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 13, backgroundColor: '#FEF3F2' },
  errorNoticeText: { flex: 1, color: '#B42318', fontSize: 11, lineHeight: 17 },
  verifying: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  verifyingText: { color: '#64748B', fontSize: 11 },
  footerNote: { color: '#94A3B8', fontSize: 10, textAlign: 'center', paddingBottom: 4 },
  reviewCard: { padding: 16, borderWidth: 1, borderColor: '#DCE6E7', borderRadius: 16, backgroundColor: '#FFFFFF' },
  reviewTitle: { color: '#1F2937', fontSize: 16, fontWeight: '800' },
  reviewSubtitle: { color: '#64748B', fontSize: 11, lineHeight: 17, marginTop: 4 },
  ratingButtons: { flexDirection: 'row', gap: 7, marginTop: 14 },
  ratingButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: '#F3F4F6' },
  ratingButtonActive: { backgroundColor: '#FFF7E4' },
  reviewInput: { minHeight: 92, marginTop: 12, padding: 12, borderWidth: 1, borderColor: '#DCE6E7', borderRadius: 12, backgroundColor: '#F8FAFC', color: '#1F2937', fontSize: 12, textAlignVertical: 'top' },
  reviewSubmitButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 12, borderRadius: 11, backgroundColor: '#4B5563' },
  reviewSubmitText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  existingReview: { marginTop: 14, padding: 13, borderRadius: 12, backgroundColor: '#F8FAFC' },
  reviewStars: { color: '#F2B544', fontSize: 18, letterSpacing: 2 },
  existingReviewText: { color: '#374151', fontSize: 12, lineHeight: 18, marginTop: 8 },
  reviewDate: { color: '#94A3B8', fontSize: 9, marginTop: 8 },
});
