import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { verifyBackendPaymentByGet, type PaymentBooking } from '@/lib/backend';
import { invalidateCached } from '@/lib/query-cache';
import { supabase } from '@/lib/supabase';

type PaymentState = 'confirming' | 'paid' | 'pending' | 'failed';

const getQueryValue = (params: ReturnType<typeof useLocalSearchParams>, ...keys: string[]) => {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
      return value[0].trim();
    }
  }
  return '';
};

const isBookingPaid = (booking: PaymentBooking | null) =>
  booking?.payment_status === 'paid'
  || ['confirmed', 'checked_out'].includes(String(booking?.booking_status ?? '').toLowerCase());

const formatAmount = (value: number | string | null | undefined) => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return new Intl.NumberFormat('en-SL', {
    style: 'currency',
    currency: 'SLE',
    maximumFractionDigits: 2,
  }).format(amount);
};

export default function PaymentSuccessScreen() {
  const params = useLocalSearchParams();
  const router = useRouter();
  const reference = getQueryValue(
    params,
    'reference',
    'paymentReference',
    'payment_reference',
    'transactionReference',
    'transaction_reference',
    'transactionId',
    'transaction_id',
    'paymentId',
    'payment_id',
    'sessionId',
    'session_id',
  );
  const bookingId = getQueryValue(params, 'bookingId', 'booking_id', 'booking');
  const returnStatus = getQueryValue(params, 'status', 'paymentStatus', 'payment_status').toLowerCase();
  const hasPaymentDetails = Boolean(reference || bookingId);
  const [paymentState, setPaymentState] = useState<PaymentState>(
    hasPaymentDetails ? 'confirming' : 'pending',
  );
  const [booking, setBooking] = useState<PaymentBooking | null>(null);
  const [checking, setChecking] = useState(hasPaymentDetails);
  const [timedOut, setTimedOut] = useState(false);
  const [verificationError, setVerificationError] = useState('');
  const mounted = useRef(true);

  const loadBooking = useCallback(async () => {
    if (!bookingId) return null;
    const { data, error } = await supabase
      .from('bookings')
      .select('id, total_price, payment_status, booking_status, hotels(name)')
      .eq('id', bookingId)
      .maybeSingle();
    if (error) throw error;
    const currentBooking = data as PaymentBooking | null;
    if (mounted.current && currentBooking) setBooking(currentBooking);
    return currentBooking;
  }, [bookingId]);

  const verifyUntilResolved = useCallback(async () => {
    if (!hasPaymentDetails) return;
    setChecking(true);
    setTimedOut(false);
    setVerificationError('');
    setPaymentState('confirming');
    const deadline = Date.now() + 30_000;
    let lastError = '';

    try {
      while (mounted.current && Date.now() < deadline) {
        let currentBooking: PaymentBooking | null = null;
        try {
          if (reference) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            const response = await verifyBackendPaymentByGet(
              reference,
              bookingId || undefined,
              Math.min(8000, remaining),
            );
            currentBooking = response.booking ?? response.data?.booking ?? null;
            if (!currentBooking && bookingId) currentBooking = await loadBooking();
            if (currentBooking && mounted.current) setBooking(currentBooking);
            if (
              response.verified === true
              || response.data?.status === 'success'
              || response.data?.status === 'paid'
              || isBookingPaid(currentBooking)
            ) {
              if (mounted.current) {
                setPaymentState('paid');
                invalidateCached('bookings:');
              }
              return;
            }
            if (['failed', 'refunded'].includes(String(response.data?.status ?? '').toLowerCase())) {
              if (mounted.current) setPaymentState('failed');
              return;
            }
          } else if (bookingId) {
            currentBooking = await loadBooking();
            if (isBookingPaid(currentBooking)) {
              if (mounted.current) {
                setPaymentState('paid');
                invalidateCached('bookings:');
              }
              return;
            }
          }
          lastError = '';
        } catch (error) {
          lastError = error instanceof Error ? error.message : 'Payment verification failed.';
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(3000, remaining)));
      }

      if (mounted.current) {
        setVerificationError(lastError);
        setPaymentState('pending');
        setTimedOut(true);
      }
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, [bookingId, hasPaymentDetails, loadBooking, reference]);

  useEffect(() => {
    mounted.current = true;
    const initialCheck = setTimeout(() => {
      void verifyUntilResolved();
    }, 0);
    return () => {
      clearTimeout(initialCheck);
      mounted.current = false;
    };
  }, [verifyUntilResolved]);

  const isPaid = paymentState === 'paid';
  const isFailed = paymentState === 'failed'
    || (!hasPaymentDetails && ['cancelled', 'canceled', 'failed'].includes(returnStatus));
  const showSuccessPresentation = isPaid || (!hasPaymentDetails && !isFailed);
  const bookingReference = booking?.id ?? bookingId ?? reference;
  const amount = formatAmount(booking?.total_price);
  const hotelName = booking?.hotels?.name;

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.card}>
        <View style={[styles.iconCircle, showSuccessPresentation ? styles.iconCirclePaid : styles.iconCirclePending]}>
          <Ionicons
            name={showSuccessPresentation ? 'checkmark' : isFailed ? 'close' : 'time-outline'}
            size={50}
            color={showSuccessPresentation ? '#FFFFFF' : isFailed ? '#B42318' : '#667085'}
          />
        </View>
        <Text style={styles.title}>
          {showSuccessPresentation
            ? 'Payment Successful'
            : isFailed
              ? 'Payment Not Completed'
              : checking
                ? 'Confirming your payment...'
                : timedOut
                  ? 'Payment received, confirming...'
                  : 'Payment status unavailable'}
        </Text>
        <Text style={styles.subtitle}>
          {isPaid
            ? 'Your payment is confirmed and your booking is ready.'
            : isFailed
              ? 'The payment provider did not confirm this payment.'
              : !hasPaymentDetails
                ? 'We could not load payment details. Check My Bookings for the latest status.'
              : hasPaymentDetails
                ? timedOut
                  ? 'Your booking is still being updated.'
                  : 'Please wait while we confirm your payment.'
                : 'Payment details were not included. Check your bookings for the latest status.'}
        </Text>

        {checking ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color="#157347" />
            <Text style={styles.loadingText}>Confirming your payment...</Text>
          </View>
        ) : null}

        {bookingReference ? (
          <View style={styles.details}>
            <Text style={styles.detailLabel}>BOOKING REFERENCE</Text>
            <Text selectable style={styles.detailValue}>
              {bookingReference.toUpperCase()}
            </Text>
            {hotelName ? (
              <>
                <Text style={styles.detailLabel}>HOTEL</Text>
                <Text style={styles.detailValue}>{hotelName}</Text>
              </>
            ) : null}
            {amount ? (
              <>
                <Text style={styles.detailLabel}>AMOUNT</Text>
                <Text style={styles.amount}>{amount}</Text>
              </>
            ) : null}
          </View>
        ) : null}

        {timedOut && !isPaid ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>
              If money left your account, don’t pay again. Contact support and provide your booking reference.
            </Text>
            {verificationError ? <Text style={styles.errorText}>{verificationError}</Text> : null}
          </View>
        ) : null}

        {timedOut && !isPaid ? (
          <TouchableOpacity
            accessibilityRole="button"
            style={styles.secondaryButton}
            onPress={() => void verifyUntilResolved()}
            disabled={checking}
          >
            <Text style={styles.secondaryButtonText}>Refresh Status</Text>
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity
          accessibilityRole="button"
          style={styles.primaryButton}
          onPress={() => router.replace('/(tabs)/bookings')}
        >
          <Text style={styles.primaryButtonText}>View My Bookings</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.homeButton}
          onPress={() => router.replace('/')}
        >
          <Text style={styles.homeButtonText}>Go Home</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    backgroundColor: '#F3F7F5',
  },
  card: {
    width: '100%',
    maxWidth: 520,
    alignItems: 'center',
    padding: 28,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    shadowColor: '#101828',
    shadowOpacity: 0.08,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  iconCircle: {
    width: 92,
    height: 92,
    borderRadius: 46,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 22,
  },
  iconCirclePaid: { backgroundColor: '#159447' },
  iconCirclePending: { backgroundColor: '#F2F4F7' },
  title: {
    color: '#101828',
    fontSize: 27,
    fontWeight: '800',
    textAlign: 'center',
  },
  subtitle: {
    marginTop: 10,
    color: '#667085',
    fontSize: 15,
    lineHeight: 23,
    textAlign: 'center',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 22,
  },
  loadingText: { color: '#475467', fontSize: 14 },
  details: {
    width: '100%',
    marginTop: 26,
    padding: 18,
    borderRadius: 16,
    backgroundColor: '#F8FAFC',
  },
  detailLabel: {
    marginTop: 12,
    color: '#667085',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  detailValue: {
    marginTop: 5,
    color: '#101828',
    fontSize: 16,
    fontWeight: '700',
  },
  amount: {
    marginTop: 5,
    color: '#157347',
    fontSize: 21,
    fontWeight: '800',
  },
  notice: {
    width: '100%',
    marginTop: 20,
    padding: 14,
    borderWidth: 1,
    borderColor: '#FEDF89',
    borderRadius: 12,
    backgroundColor: '#FFFAEB',
  },
  noticeText: { color: '#7A2E0E', fontSize: 13, lineHeight: 20, textAlign: 'center' },
  errorText: { marginTop: 8, color: '#B42318', fontSize: 12, textAlign: 'center' },
  primaryButton: {
    width: '100%',
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
    borderRadius: 12,
    backgroundColor: '#157347',
  },
  primaryButtonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  secondaryButton: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
  },
  secondaryButtonText: { color: '#344054', fontSize: 14, fontWeight: '700' },
  homeButton: { paddingVertical: 15 },
  homeButtonText: { color: '#475467', fontSize: 14, fontWeight: '700' },
});
