import { Ionicons } from '@expo/vector-icons';
import { Link, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '@/lib/supabase';
import { invalidateCached, loadCached } from '@/lib/query-cache';
import HotelListSkeleton from '@/components/skeletons/HotelListSkeleton';
import useDelayedLoading from '@/hooks/useDelayedLoading';
import { useAuthStore } from '@/store/auth.store';
import AISearchBar, { type AIHotelResult, type AISearchState } from '@/components/AISearchBar';
import { translateDatabaseFeature, useLanguage } from '@/i18n/LanguageProvider';

type HotelRow = AIHotelResult;

type SortMode = 'recommended' | 'price';

export default function SearchScreen() {
  const params = useLocalSearchParams<{ query?: string | string[] }>();
  const initialQuery = typeof params.query === 'string' ? params.query : '';
  return <SearchResults key={initialQuery} initialQuery={initialQuery} />;
}

function SearchResults({ initialQuery }: { initialQuery: string }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const desktopWeb = Platform.OS === 'web' && width >= 769;
  const router = useRouter();
  const { language, t } = useLanguage();
  const session = useAuthStore((state: { session: { user: { id: string } } | null }) => state.session);
  const userId = session?.user?.id;
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<HotelRow[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [resultCount, setResultCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [aiSearch, setAiSearch] = useState<AISearchState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>('recommended');
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const showSkeleton = useDelayedLoading(loading);

  const loadResults = useCallback(async () => {
    setLoading(true);
    setResults([]);
    setResultCount(0);
    setAiSearch(null);
    setError(null);

    try {
      const normalizedQuery = query.trim();
      let request = supabase
        .from('hotels')
        .select('id, name, description, location, city, country, rating, review_count, featured, cover_image, images, amenities, policies, rooms', { count: 'exact' })
        .eq('approval_status', 'approved');

      if (normalizedQuery) {
        request = request.or(
          `name.ilike.%${normalizedQuery}%,city.ilike.%${normalizedQuery}%,description.ilike.%${normalizedQuery}%`,
        );
      }

      const { data, count, error: fetchError } = await request.limit(30);
      if (fetchError) throw fetchError;
      const rows = (data ?? []) as HotelRow[];
      setResults(rows);
      setResultCount(count ?? rows.length);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to search hotels');
      setResults([]);
      setResultCount(0);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useFocusEffect(useCallback(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) void loadResults();
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [loadResults]));

  useEffect(() => {
    let isCurrent = true;

    const loadFavoriteIds = async () => {
      if (!userId) {
        setFavoriteIds(new Set());
        return;
      }

      try {
        const data = await loadCached(`favorites:${userId}`, async () => {
          const { data: rows, error: fetchError } = await supabase
            .from('favorites')
            .select('hotel_id')
            .eq('user_id', userId);
          if (fetchError) throw fetchError;
          return rows ?? [];
        });
        if (isCurrent) {
          setFavoriteIds(new Set(data.map((favorite: { hotel_id: string }) => favorite.hotel_id)));
        }
      } catch (caughtError) {
        if (isCurrent) setError(caughtError instanceof Error ? caughtError.message : 'Unable to load saved stays.');
      }
    };

    void loadFavoriteIds();

    return () => {
      isCurrent = false;
    };
  }, [userId]);

  const sortedResults = useMemo(() => {
    const sourceResults = aiSearch?.results ?? results;
    const visible = featuredOnly ? sourceResults.filter((hotel) => hotel.featured) : [...sourceResults];

    if (sortMode === 'price') {
      visible.sort((left, right) => getLowestPrice(left) - getLowestPrice(right));
    }

    return visible;
  }, [aiSearch, featuredOnly, results, sortMode]);

  const displayedResultCount = aiSearch
    ? sortedResults.length
    : featuredOnly ? sortedResults.length : resultCount;
  const resultsLoading = aiSearch?.loading ?? loading;

  const toggleFavorite = async (hotel: HotelRow) => {
    if (!session?.user?.id) {
      router.push('/login');
      return;
    }

    const isSaved = favoriteIds.has(hotel.id);
    setFavoriteIds((previous) => {
      const next = new Set(previous);
      if (isSaved) next.delete(hotel.id);
      else next.add(hotel.id);
      return next;
    });
    const { error: saveError } = isSaved
      ? await supabase.from('favorites').delete().eq('user_id', session.user.id).eq('hotel_id', hotel.id)
      : await supabase.from('favorites').insert({ user_id: session.user.id, hotel_id: hotel.id });

    if (saveError) {
      setFavoriteIds((previous) => {
        const next = new Set(previous);
        if (isSaved) next.add(hotel.id);
        else next.delete(hotel.id);
        return next;
      });
      setError(saveError.message);
      return;
    }
    invalidateCached(`favorites:${session.user.id}`);
    invalidateCached(`favorite:${session.user.id}:`);
  };

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <View style={[styles.blueHeader, { paddingTop: 12 }]}>
        <View style={styles.searchBar}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')}
            accessibilityRole="button"
            accessibilityLabel={t('Go back')}
          >
            <Ionicons name="chevron-back" size={27} color="#111820" />
          </TouchableOpacity>
          <TextInput
            value={query}
            onChangeText={(value) => {
              setQuery(value);
              setAiSearch(null);
            }}
            placeholder={t('Where are you going?')}
            placeholderTextColor="#626B75"
            style={styles.searchInput}
            accessibilityLabel={t('Search by city or hotel')}
            returnKeyType="search"
          />
          <View style={styles.dateLabel}>
            <Text style={styles.dateText}>{t('Add dates')}</Text>
          </View>
        </View>
      </View>

      <AISearchBar onSearchStateChange={setAiSearch} />

      <View style={styles.controls}>
        <TouchableOpacity
          style={styles.controlButton}
          activeOpacity={0.75}
          onPress={() => setSortMode((current) => current === 'recommended' ? 'price' : 'recommended')}
        >
          <Ionicons name="swap-vertical" size={22} color="#17212C" />
          <Text style={styles.controlLabel}>{sortMode === 'price' ? t('Price') : t('Sort')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.controlButton, featuredOnly && styles.controlButtonActive]}
          activeOpacity={0.75}
          onPress={() => setFeaturedOnly((current) => !current)}
        >
          <Ionicons name="options-outline" size={23} color="#17212C" />
          <Text style={styles.controlLabel}>{featuredOnly ? t('Featured') : t('Filter')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.controlButton}
          activeOpacity={0.75}
          onPress={() => router.push('/map')}
        >
          <Ionicons name="map-outline" size={23} color="#17212C" />
          <Text style={styles.controlLabel}>{t('Map')}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.resultsScroll}
        contentContainerStyle={[styles.resultsContent, { paddingBottom: insets.bottom + 20 }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.summary}>
          {resultsLoading
            ? t('Finding stays')
            : `${displayedResultCount} ${displayedResultCount === 1 ? t('property') : t('properties')}`}
        </Text>
        {!aiSearch && error ? (
          <>
            <Text style={styles.error}>{error}</Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={() => void loadResults()}
              accessibilityRole="button"
              disabled={loading}
            >
              <Text style={styles.retryText}>{loading ? `${t('Retrying')}…` : t('Retry')}</Text>
            </TouchableOpacity>
          </>
        ) : null}
        {!resultsLoading && (aiSearch ? !aiSearch.error : !error) && sortedResults.length === 0 ? (
          <View style={styles.noResults}>
            <Ionicons name="bed-outline" size={34} color="#798899" />
            <Text style={styles.noResultsTitle}>{aiSearch ? t('No matching stays found') : t('No stays found')}</Text>
            <Text style={styles.noResultsText}>
              {aiSearch ? t('Try a different description or adjust your search.') : t('Try a different destination or turn off the Featured filter.')}
            </Text>
          </View>
        ) : null}

        {resultsLoading && (aiSearch !== null || showSkeleton) && (aiSearch ? !aiSearch.error : !error) ? <HotelListSkeleton desktop={desktopWeb} /> : (
          <View style={desktopWeb ? styles.webCards : undefined}>
          {sortedResults.map((hotel) => {
          const price = getLowestPrice(hotel);
          const room = getCheapestRoom(hotel);
          const imageUri = hotel.cover_image || hotel.images?.find((image) => Boolean(image));
          const rating = Number(hotel.rating ?? 0);
          const ratingLabel = getRatingLabel(rating);
          const amenities = hotel.amenities ?? [];
          const beachFront = amenities.find((amenity) => /beachfront|beach front/i.test(amenity));
          const freeCancellation = /free cancellation|free cancelation|fully refundable/i.test(hotel.policies ?? '');

          return (
            <View key={hotel.id} style={[styles.card, desktopWeb && styles.webCard, !desktopWeb && styles.mobileCard]}>
              <Link prefetch href={{ pathname: '/hotel/[id]', params: { id: hotel.id } }} asChild>
                <TouchableOpacity style={StyleSheet.flatten([styles.cardMain, desktopWeb && styles.webCardMain])} activeOpacity={0.92}>
                  <View style={[styles.imageWrap, desktopWeb && styles.webImageWrap, !desktopWeb && styles.mobileImageWrap]}>
                    {imageUri ? (
                      <Image
                        source={{ uri: imageUri }}
                        style={[styles.hotelImage, desktopWeb && styles.webHotelImage, !desktopWeb && styles.mobileHotelImage]}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={[styles.imageFallback, desktopWeb && styles.webHotelImage, !desktopWeb && styles.mobileHotelImage]}>
                        <Ionicons name="business-outline" size={35} color="#9BA8B6" />
                      </View>
                    )}
                  </View>
                  <View style={[styles.hotelDetails, desktopWeb && styles.webHotelDetails, !desktopWeb && styles.mobileHotelDetails]}>
                    <Text style={styles.hotelName} numberOfLines={2}>{hotel.name}</Text>
                    <View style={styles.badgesRow}>
                      {hotel.featured ? (
                        <View style={styles.featuredBadge}><Text style={styles.featuredText}>Featured</Text></View>
                      ) : null}
                      {rating > 0 ? (
                        <View style={styles.stars}>
                          {Array.from({ length: Math.max(1, Math.min(5, Math.round(rating))) }, (_, index) => (
                            <Ionicons key={index} name="star" size={14} color="#F2A900" />
                          ))}
                        </View>
                      ) : null}
                    </View>

                    {rating > 0 ? (
                      <View style={styles.ratingRow}>
                        <View style={styles.ratingBox}><Text style={styles.ratingValue}>{rating.toFixed(1)}</Text></View>
                        <Text style={styles.ratingLabel}>
                          <Text style={styles.ratingLabelStrong}>{ratingLabel}</Text>
                          {hotel.review_count ? ` · ${hotel.review_count} reviews` : ''}
                        </Text>
                      </View>
                    ) : null}

                    <View style={styles.detailLine}>
                      <Ionicons name="location-outline" size={17} color="#29323C" />
                      <Text style={styles.detailText} numberOfLines={1}>
                        {[hotel.city, hotel.country].filter(Boolean).join(', ') || hotel.location}
                      </Text>
                    </View>
                    {beachFront ? (
                      <View style={styles.detailLine}>
                        <Ionicons name="sunny-outline" size={17} color="#29323C" />
                        <Text style={styles.detailText} numberOfLines={1}>{translateDatabaseFeature(beachFront, language)}</Text>
                      </View>
                    ) : null}

                    {room ? (
                      <Text style={styles.roomDescription} numberOfLines={1}>
                        <Text style={styles.roomType}>{room.type || t('Room')}:</Text>
                        {room.capacity_guests ? ` Up to ${room.capacity_guests} guests` : ''}
                      </Text>
                    ) : null}
                    {freeCancellation ? (
                      <View style={styles.perkLine}>
                        <Ionicons name="checkmark" size={16} color="#15803D" />
                        <Text style={styles.perkText}>Free cancellation</Text>
                      </View>
                    ) : null}
                    {room?.total_rooms ? (
                      <Text style={styles.availability}>{room.total_rooms} {room.total_rooms === 1 ? 'room' : 'rooms'} available</Text>
                    ) : null}
                    <View style={styles.priceBlock}>
                      <Text style={styles.price}>
                        {price < Number.MAX_SAFE_INTEGER ? `Le ${price.toLocaleString()}` : 'Price on request'}
                      </Text>
                      {price < Number.MAX_SAFE_INTEGER ? <Text style={styles.priceCaption}>per night · taxes may apply</Text> : null}
                    </View>
                  </View>
                </TouchableOpacity>
              </Link>
              <TouchableOpacity
                style={[styles.favoriteButton, !desktopWeb && styles.mobileFavoriteButton]}
                onPress={() => void toggleFavorite(hotel)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={favoriteIds.has(hotel.id) ? `Remove ${hotel.name} from saved stays` : `Save ${hotel.name}`}
              >
                <Ionicons
                  name={favoriteIds.has(hotel.id) ? 'heart' : 'heart-outline'}
                  size={25}
                  color={favoriteIds.has(hotel.id) ? '#C9233A' : '#17212C'}
                />
              </TouchableOpacity>
            </View>
          );
          })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function getCheapestRoom(hotel: HotelRow) {
  return (hotel.rooms ?? [])
    .filter((room) => Number(room.price_per_night ?? 0) > 0)
    .sort((left, right) => Number(left.price_per_night) - Number(right.price_per_night))[0];
}

function getLowestPrice(hotel: HotelRow) {
  const room = getCheapestRoom(hotel);
  return room ? Number(room.price_per_night) : Number.MAX_SAFE_INTEGER;
}

function getRatingLabel(rating: number) {
  if (rating >= 4.5) return 'Exceptional';
  if (rating >= 4) return 'Excellent';
  if (rating >= 3.5) return 'Very good';
  if (rating >= 3) return 'Good';
  return 'Rated';
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  blueHeader: {
    backgroundColor: '#4B5563',
    paddingHorizontal: 16,
    paddingBottom: 15,
  },
  searchBar: {
    minHeight: 64,
    borderRadius: 13,
    borderWidth: 3,
    borderColor: '#F5B400',
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  backButton: {
    width: 36,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    color: '#18212B',
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  dateLabel: {
    borderLeftWidth: 1,
    borderLeftColor: '#E3E6E9',
    paddingLeft: 10,
    paddingVertical: 8,
  },
  dateText: {
    color: '#18212B',
    fontSize: 14,
    fontWeight: '600',
  },
  controls: {
    minHeight: 62,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E8EBEF',
    shadowColor: '#111827',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  controlButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 10,
  },
  controlButtonActive: {
    backgroundColor: '#EEF4FC',
  },
  controlLabel: {
    color: '#171C22',
    fontSize: 16,
    fontWeight: '600',
  },
  resultsScroll: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  resultsContent: {
    paddingTop: 17,
    width: '100%',
    maxWidth: 1280,
    alignSelf: 'center',
  },
  summary: {
    color: '#29323C',
    fontSize: 16,
    paddingHorizontal: 18,
    marginBottom: 12,
  },
  error: {
    color: '#B42318',
    fontSize: 14,
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  retryButton: {
    alignSelf: 'flex-start',
    marginHorizontal: 18,
    marginBottom: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 9,
    backgroundColor: '#4B5563',
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  noResults: {
    alignItems: 'center',
    paddingHorizontal: 28,
    paddingVertical: 50,
  },
  noResultsTitle: {
    color: '#1C2732',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 12,
  },
  noResultsText: {
    color: '#667586',
    textAlign: 'center',
    fontSize: 14,
    lineHeight: 21,
    marginTop: 7,
  },
  card: {
    minHeight: 245,
    flexDirection: 'row',
    paddingVertical: 13,
    paddingHorizontal: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#DDE1E5',
    backgroundColor: '#FFFFFF',
  },
  mobileCard: {
    minHeight: 0,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  webCards: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
    paddingHorizontal: 18,
  },
  webCard: {
    width: '31.8%',
    minHeight: 395,
    flexDirection: 'column',
    padding: 12,
    borderWidth: 1,
    borderRadius: 14,
    borderColor: '#E6EBEC',
  },
  cardMain: {
    flex: 1,
    flexDirection: 'row',
  },
  webCardMain: {
    flexDirection: 'column',
  },
  imageWrap: {
    width: '38%',
    minHeight: 218,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#EDF1F5',
  },
  mobileImageWrap: {
    width: '35%',
    minWidth: 96,
    maxWidth: 142,
    minHeight: 176,
  },
  webImageWrap: {
    width: '100%',
    height: 170,
    minHeight: 170,
  },
  hotelImage: {
    width: '100%',
    height: '100%',
    minHeight: 218,
  },
  mobileHotelImage: {
    minHeight: 176,
  },
  webHotelImage: {
    minHeight: 170,
  },
  imageFallback: {
    flex: 1,
    minHeight: 218,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EAF0F6',
  },
  hotelDetails: {
    flex: 1,
    paddingLeft: 12,
    paddingRight: 14,
    alignItems: 'flex-start',
  },
  mobileHotelDetails: {
    minWidth: 0,
    paddingLeft: 10,
    paddingRight: 34,
  },
  webHotelDetails: {
    flex: 1,
    paddingHorizontal: 0,
    paddingTop: 12,
  },
  hotelName: {
    color: '#17191D',
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
    paddingRight: 3,
  },
  badgesRow: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 3,
  },
  featuredBadge: {
    borderWidth: 1,
    borderColor: '#9AA2AA',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
  },
  featuredText: {
    color: '#353A40',
    fontSize: 11,
    fontWeight: '600',
  },
  stars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1,
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 7,
    marginBottom: 6,
    gap: 8,
  },
  ratingBox: {
    minWidth: 40,
    minHeight: 38,
    borderRadius: 7,
    backgroundColor: '#4B5563',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  ratingValue: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  ratingLabel: {
    color: '#60666D',
    fontSize: 13,
    flexShrink: 1,
  },
  ratingLabelStrong: {
    color: '#20262D',
    fontWeight: '600',
  },
  detailLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
  },
  detailText: {
    color: '#29323C',
    fontSize: 13,
    flexShrink: 1,
  },
  roomDescription: {
    color: '#29323C',
    fontSize: 13,
    marginTop: 9,
  },
  roomType: {
    fontWeight: '700',
  },
  perkLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 5,
  },
  perkText: {
    color: '#15803D',
    fontSize: 12,
    fontWeight: '700',
  },
  availability: {
    color: '#16803C',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 5,
  },
  priceBlock: {
    width: '100%',
    alignItems: 'flex-end',
    marginTop: 'auto',
    paddingTop: 12,
  },
  price: {
    color: '#16191E',
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'right',
  },
  priceCaption: {
    color: '#666C73',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 2,
  },
  favoriteButton: {
    position: 'absolute',
    top: 15,
    right: 16,
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
  },
  mobileFavoriteButton: {
    top: 12,
    right: 12,
  },
});
