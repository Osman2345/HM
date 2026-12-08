import { useEffect } from 'react';
import { useRouter, type Href } from 'expo-router';
import { useAuthStore } from '@/store/auth.store';

export const useRedirectAuthenticatedUser = (bookingHotelId?: string) => {
  const router = useRouter();
  const session = useAuthStore((state) => state.session);
  const role = useAuthStore((state) => state.role);
  const profile = useAuthStore((state) => state.profile);
  const loading = useAuthStore((state) => state.loading);

  useEffect(() => {
    if (loading || !session) return;

    let destination: Href = '/(tabs)';
    if (profile?.disabled) {
      destination = '/(auth)/account-disabled';
    } else if (role === 'admin') {
      destination = '/(admin)/dashboard';
    } else if (role === 'vendor') {
      destination = profile?.vendor_status === 'approved'
        ? '/(vendor)/dashboard'
        : '/(auth)/vendor-pending';
    } else if (bookingHotelId) {
      destination = { pathname: '/booking/new', params: { hotelId: bookingHotelId } };
    }

    router.replace(destination);
  }, [bookingHotelId, loading, profile?.disabled, profile?.vendor_status, role, router, session]);

  return !loading && session !== null;
};
