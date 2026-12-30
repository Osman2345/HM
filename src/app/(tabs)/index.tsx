import { Ionicons } from '@expo/vector-icons';
import { Link, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Animated, Image, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { supabase } from '@/lib/supabase';
import { loadCached } from '@/lib/query-cache';
import { useAuthStore } from '@/store/auth.store';
import LanguageSelector from '@/components/LanguageSelector';
import { useLanguage } from '@/i18n/LanguageProvider';

type HotelRow = {
  id: string;
  name: string;
  city: string;
  location: string | null;
  latitude: number | null;
  longitude: number | null;
  rating: number | null;
  cover_image: string | null;
  images: string[] | null;
  description: string | null;
  rooms: { price_per_night?: number | string }[] | null;
};

const popularCities = ['Freetown', 'Bo', 'Makeni', 'Kenema'];

export default function HomeScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { t } = useLanguage();
  const desktopWeb = Platform.OS === 'web' && width >= 769;
  const session = useAuthStore((state: { session: { user: { id: string } } | null }) => state.session);
  const [hotels, setHotels] = useState<HotelRow[]>([]);
  const [heroPhotos, setHeroPhotos] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
  const [unreadNotificationCount, setUnreadNotificationCount] = useState({ userId: null as string | null, count: 0 });
  const unreadNotifications = session?.user?.id === unreadNotificationCount.userId ? unreadNotificationCount.count : 0;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [heroPhotoIndex, setHeroPhotoIndex] = useState(0);
  const [heroOpacity] = useState(() => new Animated.Value(1));

  const fetchHotels = useCallback(async () => {
    const baseQuery = async () => supabase
      .from('hotels')
      .select('id, name, city, rating, cover_image, images, description, rooms')
      .eq('approval_status', 'approved')
      .limit(6);

    try {
      const { data: rows, error: fetchError } = await baseQuery();
      if (fetchError) throw fetchError;
      return (rows ?? []) as HotelRow[];
    } catch {
      const { data: rows, error: fallbackError } = await supabase
        .from('hotels')
        .select('id, name, city, rating, cover_image, images, description, rooms')
        .limit(6);

      if (fallbackError) throw fallbackError;
      return (rows ?? []) as HotelRow[];
    }
  }, []);

  const fetchHeroPhotos = useCallback(async () => {
    const baseQuery = async () => supabase
      .from('hotels')
      .select('cover_image, images')
      .eq('approval_status', 'approved');

    try {
      const { data: rows, error: fetchError } = await baseQuery();
      if (fetchError) throw fetchError;
      return (rows ?? []) as Pick<HotelRow, 'cover_image' | 'images'>[];
    } catch {
      const { data: rows, error: fallbackError } = await supabase
        .from('hotels')
        .select('cover_image, images');
      if (fallbackError) throw fallbackError;
      return (rows ?? []) as Pick<HotelRow, 'cover_image' | 'images'>[];
    }
  }, []);

  useEffect(() => {
    if (heroPhotos.length <= 1) return;
    const interval = setInterval(() => {
      Animated.timing(heroOpacity, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start(() => {
        setHeroPhotoIndex((current) => (current + 1) % heroPhotos.length);
        Animated.timing(heroOpacity, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }).start();
      });
    }, 4500);
    return () => clearInterval(interval);
  }, [heroOpacity, heroPhotos.length]);

  useFocusEffect(useCallback(() => {
    let active = true;

    const loadHotels = async () => {
      setLoading(true);
      setHotels([]);
      setError(null);
      try {
        const data = await loadCached('hotels:home', fetchHotels, 15000, true);
        if (active) {
          setHotels(data);
        }
      } catch (caughtError) {
        if (active) {
          setError(caughtError instanceof Error ? caughtError.message : 'Unable to load hotels');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadHotels();
    return () => {
      active = false;
    };
  }, [fetchHotels]));

  useFocusEffect(useCallback(() => {
    let active = true;
    const loadHeroPhotos = async () => {
      try {
        const rows = await loadCached('hotels:hero-images', fetchHeroPhotos, 15000, true);
        const photos = rows.flatMap((hotel) => [
          hotel.cover_image,
          ...(hotel.images ?? []),
        ]);
        if (active) {
          setHeroPhotos([...new Set(photos.filter((image): image is string =>
            typeof image === 'string' && image.trim().length > 0,
          ))]);
        }
      } catch {
        if (active) setHeroPhotos([]);
      }
    };
    void loadHeroPhotos();
    return () => {
      active = false;
    };
  }, [fetchHeroPhotos]));


  const retryHotels = async () => {
    setLoading(true);
    setError(null);
    try {
      setHotels(await fetchHotels());
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load hotels');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId) {
      return;
    }

    let active = true;
    let fallbackInterval: ReturnType<typeof setInterval> | undefined;

    const stopFallbackPolling = () => {
      if (fallbackInterval) {
        clearInterval(fallbackInterval);
        fallbackInterval = undefined;
      }
    };

    const loadUnreadCount = async () => {
      const { count, error: fetchError } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('read', false);

      if (fetchError) {
        if (active) {
          setUnreadNotificationCount({ userId, count: 0 });
        }
        return;
      }

      if (active) {
        setUnreadNotificationCount({ userId, count: count ?? 0 });
      }
    };

    void loadUnreadCount();
    const channelTopic = `home-notifications-${userId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const channel = supabase
      .channel(channelTopic)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` }, () => {
        void loadUnreadCount();
      })
      .subscribe((status: string) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          stopFallbackPolling();
          fallbackInterval = setInterval(() => {
            void loadUnreadCount();
          }, 15000);
        }
      });

    return () => {
      active = false;
      stopFallbackPolling();
      void supabase.removeChannel(channel);
    };
  }, [session?.user?.id]);

  const searchFor = (query: string) => {
    router.push({ pathname: '/search', params: query.trim() ? { query: query.trim() } : {} });
  };

  const renderHotelCard = (hotel: HotelRow) => {
    const lowestPrice = Array.isArray(hotel.rooms)
      ? hotel.rooms.reduce((min, room) => {
          const roomPrice = Number(room?.price_per_night ?? 0);
          return roomPrice > 0 && roomPrice < min ? roomPrice : min;
        }, Number.MAX_SAFE_INTEGER)
      : Number.MAX_SAFE_INTEGER;

    const price = lowestPrice === Number.MAX_SAFE_INTEGER ? null : `Le ${Number(lowestPrice).toLocaleString()}`;

    return (
      <Link prefetch key={hotel.id} href={{ pathname: '/hotel/[id]', params: { id: hotel.id } }} asChild>
        <TouchableOpacity style={StyleSheet.flatten([styles.hotelCard, desktopWeb && styles.hotelCardWeb])} activeOpacity={0.92}>
          <View style={styles.hotelPhotoWrap}>
            {hotel.cover_image ? (
              <Image source={{ uri: hotel.cover_image }} style={styles.hotelImage} resizeMode="cover" />
            ) : (
              <View style={[styles.hotelImage, styles.imageFallback]}>
                <Ionicons name="bed-outline" size={42} color="#94A3B8" />
              </View>
            )}
            <View style={styles.stayBadge}>
              <Ionicons name="sparkles" size={12} color="#925D10" />
              <Text style={styles.stayBadgeText}>LOCAL STAY</Text>
            </View>
            <View style={styles.ratingBadge}>
              <Ionicons name="star" size={13} color="#F2B544" />
              <Text style={styles.ratingText}>{hotel.rating && hotel.rating > 0 ? Number(hotel.rating).toFixed(1) : 'New'}</Text>
            </View>
          </View>
          <View style={styles.hotelDetails}>
            <View style={styles.hotelTitleRow}>
              <View style={styles.hotelTitleBlock}>
                <Text style={styles.hotelName} numberOfLines={1}>{hotel.name}</Text>
                <View style={styles.locationRow}>
                  <Ionicons name="location-outline" size={15} color="#64748B" />
                  <Text style={styles.hotelCity}>{hotel.city}</Text>
                </View>
              </View>
              {price ? (
                <View style={styles.priceBlock}>
                  <Text style={styles.price}>{price}</Text>
                  <Text style={styles.priceUnit}>{t('per night')}</Text>
                </View>
              ) : null}
            </View>
            {hotel.description ? (
              <Text style={styles.description} numberOfLines={2}>{hotel.description}</Text>
            ) : null}
            <View style={styles.cardDivider} />
            <View style={styles.cardLinkRow}>
              <Text style={styles.viewStay}>View stay</Text>
              <Ionicons name="arrow-forward" size={16} color="#4B5563" />
            </View>
          </View>
        </TouchableOpacity>
      </Link>
    );
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.container, desktopWeb && styles.desktopContainer]}
      showsVerticalScrollIndicator={false}
    >
      {!desktopWeb ? (
      <View style={styles.topBar}>
        <View style={styles.brandLockup}>
          <View style={styles.brandMark}>
            <Ionicons name="bed" size={21} color="#FFFFFF" />
            <View style={styles.brandMarkDot} />
          </View>
          <View>
            <Text style={styles.brandName}>SL <Text style={styles.brandNameAccent}>STAY</Text></Text>
            <Text style={styles.brandTagline}>FIND YOUR PLACE</Text>
          </View>
        </View>
        <View style={styles.topBarActions}>
          <TouchableOpacity
            style={styles.accountButton}
            onPress={() => router.push('/notifications')}
            hitSlop={8}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={unreadNotifications > 0
              ? `${unreadNotifications} unread notifications`
              : 'Open notifications'}
          >
            <Ionicons name="notifications-outline" size={20} color="#1F2937" />
            {unreadNotifications > 0 ? (
              <View style={styles.notificationBadge}>
                <Text style={styles.notificationBadgeText}>
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </Text>
              </View>
            ) : null}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.accountButton}
            onPress={() => router.navigate('/(tabs)/profile')}
            hitSlop={8}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Open your account"
          >
            <Ionicons name="person-outline" size={20} color="#1F2937" />
          </TouchableOpacity>
        </View>
      </View>
      ) : null}

      <View style={[styles.hero, desktopWeb && styles.heroDesktop]}>
        {heroPhotos.length > 0 ? (
          <Animated.View
            style={[styles.heroPhotoLayer, { opacity: heroOpacity }]}
            pointerEvents="none"
          >
            <Image
              key={heroPhotos[heroPhotoIndex] ?? heroPhotos[0]}
              source={{ uri: heroPhotos[heroPhotoIndex] ?? heroPhotos[0] }}
              style={styles.heroPhoto}
              resizeMode="cover"
            />
          </Animated.View>
        ) : null}
        <View style={styles.heroPhotoOverlay} pointerEvents="none" />
        <View style={styles.heroLanguage}>
          <LanguageSelector />
        </View>
        <View style={styles.heroContent}>
          <View style={styles.heroEyebrow}>
            <View style={styles.heroEyebrowLine} />
            <Text style={styles.heroEyebrowText}>THE BEST OF SIERRA LEONE</Text>
          </View>
          <Text style={[styles.heroTitle, desktopWeb && styles.heroTitleDesktop]}>A stay that feels{'\n'}like <Text style={styles.heroTitleAccent}>your own.</Text></Text>
          <Text style={styles.heroSubtitle}>Find a lovely place to stay, wherever the road takes you.</Text>

          <View style={[styles.searchPanel, desktopWeb && styles.searchPanelDesktop]}>
            <View style={styles.searchInputRow}>
              <Ionicons name="location-outline" size={21} color="#4B5563" />
              <TextInput
                value={destination}
                onChangeText={setDestination}
                onSubmitEditing={() => searchFor(destination)}
                returnKeyType="search"
                placeholder={t('Where do you want to stay?')}
                placeholderTextColor="#8695A3"
                style={styles.searchInput}
                accessibilityLabel={t('Search Hotel')}
              />
              {destination.length > 0 ? (
                <TouchableOpacity onPress={() => setDestination('')} accessibilityLabel="Clear destination">
                  <Ionicons name="close-circle" size={19} color="#99A6B1" />
                </TouchableOpacity>
              ) : null}
            </View>
            <TouchableOpacity style={styles.searchButton} onPress={() => searchFor(destination)} activeOpacity={0.85}>
              <Ionicons name="search" size={19} color="#FFFFFF" />
              <Text style={styles.searchButtonText}>Find a stay</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <View style={styles.citySection}>
        <View style={styles.sectionHeadingRow}>
          <View>
            <Text style={styles.sectionEyebrow}>START EXPLORING</Text>
            <Text style={styles.sectionTitle}>{t('Popular places')}</Text>
          </View>
          <Ionicons name="compass-outline" size={25} color="#4B5563" />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cityList}>
          {popularCities.map((city, index) => (
            <TouchableOpacity key={city} style={styles.cityChip} onPress={() => searchFor(city)}>
              <Ionicons
                name={index === 0 ? 'sunny-outline' : 'location-outline'}
                size={15}
                color={index === 0 ? '#B77A1C' : '#4B5563'}
              />
              <Text style={styles.cityChipText}>{city}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      <View style={styles.staysSection}>
        <View style={styles.sectionHeadingRow}>
          <View>
            <Text style={styles.sectionEyebrow}>HANDPICKED FOR YOU</Text>
            <Text style={styles.sectionTitle}>{t('Stays to discover')}</Text>
          </View>
          <TouchableOpacity style={styles.seeAllButton} onPress={() => searchFor('')}>
            <Text style={styles.seeAllText}>{t('See all')}</Text>
            <Ionicons name="arrow-forward" size={15} color="#4B5563" />
          </TouchableOpacity>
        </View>
        {loading ? (
          <View style={styles.emptyState}>
            <Ionicons name="bed-outline" size={24} color="#94A3B8" />
            <Text style={styles.state}>{t('Finding lovely places to stay')}…</Text>
          </View>
        ) : null}
        {error ? (
          <View>
            <Text style={styles.error}>{error}</Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={() => void retryHotels()}
              accessibilityRole="button"
              disabled={loading}
            >
              <Text style={styles.retryText}>{loading ? 'Retrying…' : 'Retry'}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {!loading && !error && hotels.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons name="home-outline" size={26} color="#94A3B8" />
            <Text style={styles.state}>{t('New stays are on their way.')}</Text>
          </View>
        ) : null}
        {!loading && hotels.length > 0 ? (
          <View style={[styles.hotelGrid, desktopWeb && styles.hotelGridDesktop]}>
            {hotels.map(renderHotelCard)}
          </View>
        ) : null}
      </View>

      <View style={styles.footerNote}>
        <Ionicons name="heart" size={14} color="#D48A40" />
        <Text style={styles.footerText}>Stay local. Feel at home.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F5F7F8',
  },
  container: {
    paddingBottom: 24,
  },
  desktopContainer: {
    width: '100%',
    maxWidth: 1280,
    alignSelf: 'center',
  },
  topBar: {
    minHeight: 74,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  brandLockup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: 13,
    backgroundColor: '#4B5563',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandMarkDot: {
    position: 'absolute',
    right: 7,
    top: 7,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#F2B544',
  },
  brandName: {
    color: '#1F2937',
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  brandNameAccent: {
    color: '#4B5563',
  },
  brandTagline: {
    marginTop: 1,
    color: '#9CA3AF',
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 1.5,
  },
  accountButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#E0E9E9',
  },
  topBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  notificationBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#C84440',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  notificationBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  hero: {
    overflow: 'hidden',
    position: 'relative',
    paddingHorizontal: 22,
    paddingTop: 30,
    paddingBottom: 24,
    backgroundColor: '#111827',
  },
  heroLanguage: {
    position: 'absolute',
    top: 10,
    right: 12,
    zIndex: 2,
  },
  heroContent: {
    position: 'relative',
    zIndex: 2,
  },
  heroDesktop: {
    paddingHorizontal: 56,
    paddingTop: 44,
    paddingBottom: 36,
  },
  heroPhotoLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 0,
  },
  heroPhoto: {
    width: '100%',
    height: '100%',
  },
  heroPhotoOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
    backgroundColor: 'rgba(17, 24, 39, 0.58)',
  },
  heroEyebrow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heroEyebrowLine: {
    width: 20,
    height: 2,
    backgroundColor: '#F2B544',
  },
  heroEyebrowText: {
    color: '#E5E7EB',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.6,
  },
  heroTitle: {
    marginTop: 15,
    color: '#FFFFFF',
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800',
    letterSpacing: -0.7,
  },
  heroTitleDesktop: {
    fontSize: 44,
    lineHeight: 50,
  },
  heroTitleAccent: {
    color: '#F2B544',
  },
  heroSubtitle: {
    maxWidth: 300,
    marginTop: 9,
    color: '#D2E0E4',
    fontSize: 14,
    lineHeight: 21,
  },
  searchPanel: {
    marginTop: 23,
    padding: 7,
    borderRadius: 15,
    backgroundColor: '#FFFFFF',
    gap: 7,
  },
  searchPanelDesktop: {
    maxWidth: 620,
  },
  searchInputRow: {
    minHeight: 48,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 9,
    color: '#1F2937',
    fontSize: 14,
  },
  searchButton: {
    minHeight: 46,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#4B5563',
  },
  searchButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  locationSection: {
    marginHorizontal: 20,
    marginTop: 24,
    padding: 16,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E7EBED',
    boxShadow: '0px 8px 24px rgba(16, 58, 70, 0.08)',
    elevation: 2,
  },
  locationSectionEyebrow: {
    color: '#4B5563',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  locationSectionTitle: {
    marginTop: 6,
    color: '#1F2937',
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  locationSectionText: {
    marginTop: 8,
    color: '#64748B',
    fontSize: 13,
    lineHeight: 19,
  },
  locationActionButton: {
    marginTop: 16,
    minHeight: 42,
    paddingHorizontal: 18,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#4B5563',
  },
  locationActionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  mapCard: {
    marginTop: 18,
    padding: 12,
    borderRadius: 18,
    backgroundColor: '#F6FBFC',
    borderWidth: 1,
    borderColor: '#DDE9EE',
  },
  mapHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  mapOpenButton: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#EAF6F6',
  },
  mapOpenButtonText: {
    color: '#4B5563',
    fontSize: 11,
    fontWeight: '800',
  },
  mapPreviewWrap: {
    marginTop: 12,
    height: 180,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#DDEAF0',
  },
  mapPattern: {
    flex: 1,
    backgroundColor: '#EAF5F7',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    overflow: 'hidden',
  },
  mapGridOverlay: {
    position: 'absolute',
    inset: 0,
    backgroundColor: '#E3F2F4',
    opacity: 0.5,
  },
  roadHorizontalOne: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 64,
    height: 22,
    backgroundColor: '#E5E7EB',
    transform: [{ rotate: '-8deg' }],
    opacity: 0.75,
  },
  roadHorizontalTwo: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 120,
    height: 18,
    backgroundColor: '#E5E7EB',
    transform: [{ rotate: '9deg' }],
    opacity: 0.8,
  },
  roadVerticalOne: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 120,
    width: 20,
    backgroundColor: '#E5E7EB',
    transform: [{ rotate: '7deg' }],
    opacity: 0.7,
  },
  roadVerticalTwo: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 78,
    width: 18,
    backgroundColor: '#E5E7EB',
    transform: [{ rotate: '-10deg' }],
    opacity: 0.7,
  },
  cityLabelOne: {
    position: 'absolute',
    left: 24,
    top: 22,
    color: '#1F2937',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  cityLabelTwo: {
    position: 'absolute',
    right: 18,
    bottom: 22,
    color: '#1F2937',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  mapMarker: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 10,
    backgroundColor: '#4B5563',
    borderWidth: 3,
    borderColor: '#FFFFFF',
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  mapHotelRow: {
    marginTop: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  mapHotelPill: {
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  mapHotelPillSelected: {
    backgroundColor: '#EAF7F8',
    borderColor: '#4B5563',
  },
  mapHotelPillText: {
    color: '#1F2937',
    fontSize: 11,
    fontWeight: '700',
    maxWidth: 160,
  },
  citySection: {
    paddingTop: 25,
  },
  sectionHeadingRow: {
    paddingHorizontal: 20,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionEyebrow: {
    color: '#9CA3AF',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  sectionTitle: {
    marginTop: 4,
    color: '#1F2937',
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  cityList: {
    paddingHorizontal: 20,
    paddingTop: 13,
    paddingBottom: 2,
    gap: 9,
  },
  cityChip: {
    minHeight: 37,
    paddingHorizontal: 13,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E4EAEB',
  },
  cityChipText: {
    color: '#415666',
    fontSize: 12,
    fontWeight: '600',
  },
  staysSection: {
    paddingTop: 27,
    gap: 12,
  },
  hotelGrid: {
    gap: 12,
  },
  hotelGridDesktop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    paddingHorizontal: 20,
  },
  seeAllButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  seeAllText: {
    color: '#4B5563',
    fontSize: 13,
    fontWeight: '700',
  },
  hotelCard: {
    marginHorizontal: 20,
    overflow: 'hidden',
    borderRadius: 17,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E6EBEC',
    boxShadow: '0px 3px 10px rgba(25, 56, 73, 0.06)',
    elevation: 2,
  },
  hotelCardWeb: {
    width: '31.8%',
    marginHorizontal: 0,
  },
  hotelPhotoWrap: {
    height: 192,
    position: 'relative',
    backgroundColor: '#E5E7EB',
  },
  hotelImage: {
    width: '100%',
    height: '100%',
  },
  imageFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E7EFF0',
  },
  stayBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFF8E9',
  },
  stayBadgeText: {
    color: '#80591D',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  ratingBadge: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFFFF',
  },
  ratingText: {
    color: '#1F2937',
    fontSize: 12,
    fontWeight: '800',
  },
  hotelDetails: {
    padding: 14,
  },
  hotelTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  hotelTitleBlock: {
    flex: 1,
  },
  hotelName: {
    color: '#1F2937',
    fontSize: 17,
    fontWeight: '800',
  },
  locationRow: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  hotelCity: {
    color: '#64748B',
    fontSize: 12,
  },
  priceBlock: {
    alignItems: 'flex-end',
  },
  price: {
    color: '#4B5563',
    fontSize: 16,
    fontWeight: '800',
  },
  priceUnit: {
    marginTop: 2,
    color: '#87939D',
    fontSize: 10,
  },
  description: {
    marginTop: 11,
    color: '#6B7280',
    fontSize: 12,
    lineHeight: 18,
  },
  cardDivider: {
    height: 1,
    marginTop: 13,
    backgroundColor: '#EDF0F0',
  },
  cardLinkRow: {
    paddingTop: 11,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  viewStay: {
    color: '#4B5563',
    fontSize: 12,
    fontWeight: '800',
  },
  emptyState: {
    marginHorizontal: 20,
    minHeight: 95,
    padding: 18,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E6EBEC',
  },
  state: {
    color: '#64748B',
    fontSize: 13,
  },
  error: {
    marginHorizontal: 20,
    color: '#B42318',
    fontSize: 13,
  },
  retryButton: {
    alignSelf: 'center',
    marginTop: 10,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#4B5563',
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  footerNote: {
    paddingTop: 23,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerText: {
    color: '#64748B',
    fontSize: 11,
    fontWeight: '600',
  },
});
