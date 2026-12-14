import { Ionicons } from '@expo/vector-icons';
import { Link, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/auth.store';
import { useLanguage } from '@/i18n/LanguageProvider';

type FeedPost = {
  id: string;
  vendor_id: string;
  hotel_id: string;
  vendor_name: string;
  caption: string;
  image_urls: string[];
  created_at: string;
  hotels: {
    name: string;
    city: string;
    country: string;
    cover_image: string | null;
    rooms: { price_per_night?: number | string }[] | null;
  } | null;
};

type PostComment = {
  id: string;
  author_name: string;
  comment: string;
  created_at: string;
};

type PostLike = { post_id: string; user_id: string };
type PostCommentReference = { post_id: string };
type PostEngagement = { liked: boolean; likeCount: number; commentCount: number };
type FeedRoom = { price_per_night?: number | string };

const initialEngagement: PostEngagement = { liked: false, likeCount: 0, commentCount: 0 };

const formatPrice = (rooms: FeedRoom[] | null) => {
  const prices = (rooms ?? [])
    .map((room) => Number(room.price_per_night))
    .filter((amount) => Number.isFinite(amount) && amount > 0);
  return prices.length ? Math.min(...prices) : null;
};

export default function CustomerFeedScreen() {
  const { t, language } = useLanguage();
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [engagement, setEngagement] = useState<Record<string, PostEngagement>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCommentPost, setActiveCommentPost] = useState<FeedPost | null>(null);
  const [comments, setComments] = useState<PostComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [activeImageIndices, setActiveImageIndices] = useState<Record<string, number>>({});

  const loadFeed = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const { data, error: postError } = await supabase
        .from('vendor_posts')
        .select('id, vendor_id, hotel_id, vendor_name, caption, image_urls, created_at, hotels(name, city, country, cover_image, rooms)')
        .eq('visibility', 'shown')
        .order('created_at', { ascending: false });
      if (postError) throw postError;
      const visiblePosts = (data ?? []) as FeedPost[];
      setPosts(visiblePosts);

      if (visiblePosts.length && userId) {
        const postIds = visiblePosts.map((post) => post.id);
        const [likeResult, commentResult] = await Promise.all([
          supabase.from('vendor_post_likes').select('post_id, user_id').in('post_id', postIds),
          supabase.from('vendor_post_comments').select('post_id').in('post_id', postIds),
        ]);
        if (likeResult.error) throw likeResult.error;
        if (commentResult.error) throw commentResult.error;
        const likes = (likeResult.data ?? []) as PostLike[];
        const commentReferences = (commentResult.data ?? []) as PostCommentReference[];
        const next: Record<string, PostEngagement> = {};
        for (const post of visiblePosts) {
          const postLikes = likes.filter((like) => like.post_id === post.id);
          next[post.id] = {
            liked: postLikes.some((like) => like.user_id === userId),
            likeCount: postLikes.length,
            commentCount: commentReferences.filter((comment) => comment.post_id === post.id).length,
          };
        }
        setEngagement(next);
      } else {
        setEngagement(Object.fromEntries(visiblePosts.map((post) => [post.id, initialEngagement])));
      }
    } catch {
      setError(t('Unable to load feed'));
      setPosts([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [t, userId]);

  useFocusEffect(useCallback(() => {
    void loadFeed();
  }, [loadFeed]));

  const toggleLike = async (post: FeedPost) => {
    if (!userId) {
      setError(t('Sign in to like and comment'));
      return;
    }
    const current = engagement[post.id] ?? initialEngagement;
    const nextLiked = !current.liked;
    setEngagement((state) => ({
      ...state,
      [post.id]: { ...current, liked: nextLiked, likeCount: Math.max(0, current.likeCount + (nextLiked ? 1 : -1)) },
    }));
    const response = nextLiked
      ? await supabase.from('vendor_post_likes').insert({ post_id: post.id, user_id: userId })
      : await supabase.from('vendor_post_likes').delete().eq('post_id', post.id).eq('user_id', userId);
    if (response.error) {
      setEngagement((state) => ({ ...state, [post.id]: current }));
      setError(t('Unable to update like'));
    }
  };

  const openComments = async (post: FeedPost) => {
    if (!userId) {
      setError(t('Sign in to like and comment'));
      return;
    }
    setActiveCommentPost(post);
    setComments([]);
    setCommentError(null);
    setCommentsLoading(true);
    const { data, error: queryError } = await supabase
      .from('vendor_post_comments')
      .select('id, author_name, comment, created_at')
      .eq('post_id', post.id)
      .eq('hidden', false)
      .order('created_at', { ascending: true });
    if (queryError) setCommentError(t('Unable to load comments'));
    else setComments((data ?? []) as PostComment[]);
    setCommentsLoading(false);
  };

  const submitComment = async () => {
    if (!activeCommentPost || !userId || !commentText.trim() || submittingComment) return;
    setSubmittingComment(true);
    setCommentError(null);
    const comment = commentText.trim();
    const { data, error: insertError } = await supabase
      .from('vendor_post_comments')
      .insert({
        post_id: activeCommentPost.id,
        user_id: userId,
        author_name: '',
        comment,
      })
      .select('id, author_name, comment, created_at')
      .single();
    if (insertError) {
      setCommentError(t('Unable to post comment'));
    } else {
      setComments((current) => [...current, data as PostComment]);
      setCommentText('');
      setEngagement((current) => ({
        ...current,
        [activeCommentPost.id]: {
          ...(current[activeCommentPost.id] ?? initialEngagement),
          commentCount: (current[activeCommentPost.id]?.commentCount ?? 0) + 1,
        },
      }));
    }
    setSubmittingComment(false);
  };

  if (Platform.OS === 'web') return null;

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('Feed')}</Text>
      </View>
      {error ? <Text style={styles.errorBanner}>{error}</Text> : null}
      {loading ? (
        <View style={styles.centerState}><ActivityIndicator color="#4B5563" /><Text style={styles.stateText}>{t('Loading feed')}…</Text></View>
      ) : posts.length === 0 && !error ? (
        <ScrollView
          contentContainerStyle={styles.emptyState}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadFeed(true)} />}
        >
          <Ionicons name="images-outline" size={40} color="#98A2B3" />
          <Text style={styles.emptyTitle}>{t('No posts yet')}</Text>
          <Text style={styles.emptyBody}>{t('Hotel posts from vendors will appear here.')}</Text>
        </ScrollView>
      ) : (
        <FlatList
          data={posts}
          keyExtractor={(post) => post.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadFeed(true)} />}
          contentContainerStyle={styles.feedContent}
          renderItem={({ item: post }) => {
            const postEngagement = engagement[post.id] ?? initialEngagement;
            const price = formatPrice(post.hotels?.rooms ?? null);
            return (
              <View style={styles.postCard}>
                <View style={styles.postHeader}>
                  {post.hotels?.cover_image ? (
                    <Image source={{ uri: post.hotels.cover_image }} style={styles.vendorAvatar} resizeMode="cover" />
                  ) : (
                    <View style={styles.vendorAvatar}><Ionicons name="business" size={20} color="#FFFFFF" /></View>
                  )}
                  <View style={styles.postHeading}>
                    <Text style={styles.vendorName} numberOfLines={1}>{post.vendor_name}</Text>
                    <Text style={styles.hotelLocation} numberOfLines={2}>
                      {post.hotels?.name ?? ''}{post.hotels?.city ? ` · ${post.hotels.city}` : ''}
                    </Text>
                    <Text style={styles.timestamp}>{new Date(post.created_at).toLocaleString(language)}</Text>
                  </View>
                </View>
                <ScrollView
                  horizontal
                  pagingEnabled
                  nestedScrollEnabled
                  showsHorizontalScrollIndicator={false}
                  style={[styles.imagePager, { height: Math.min(width * 1.08, 500) }]}
                  onMomentumScrollEnd={(event) => {
                    const index = Math.round(event.nativeEvent.contentOffset.x / width);
                    setActiveImageIndices((current) => ({ ...current, [post.id]: index }));
                  }}
                >
                  {post.image_urls.map((url, index) => (
                    <Image
                      key={`${post.id}-${url}-${index}`}
                      source={{ uri: url }}
                      style={{ width, height: Math.min(width * 1.08, 500) }}
                      resizeMode="cover"
                      accessibilityLabel={`${t('Hotel photo')} ${index + 1}`}
                    />
                  ))}
                </ScrollView>
                {post.image_urls.length > 1 ? (
                  <View style={styles.imageIndicator}>
                    <View style={styles.dots}>
                      {post.image_urls.map((url, index) => (
                        <View key={`${url}-${index}`} style={[styles.dot, (activeImageIndices[post.id] ?? 0) === index && styles.activeDot]} />
                      ))}
                    </View>
                    <Text style={styles.imageCount}>{(activeImageIndices[post.id] ?? 0) + 1}/{post.image_urls.length}</Text>
                  </View>
                ) : null}
                <View style={styles.postBody}>
                  {post.caption ? <Text style={styles.caption}>{post.caption}</Text> : null}
                  {price !== null ? <Text style={styles.price}>Le {price.toLocaleString()} {t('per night')}</Text> : null}
                  <View style={styles.actionRow}>
                    <TouchableOpacity style={styles.actionButton} onPress={() => void toggleLike(post)} accessibilityRole="button">
                      <Ionicons name={postEngagement.liked ? 'heart' : 'heart-outline'} size={21} color={postEngagement.liked ? '#D92D45' : '#475467'} />
                      <Text style={[styles.actionText, postEngagement.liked && styles.likedText]}>{t('Like')} · {postEngagement.likeCount}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.actionButton} onPress={() => void openComments(post)} accessibilityRole="button">
                      <Ionicons name="chatbubble-outline" size={19} color="#475467" />
                      <Text style={styles.actionText}>{t('Comment')} · {postEngagement.commentCount}</Text>
                    </TouchableOpacity>
                    <Link href={{ pathname: '/hotel/[id]', params: { id: post.hotel_id } }} asChild>
                      <TouchableOpacity style={styles.actionButton} accessibilityRole="link">
                        <Ionicons name="eye-outline" size={20} color="#475467" />
                        <Text style={styles.actionText}>{t('View Hotel')}</Text>
                      </TouchableOpacity>
                    </Link>
                    <Link href={{ pathname: '/booking/new', params: { hotelId: post.hotel_id } }} asChild>
                      <TouchableOpacity style={styles.bookButton} accessibilityRole="link">
                        <Text style={styles.bookButtonText}>{t('Book')}</Text>
                      </TouchableOpacity>
                    </Link>
                  </View>
                </View>
              </View>
            );
          }}
        />
      )}

      <Modal
        visible={Boolean(activeCommentPost)}
        animationType="slide"
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setActiveCommentPost(null)}
      >
        <View style={styles.commentOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setActiveCommentPost(null)}
            accessibilityRole="button"
            accessibilityLabel={t('Close comments')}
          />
          <View style={[
            styles.commentSheet,
            { height: Math.min(height * 0.9, 760), paddingBottom: Math.max(insets.bottom, 12) },
          ]}>
            <View style={styles.sheetHandle} />
            <View style={styles.commentHeader}>
              <Text style={styles.commentHeading}>{t('Comments')}</Text>
              <TouchableOpacity
                onPress={() => setActiveCommentPost(null)}
                accessibilityRole="button"
                accessibilityLabel={t('Close comments')}
                hitSlop={10}
                style={styles.commentCloseButton}
              >
              <Ionicons name="close" size={25} color="#344054" />
              </TouchableOpacity>
            </View>
            {commentsLoading ? (
              <View style={styles.centerState}><ActivityIndicator color="#4B5563" /></View>
            ) : (
              <FlatList
                data={comments}
                keyExtractor={(comment) => comment.id}
                contentContainerStyle={comments.length ? styles.commentsList : styles.emptyComments}
                ListEmptyComponent={<Text style={styles.emptyBody}>{t('No comments yet')}</Text>}
                renderItem={({ item }) => (
                  <View style={styles.commentItem}>
                    <Text style={styles.commentAuthor}>{item.author_name}</Text>
                    <Text style={styles.commentCopy}>{item.comment}</Text>
                    <Text style={styles.commentTime}>{new Date(item.created_at).toLocaleString(language)}</Text>
                  </View>
                )}
              />
            )}
            {commentError ? <Text style={styles.errorBanner}>{commentError}</Text> : null}
            <View style={styles.commentComposer}>
              <TextInput
                value={commentText}
                onChangeText={setCommentText}
                placeholder={t('Write a comment...')}
                maxLength={1000}
                style={styles.commentInput}
                returnKeyType="send"
                onSubmitEditing={() => void submitComment()}
              />
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t('Comment')}
                style={[styles.sendButton, (!commentText.trim() || submittingComment) && styles.sendDisabled]}
                onPress={() => void submitComment()}
                disabled={!commentText.trim() || submittingComment}
              >
                {submittingComment ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="send" size={17} color="#FFFFFF" />}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F2F4F7' },
  header: { minHeight: 52, justifyContent: 'center', paddingHorizontal: 16, backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#EAECF0' },
  headerTitle: { color: '#17212C', fontSize: 20, fontWeight: '800' },
  feedContent: { paddingBottom: 18 },
  postCard: { marginBottom: 12, backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#EAECF0' },
  postHeader: { minHeight: 68, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, paddingVertical: 9, gap: 10 },
  vendorAvatar: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: '#4B5563' },
  postHeading: { flex: 1, minWidth: 0, gap: 2 },
  vendorName: { color: '#101828', fontSize: 14, fontWeight: '800' },
  hotelLocation: { color: '#475467', fontSize: 12, fontWeight: '600' },
  timestamp: { color: '#98A2B3', fontSize: 11 },
  imagePager: { width: '100%', backgroundColor: '#EAECF0' },
  imageIndicator: { minHeight: 26, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', position: 'relative', backgroundColor: '#FFFFFF' },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#D0D5DD' },
  activeDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#4B5563' },
  imageCount: { position: 'absolute', right: 12, color: '#667085', fontSize: 11, fontWeight: '700' },
  postBody: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8 },
  caption: { color: '#344054', fontSize: 14, lineHeight: 20 },
  price: { marginTop: 6, color: '#101828', fontSize: 13, fontWeight: '800' },
  actionRow: { minHeight: 47, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 5, marginTop: 8, borderTopWidth: 1, borderTopColor: '#EAECF0' },
  actionButton: { flex: 1, minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  actionText: { color: '#475467', fontSize: 11, fontWeight: '700' },
  likedText: { color: '#D92D45' },
  bookButton: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8, backgroundColor: '#4B5563' },
  bookButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  stateText: { color: '#667085', fontSize: 13 },
  emptyState: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  emptyTitle: { color: '#17212C', fontSize: 18, fontWeight: '800' },
  emptyBody: { color: '#667085', fontSize: 14, textAlign: 'center', lineHeight: 21 },
  errorBanner: { padding: 10, color: '#B42318', backgroundColor: '#FEF3F2', fontSize: 12 },
  commentOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(16, 24, 40, 0.45)' },
  commentSheet: { width: '100%', maxWidth: 720, alignSelf: 'center', overflow: 'hidden', backgroundColor: '#FFFFFF', borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  sheetHandle: { width: 38, height: 4, alignSelf: 'center', marginTop: 9, marginBottom: 3, borderRadius: 2, backgroundColor: '#D0D5DD' },
  commentHeader: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: '#EAECF0' },
  commentHeading: { color: '#17212C', fontSize: 18, fontWeight: '800' },
  commentCloseButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  commentsList: { padding: 15, gap: 13 },
  emptyComments: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  commentItem: { padding: 12, borderRadius: 12, backgroundColor: '#F2F4F7' },
  commentAuthor: { color: '#344054', fontSize: 13, fontWeight: '800' },
  commentCopy: { marginTop: 4, color: '#344054', fontSize: 14, lineHeight: 20 },
  commentTime: { marginTop: 5, color: '#98A2B3', fontSize: 10 },
  commentComposer: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 12, borderTopWidth: 1, borderTopColor: '#EAECF0' },
  commentInput: { flex: 1, minHeight: 42, paddingHorizontal: 13, borderRadius: 21, backgroundColor: '#F2F4F7', color: '#17212C', fontSize: 14 },
  sendButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: '#4B5563' },
  sendDisabled: { opacity: 0.5 },
});

