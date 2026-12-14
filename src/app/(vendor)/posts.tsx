import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { supabase } from '@/lib/supabase';
import { invalidateCached } from '@/lib/query-cache';
import { useAuthStore } from '@/store/auth.store';

type HotelOption = {
  id: string;
  name: string;
  city: string;
  country: string;
  approval_status: string;
  rooms: { price_per_night?: number | string }[] | null;
};

type VendorPost = {
  id: string;
  hotel_id: string;
  vendor_name: string;
  caption: string;
  image_urls: string[];
  image_paths: string[];
  visibility: 'shown' | 'hidden' | 'deleted';
  created_at: string;
  hotels: { name: string; city: string; rooms: HotelOption['rooms'] } | null;
};

type PostComment = {
  id: string;
  post_id: string;
  author_name: string;
  comment: string;
  hidden: boolean;
  created_at: string;
};

type PostEngagement = {
  likeCount: number;
  comments: PostComment[];
};

type ExistingPhoto = { url: string; path: string };
const MAX_POST_PHOTOS = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

const getFailureMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim() ? error.message : fallback;

const getPrice = (rooms: HotelOption['rooms']) => {
  const prices = (rooms ?? [])
    .map((room) => Number(room.price_per_night))
    .filter((price) => Number.isFinite(price) && price > 0);
  return prices.length ? Math.min(...prices) : null;
};

export default function VendorPostsScreen() {
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const [hotels, setHotels] = useState<HotelOption[]>([]);
  const [posts, setPosts] = useState<VendorPost[]>([]);
  const [engagement, setEngagement] = useState<Record<string, PostEngagement>>({});
  const [selectedHotelId, setSelectedHotelId] = useState('');
  const [caption, setCaption] = useState('');
  const [existingPhotos, setExistingPhotos] = useState<ExistingPhoto[]>([]);
  const [newPhotos, setNewPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [editingPost, setEditingPost] = useState<VendorPost | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedHotel = hotels.find((hotel) => hotel.id === selectedHotelId) ?? null;
  const price = getPrice(selectedHotel?.rooms ?? null);
  const photoCount = existingPhotos.length + newPhotos.length;
  const canSave = Boolean(selectedHotel && photoCount > 0 && !saving);

  const loadData = useCallback(async (pull = false) => {
    if (!userId) {
      setLoading(false);
      setError('Sign in again to manage your posts.');
      return;
    }

    setError(null);
    if (pull) setRefreshing(true);
    else setLoading(true);
    try {
      const [hotelResult, postResult] = await Promise.all([
        supabase
          .from('hotels')
          .select('id, name, city, country, approval_status, rooms')
          .eq('owner_id', userId)
          .eq('approval_status', 'approved')
          .order('name'),
        supabase
          .from('vendor_posts')
          .select('id, hotel_id, vendor_name, caption, image_urls, image_paths, visibility, created_at, hotels(name, city, rooms)')
          .eq('vendor_id', userId)
          .neq('visibility', 'deleted')
          .order('created_at', { ascending: false }),
      ]);
      if (hotelResult.error) throw hotelResult.error;
      if (postResult.error) throw postResult.error;
      const nextPosts = (postResult.data ?? []) as VendorPost[];
      setHotels((hotelResult.data ?? []) as HotelOption[]);
      setPosts(nextPosts);

      const postIds = nextPosts.map((post) => post.id);
      if (postIds.length) {
        const [likeResult, commentResult] = await Promise.all([
          supabase.from('vendor_post_likes').select('post_id').in('post_id', postIds),
          supabase
            .from('vendor_post_comments')
            .select('id, post_id, author_name, comment, hidden, created_at')
            .in('post_id', postIds)
            .order('created_at', { ascending: true }),
        ]);
        if (likeResult.error) throw likeResult.error;
        if (commentResult.error) throw commentResult.error;

        const likes = (likeResult.data ?? []) as { post_id: string }[];
        const comments = (commentResult.data ?? []) as PostComment[];
        setEngagement(Object.fromEntries(nextPosts.map((post) => [
          post.id,
          {
            likeCount: likes.filter((like) => like.post_id === post.id).length,
            comments: comments.filter((comment) => comment.post_id === post.id),
          },
        ])));
      } else {
        setEngagement({});
      }
    } catch (caughtError) {
      setError(getFailureMessage(caughtError, 'Unable to load your posts.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    void loadData();
  }, [loadData]));

  const selectedPrice = useMemo(() => price, [price]);

  const resetForm = () => {
    setSelectedHotelId('');
    setCaption('');
    setExistingPhotos([]);
    setNewPhotos([]);
    setEditingPost(null);
    setNotice(null);
  };

  const startEditing = (post: VendorPost) => {
    setEditingPost(post);
    setSelectedHotelId(post.hotel_id);
    setCaption(post.caption);
    setExistingPhotos(post.image_urls.map((url, index) => ({ url, path: post.image_paths[index] })));
    setNewPhotos([]);
    setError(null);
    setNotice(null);
  };

  const choosePhotos = async () => {
    setError(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError('Allow photo-library access to add post pictures.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: MAX_POST_PHOTOS - photoCount,
        quality: 0.82,
      });
      if (!result.canceled) {
        setNewPhotos((current) => [...current, ...result.assets].slice(0, MAX_POST_PHOTOS - existingPhotos.length));
      }
    } catch (caughtError) {
      setError(getFailureMessage(caughtError, 'Unable to open your photos.'));
    }
  };

  const uploadPhotos = async (assets: ImagePicker.ImagePickerAsset[]) => {
    if (!userId) throw new Error('Sign in again to manage your posts.');
    const uploads: ExistingPhoto[] = [];
    try {
      for (let index = 0; index < assets.length; index += 1) {
        const asset = assets[index];
        const mimeType = asset.mimeType?.toLowerCase() || 'image/jpeg';
        if (!ALLOWED_IMAGE_TYPES.has(mimeType)) throw new Error('Choose JPEG, PNG, WebP, or HEIC pictures.');
        if ((asset.fileSize ?? 0) > MAX_IMAGE_BYTES) throw new Error('Each picture must be 10 MB or smaller.');
        const response = await fetch(asset.uri);
        if (!response.ok) throw new Error('A selected picture could not be read.');
        const data = await response.arrayBuffer();
        if (data.byteLength > MAX_IMAGE_BYTES) throw new Error('Each picture must be 10 MB or smaller.');
        const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
        const path = `${userId}/posts/${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
        const { error: uploadError } = await supabase.storage
          .from('hotel-images')
          .upload(path, data, { contentType: mimeType, upsert: false });
        if (uploadError) throw uploadError;
        const url = supabase.storage.from('hotel-images').getPublicUrl(path).data.publicUrl;
        uploads.push({ path, url });
      }
      return uploads;
    } catch (caughtError) {
      if (uploads.length) {
        const { error: cleanupError } = await supabase.storage.from('hotel-images').remove(uploads.map((image) => image.path));
        if (cleanupError) {
          throw new Error(`${getFailureMessage(caughtError, 'Picture upload failed.')} Cleanup also failed: ${cleanupError.message}`);
        }
      }
      throw caughtError;
    }
  };

  const savePost = async () => {
    if (!userId || !selectedHotel) return;
    if (photoCount < 1 || photoCount > MAX_POST_PHOTOS) {
      setError('Choose between 1 and 5 pictures.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    let uploaded: ExistingPhoto[] = [];
    let cleanupWarning: string | null = null;
    try {
      uploaded = await uploadPhotos(newPhotos);
      const photos = [...existingPhotos, ...uploaded];
      const payload = {
        hotel_id: selectedHotel.id,
        vendor_id: userId,
        vendor_name: '',
        caption: caption.trim(),
        image_urls: photos.map((image) => image.url),
        image_paths: photos.map((image) => image.path),
      };
      const result = editingPost
        ? await supabase.from('vendor_posts').update(payload).eq('id', editingPost.id).eq('vendor_id', userId).select('id').single()
        : await supabase.from('vendor_posts').insert(payload).select('id').single();
      if (result.error) throw result.error;

      const retained = new Set(photos.map((image) => image.path));
      const obsolete = (editingPost?.image_paths ?? []).filter((path) => !retained.has(path));
      if (obsolete.length) {
        const { error: removeError } = await supabase.storage.from('hotel-images').remove(obsolete);
        if (removeError) {
          cleanupWarning = `Post saved, but removed pictures could not be cleaned up: ${removeError.message}`;
        }
      }
      resetForm();
      if (cleanupWarning) setNotice(cleanupWarning);
      invalidateCached(`vendor-posts:${userId}`);
      await loadData();
    } catch (caughtError) {
      if (uploaded.length) {
        const { error: cleanupError } = await supabase.storage.from('hotel-images').remove(uploaded.map((image) => image.path));
        if (cleanupError) {
          setError(`${getFailureMessage(caughtError, 'Unable to save the post.')} Uploaded-picture cleanup failed: ${cleanupError.message}`);
          setSaving(false);
          return;
        }
      }
      setError(getFailureMessage(caughtError, 'Unable to save the post.'));
    } finally {
      setSaving(false);
    }
  };

  const deletePost = async (post: VendorPost) => {
    if (!userId) return;
    setError(null);
    setNotice(null);
    const { error: deleteError } = await supabase
      .from('vendor_posts')
      .delete()
      .eq('id', post.id)
      .eq('vendor_id', userId);
    if (deleteError) {
      setError(deleteError.message);
      return;
    }
    setPosts((current) => current.filter((item) => item.id !== post.id));
    const { error: cleanupError } = await supabase.storage.from('hotel-images').remove(post.image_paths);
    if (cleanupError) setNotice(`Post deleted, but picture cleanup failed: ${cleanupError.message}`);
  };

  const toggleVisibility = async (post: VendorPost) => {
    const visibility = post.visibility === 'shown' ? 'hidden' : 'shown';
    const { error: updateError } = await supabase
      .from('vendor_posts')
      .update({ visibility })
      .eq('id', post.id);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setPosts((current) => current.map((item) => item.id === post.id ? { ...item, visibility } : item));
  };

  const toggleCommentVisibility = async (postId: string, comment: PostComment) => {
    setError(null);
    const { error: updateError } = await supabase
      .from('vendor_post_comments')
      .update({ hidden: !comment.hidden })
      .eq('id', comment.id);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setEngagement((current) => ({
      ...current,
      [postId]: {
        likeCount: current[postId]?.likeCount ?? 0,
        comments: (current[postId]?.comments ?? []).map((item) =>
          item.id === comment.id ? { ...item, hidden: !item.hidden } : item
        ),
      },
    }));
  };

  if (Platform.OS !== 'web') {
    return <View style={styles.noticeScreen}><Text style={styles.noticeTitle}>Post management is available on the vendor web app.</Text></View>;
  }

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadData(true)} />}
    >
      <View style={styles.pageHeading}>
        <View>
          <Text style={styles.eyebrow}>VENDOR WEB</Text>
          <Text style={styles.heading}>My Posts</Text>
          <Text style={styles.subtitle}>Create and manage the hotel posts customers see in the mobile feed.</Text>
        </View>
        <Ionicons name="images-outline" size={28} color="#4B5563" />
      </View>

      <View style={styles.formCard}>
        <Text style={styles.sectionTitle}>{editingPost ? 'Edit post' : 'Create post'}</Text>
        {editingPost ? (
          <View style={styles.hotelSelect}>
            <Text style={styles.label}>Hotel</Text>
            <Text style={styles.hotelLabel}>{editingPost.hotels?.name ?? selectedHotel?.name}</Text>
            {selectedPrice !== null ? <Text style={styles.priceLabel}>Le {selectedPrice.toLocaleString()} per night · from hotel rates</Text> : null}
          </View>
        ) : (
          <View style={styles.hotelOptions}>
            <Text style={styles.label}>Select hotel</Text>
            {hotels.length ? hotels.map((hotel) => {
              const hotelPrice = getPrice(hotel.rooms);
              return (
                <TouchableOpacity
                  key={hotel.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: selectedHotelId === hotel.id }}
                  style={[styles.hotelOption, selectedHotelId === hotel.id && styles.hotelOptionSelected]}
                  onPress={() => setSelectedHotelId(hotel.id)}
                >
                  <View style={styles.optionCopy}>
                    <Text style={styles.hotelLabel}>{hotel.name}</Text>
                    <Text style={styles.mutedText}>{hotel.city}, {hotel.country}</Text>
                    {hotelPrice !== null ? <Text style={styles.priceLabel}>Le {hotelPrice.toLocaleString()} per night · from hotel rates</Text> : null}
                  </View>
                  {selectedHotelId === hotel.id ? <Ionicons name="checkmark-circle" size={21} color="#16803C" /> : null}
                </TouchableOpacity>
              );
            }) : <Text style={styles.mutedText}>You need an approved hotel before you can create a post.</Text>}
          </View>
        )}

        <Text style={styles.label}>Pictures ({photoCount}/{MAX_POST_PHOTOS})</Text>
        <View style={styles.photoRow}>
          {existingPhotos.map((photo) => (
            <View key={photo.path} style={styles.photoWrap}>
              <Image source={{ uri: photo.url }} style={styles.photo} />
              <TouchableOpacity style={styles.removePhoto} onPress={() => setExistingPhotos((current) => current.filter((item) => item.path !== photo.path))}>
                <Ionicons name="close" size={15} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          ))}
          {newPhotos.map((photo) => (
            <View key={photo.uri} style={styles.photoWrap}>
              <Image source={{ uri: photo.uri }} style={styles.photo} />
              <TouchableOpacity style={styles.removePhoto} onPress={() => setNewPhotos((current) => current.filter((item) => item.uri !== photo.uri))}>
                <Ionicons name="close" size={15} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          ))}
          {photoCount < MAX_POST_PHOTOS ? (
            <TouchableOpacity style={styles.addPhoto} onPress={() => void choosePhotos()} accessibilityRole="button">
              <Ionicons name="add" size={24} color="#4B5563" />
              <Text style={styles.addPhotoText}>Add pictures</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        <Text style={styles.helper}>Choose 1 to 5 pictures. JPEG, PNG, WebP, or HEIC; 10 MB max each.</Text>

        <Text style={styles.label}>Caption</Text>
        <TextInput
          value={caption}
          onChangeText={setCaption}
          placeholder="Write a caption for your hotel post"
          multiline
          maxLength={2000}
          style={styles.captionInput}
          textAlignVertical="top"
        />
        <Text style={styles.captionCount}>{caption.length}/2000</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {notice ? <Text style={styles.noticeText}>{notice}</Text> : null}
        <View style={styles.formActions}>
          {editingPost ? (
            <TouchableOpacity style={styles.cancelButton} onPress={resetForm}>
              <Text style={styles.cancelText}>Cancel edit</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[styles.saveButton, (!canSave || saving) && styles.disabledButton]}
            onPress={() => void savePost()}
            disabled={!canSave}
          >
            {saving ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
            <Text style={styles.saveButtonText}>{saving ? 'Saving…' : editingPost ? 'Save changes' : 'Publish post'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.postsHeading}>
        <Text style={styles.sectionTitle}>Your posts</Text>
        <Text style={styles.mutedText}>{posts.length} {posts.length === 1 ? 'post' : 'posts'}</Text>
      </View>
      {loading ? <ActivityIndicator color="#4B5563" /> : null}
      {!loading && posts.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="images-outline" size={28} color="#8A98A4" />
          <Text style={styles.hotelLabel}>No posts created yet</Text>
          <Text style={styles.mutedText}>Create a post above to share an approved hotel with customers.</Text>
        </View>
      ) : null}
      {posts.map((post) => {
        const postEngagement = engagement[post.id] ?? { likeCount: 0, comments: [] };
        const visibleCommentCount = postEngagement.comments.filter((comment) => !comment.hidden).length;
        return (
          <View key={post.id} style={styles.postCard}>
            <Image source={{ uri: post.image_urls[0] }} style={styles.postImage} resizeMode="cover" />
            <View style={styles.postCopy}>
              <View style={styles.postTitleRow}>
                <View style={styles.optionCopy}>
                  <Text style={styles.hotelLabel}>{post.hotels?.name ?? 'Hotel'}</Text>
                  <Text style={styles.mutedText}>{post.hotels?.city ?? ''}</Text>
                </View>
                <Text style={[styles.visibility, post.visibility === 'shown' ? styles.shown : styles.hidden]}>
                  {post.visibility === 'shown' ? 'Shown' : 'Hidden'}
                </Text>
              </View>
              <Text style={styles.postCaption} numberOfLines={3}>{post.caption || 'No caption'}</Text>
              {getPrice(post.hotels?.rooms ?? null) !== null ? (
                <Text style={styles.priceLabel}>Le {getPrice(post.hotels?.rooms ?? null)?.toLocaleString()} per night · from hotel rates</Text>
              ) : null}
              <View style={styles.engagementSummary}>
                <View style={styles.engagementStat}>
                  <Ionicons name="heart" size={15} color="#D92D45" />
                  <Text style={styles.engagementText}>{postEngagement.likeCount} {postEngagement.likeCount === 1 ? 'like' : 'likes'}</Text>
                </View>
                <View style={styles.engagementStat}>
                  <Ionicons name="chatbubble" size={15} color="#475467" />
                  <Text style={styles.engagementText}>{visibleCommentCount} visible comments</Text>
                </View>
              </View>
              {postEngagement.comments.length ? (
                <View style={styles.commentList}>
                  {postEngagement.comments.map((comment) => (
                    <View key={comment.id} style={[styles.commentItem, comment.hidden && styles.commentHidden]}>
                      <View style={styles.commentCopy}>
                        <Text style={styles.commentAuthor}>{comment.author_name}</Text>
                        <Text style={styles.commentText}>{comment.comment}</Text>
                        <Text style={styles.commentTime}>{new Date(comment.created_at).toLocaleString()}</Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => void toggleCommentVisibility(post.id, comment)}
                        style={styles.commentAction}
                        accessibilityRole="button"
                        accessibilityLabel={comment.hidden ? 'Show comment' : 'Hide comment'}
                      >
                        <Ionicons name={comment.hidden ? 'eye-outline' : 'eye-off-outline'} size={16} color="#475467" />
                        <Text style={styles.commentActionText}>{comment.hidden ? 'Show' : 'Hide'}</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              ) : (
                <Text style={styles.noComments}>No comments yet</Text>
              )}
              <View style={styles.postActions}>
                <TouchableOpacity onPress={() => startEditing(post)} style={styles.actionButton}>
                  <Ionicons name="create-outline" size={16} color="#344054" /><Text style={styles.actionText}>Edit</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => void toggleVisibility(post)} style={styles.actionButton}>
                  <Ionicons name={post.visibility === 'shown' ? 'eye-off-outline' : 'eye-outline'} size={16} color="#344054" />
                  <Text style={styles.actionText}>{post.visibility === 'shown' ? 'Hide post' : 'Show post'}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => void deletePost(post)} style={styles.actionButton}>
                  <Ionicons name="trash-outline" size={16} color="#B42318" /><Text style={[styles.actionText, styles.deleteText]}>Delete</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  noticeScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  noticeTitle: { color: '#17212C', fontSize: 18, fontWeight: '700', textAlign: 'center' },
  container: { width: '100%', maxWidth: 1050, alignSelf: 'center', padding: 24, gap: 18 },
  pageHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 20, borderRadius: 16, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E4EAEB' },
  eyebrow: { color: '#667085', fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
  heading: { marginTop: 4, color: '#17212C', fontSize: 28, fontWeight: '800' },
  subtitle: { marginTop: 5, maxWidth: 650, color: '#667085', fontSize: 14, lineHeight: 21 },
  formCard: { padding: 20, borderWidth: 1, borderColor: '#E4EAEB', borderRadius: 16, backgroundColor: '#FFFFFF', gap: 10 },
  sectionTitle: { color: '#17212C', fontSize: 19, fontWeight: '800' },
  hotelOptions: { gap: 8 },
  hotelSelect: { padding: 12, borderWidth: 1, borderColor: '#E4EAEB', borderRadius: 10 },
  label: { marginTop: 4, color: '#344054', fontSize: 13, fontWeight: '700' },
  hotelOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 12, borderWidth: 1, borderColor: '#E4EAEB', borderRadius: 10 },
  hotelOptionSelected: { borderColor: '#4B5563', backgroundColor: '#F8FAFC' },
  optionCopy: { flex: 1, gap: 3 },
  hotelLabel: { color: '#17212C', fontSize: 14, fontWeight: '700' },
  mutedText: { color: '#667085', fontSize: 12 },
  priceLabel: { marginTop: 3, color: '#344054', fontSize: 12, fontWeight: '700' },
  photoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  photoWrap: { position: 'relative' },
  photo: { width: 92, height: 82, borderRadius: 9, backgroundColor: '#F2F4F7' },
  removePhoto: { position: 'absolute', top: 4, right: 4, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#101828' },
  addPhoto: { width: 92, height: 82, borderWidth: 1, borderStyle: 'dashed', borderColor: '#98A2B3', borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  addPhotoText: { color: '#475467', fontSize: 10, fontWeight: '600' },
  helper: { color: '#667085', fontSize: 11 },
  captionInput: { minHeight: 92, padding: 12, borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 10, color: '#17212C', fontSize: 14 },
  captionCount: { alignSelf: 'flex-end', color: '#667085', fontSize: 11 },
  error: { color: '#B42318', fontSize: 13 },
  noticeText: { color: '#9A6700', fontSize: 13 },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  saveButton: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16, borderRadius: 9, backgroundColor: '#4B5563' },
  disabledButton: { opacity: 0.55 },
  saveButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  cancelButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 14 },
  cancelText: { color: '#475467', fontSize: 13, fontWeight: '700' },
  postsHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 2 },
  emptyCard: { alignItems: 'center', gap: 9, padding: 30, borderWidth: 1, borderColor: '#E4EAEB', borderRadius: 14, backgroundColor: '#FFFFFF' },
  postCard: { overflow: 'hidden', flexDirection: 'row', borderWidth: 1, borderColor: '#E4EAEB', borderRadius: 14, backgroundColor: '#FFFFFF' },
  postImage: { width: 180, minHeight: 178, backgroundColor: '#F2F4F7' },
  postCopy: { flex: 1, padding: 15, gap: 9 },
  postTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  visibility: { paddingHorizontal: 9, paddingVertical: 4, overflow: 'hidden', borderRadius: 12, fontSize: 11, fontWeight: '700' },
  shown: { color: '#067647', backgroundColor: '#ECFDF3' },
  hidden: { color: '#475467', backgroundColor: '#F2F4F7' },
  postCaption: { color: '#344054', fontSize: 13, lineHeight: 19 },
  engagementSummary: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, paddingVertical: 8, borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#EAECF0' },
  engagementStat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  engagementText: { color: '#475467', fontSize: 12, fontWeight: '700' },
  commentList: { gap: 8 },
  commentItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 10, borderRadius: 9, backgroundColor: '#F8FAFC' },
  commentHidden: { opacity: 0.72, backgroundColor: '#F2F4F7' },
  commentCopy: { flex: 1, gap: 3 },
  commentAuthor: { color: '#344054', fontSize: 12, fontWeight: '800' },
  commentText: { color: '#475467', fontSize: 12, lineHeight: 18 },
  commentTime: { color: '#98A2B3', fontSize: 10 },
  commentAction: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, borderRadius: 8, backgroundColor: '#FFFFFF' },
  commentActionText: { color: '#475467', fontSize: 11, fontWeight: '700' },
  noComments: { color: '#98A2B3', fontSize: 12 },
  postActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 'auto' },
  actionButton: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 5 },
  actionText: { color: '#344054', fontSize: 12, fontWeight: '700' },
  deleteText: { color: '#B42318' },
});
