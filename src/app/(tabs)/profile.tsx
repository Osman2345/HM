import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { Link, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/auth.store';
import { useLanguage } from '@/i18n/LanguageProvider';

const MAX_PROFILE_IMAGE_BYTES = 8 * 1024 * 1024;
const PROFILE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const getProfileImagePath = (imageUrl: string | null, userId: string) => {
  const marker = '/storage/v1/object/public/profile-images/';
  const imagePath = imageUrl?.split(marker)[1]?.split('?')[0];
  if (!imagePath) return null;
  try {
    const decodedPath = decodeURIComponent(imagePath);
    return decodedPath.startsWith(`${userId}/`) ? decodedPath : null;
  } catch {
    return null;
  }
};

export default function ProfileScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const desktopWeb = Platform.OS === 'web' && width >= 769;
  const { t } = useLanguage();
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [fullNameDraft, setFullNameDraft] = useState('');
  const [phoneDraft, setPhoneDraft] = useState('');
  const [countryDraft, setCountryDraft] = useState('');
  const [postalCodeDraft, setPostalCodeDraft] = useState('');
  const profile = useAuthStore((state) => state.profile);
  const userId = useAuthStore((state) => state.session?.user.id ?? null);
  const signOut = useAuthStore((state: { signOut: () => Promise<void> }) => state.signOut);
  const refreshProfile = useAuthStore((state) => state.refreshProfile);
  const name = profile?.fullname?.trim() || 'traveller';
  const initials = profile?.fullname
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'SL';

  const openProfileEditor = () => {
    setFullNameDraft(profile?.fullname ?? '');
    setPhoneDraft(profile?.phone ?? '');
    setCountryDraft(profile?.country ?? '');
    setPostalCodeDraft(profile?.postal_code ?? '');
    setProfileError(null);
    setProfileNotice(null);
    setEditingProfile(true);
  };

  const saveProfile = async () => {
    if (!userId || savingProfile) return;
    if (!fullNameDraft.trim()) {
      setProfileError(t('Enter your name'));
      return;
    }

    setSavingProfile(true);
    setProfileError(null);
    setProfileNotice(null);
    let profileSaved = false;
    try {
      const { error } = await supabase
        .from('users')
        .update({
          fullname: fullNameDraft.trim(),
          phone: phoneDraft.trim() || null,
          country: countryDraft.trim() || null,
          postal_code: postalCodeDraft.trim() || null,
        })
        .eq('id', userId);
      if (error) throw error;
      profileSaved = true;
      setEditingProfile(false);
      await refreshProfile();
      setProfileNotice(t('Profile updated'));
    } catch {
      setProfileError(profileSaved ? t('Profile saved but could not be refreshed') : t('Unable to update profile'));
    } finally {
      setSavingProfile(false);
    }
  };

  const chooseProfileImage = async () => {
    if (!userId || uploadingPhoto) {
      if (!userId) router.push('/login');
      return;
    }

    setProfileError(null);
    setProfileNotice(null);
    setUploadingPhoto(true);
    let uploadedPath: string | null = null;
    let imageSaved = false;
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setProfileError(t('Allow photo access to choose a profile picture'));
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.82,
      });
      if (result.canceled) return;

      const image = result.assets[0];
      const mimeType = image.mimeType?.toLowerCase() || 'image/jpeg';
      if (!PROFILE_IMAGE_TYPES.has(mimeType)) {
        setProfileError(t('Choose a JPEG, PNG, or WebP profile picture'));
        return;
      }

      const response = await fetch(image.uri);
      if (!response.ok) throw new Error('Unable to read the selected image.');
      const data = await response.arrayBuffer();
      if (data.byteLength > MAX_PROFILE_IMAGE_BYTES) {
        setProfileError(t('Profile picture must be 8 MB or smaller'));
        return;
      }

      const extension = mimeType.split('/')[1];
      uploadedPath = `${userId}/profile-${Date.now()}.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from('profile-images')
        .upload(uploadedPath, data, { contentType: mimeType, upsert: false });
      if (uploadError) throw uploadError;

      const imageUrl = supabase.storage.from('profile-images').getPublicUrl(uploadedPath).data.publicUrl;
      const { error: updateError } = await supabase
        .from('users')
        .update({ profile_image: imageUrl })
        .eq('id', userId);
      if (updateError) throw updateError;
      imageSaved = true;

      try {
        await refreshProfile();
      } catch {
        setProfileError(t('Profile photo saved but could not be refreshed'));
        return;
      }

      setProfileNotice(t('Profile photo updated'));
      const previousPath = getProfileImagePath(profile?.profile_image ?? null, userId);
      if (previousPath && previousPath !== uploadedPath) {
        try {
          const { error: cleanupError } = await supabase.storage.from('profile-images').remove([previousPath]);
          if (cleanupError) setProfileNotice(t('Profile photo updated but old photo could not be removed'));
        } catch {
          setProfileNotice(t('Profile photo updated but old photo could not be removed'));
        }
      }
    } catch {
      setProfileError(t('Unable to update profile photo'));
    } finally {
      try {
        if (uploadedPath && !imageSaved) {
          const { error: cleanupError } = await supabase.storage.from('profile-images').remove([uploadedPath]);
          if (cleanupError) setProfileError(t('Unable to clean up uploaded profile photo'));
        }
      } catch {
        setProfileError(t('Unable to clean up uploaded profile photo'));
      } finally {
        setUploadingPhoto(false);
      }
    }
  };

  const handleSignOut = async () => {
    setSignOutError(null);
    setSigningOut(true);
    try {
      await signOut();
      router.replace('/login');
    } catch (caughtError) {
      setSignOutError(caughtError instanceof Error ? caughtError.message : 'Unable to sign out.');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <View style={styles.screen}>
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.hero}>
        <View style={[styles.heroTopRow, desktopWeb && styles.desktopHidden]}>
          <View style={styles.brand}>
            <View style={styles.brandMark}><Ionicons name="bed" size={17} color="#FFFFFF" /></View>
            <Text style={styles.brandName}>SL <Text style={styles.brandAccent}>STAY</Text></Text>
          </View>
          <TouchableOpacity
            style={styles.heroIconButton}
            onPress={() => router.push('/notifications')}
            hitSlop={8}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Open notifications"
          >
            <Ionicons name="notifications-outline" size={20} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
        <View style={styles.accountSummary}>
          <TouchableOpacity
            style={styles.avatar}
            onPress={() => void chooseProfileImage()}
            disabled={uploadingPhoto}
            accessibilityRole="button"
            accessibilityLabel={t('Change profile picture')}
          >
            {profile?.profile_image ? (
              <Image source={{ uri: profile.profile_image }} style={styles.avatarImage} />
            ) : (
              <Text style={styles.avatarText}>{initials}</Text>
            )}
            <View style={styles.avatarCamera}>
              {uploadingPhoto
                ? <ActivityIndicator size="small" color="#FFFFFF" />
                : <Ionicons name="camera" size={13} color="#FFFFFF" />}
            </View>
          </TouchableOpacity>
          <View style={styles.accountDetails}>
            <Text style={styles.greeting}>Hi, {name}</Text>
            <Text style={styles.memberLabel}>
              {profile ? 'SL Stay traveller' : t('Sign in to manage your stays')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={19} color="#D1D5DB" />
        </View>
      </View>

      {profile?.email ? (
        <View style={styles.emailCard}>
          <Ionicons name="mail-outline" size={18} color="#4B5563" />
          <Text style={styles.email} numberOfLines={1}>{profile.email}</Text>
        </View>
      ) : null}
      {profile && (profile.phone || profile.country || profile.postal_code) ? (
        <View style={styles.profileDetailsCard}>
          {profile.phone ? (
            <View style={styles.profileDetailRow}>
              <Ionicons name="call-outline" size={16} color="#4B5563" />
              <Text style={styles.profileDetailText}>{t('Phone number')}: {profile.phone}</Text>
            </View>
          ) : null}
          {profile.country ? (
            <View style={styles.profileDetailRow}>
              <Ionicons name="location-outline" size={16} color="#4B5563" />
              <Text style={styles.profileDetailText}>{t('Country')}: {profile.country}</Text>
            </View>
          ) : null}
          {profile.postal_code ? (
            <View style={styles.profileDetailRow}>
              <Ionicons name="mail-outline" size={16} color="#4B5563" />
              <Text style={styles.profileDetailText}>{t('Postal code')}: {profile.postal_code}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {profileError ? <Text accessibilityRole="alert" style={styles.profileMessageError}>{profileError}</Text> : null}
      {profileNotice ? <Text style={styles.profileMessageSuccess}>{profileNotice}</Text> : null}

      <MenuSection title="YOUR TRAVEL" rows={[
        { title: t('Saved stays'), icon: 'heart-outline', onPress: () => router.push('/(tabs)/favorites') },
        { title: t('My Bookings'), icon: 'calendar-outline', href: '/(tabs)/bookings' },
        { title: 'Notifications', icon: 'notifications-outline', href: '/notifications' },
      ]} />

      <MenuSection title="YOUR ACCOUNT" rows={[
        ...(profile
          ? [
            { title: t('Edit profile'), icon: 'create-outline' as const, onPress: openProfileEditor },
            { title: 'Email address', icon: 'person-outline' as const, detail: profile.email ?? 'Not provided' },
          ]
          : [{ title: 'Sign in or create an account', icon: 'person-outline' as const, onPress: () => router.push('/login') }]),
        ...(profile?.role === 'admin'
          ? [{ title: 'Admin workspace', icon: 'grid-outline' as const, onPress: () => router.push('/(admin)/dashboard') }]
          : []),
        ...(profile?.role === 'vendor' && profile.vendor_status === 'approved'
          ? [{ title: 'Partner workspace', icon: 'business-outline' as const, onPress: () => router.push('/(vendor)/dashboard') }]
          : []),
      ]} />

      {profile ? (
        <>
          {signOutError ? <Text style={styles.signOutError}>{signOutError}</Text> : null}
          <TouchableOpacity
            style={[styles.signOutButton, signingOut && styles.signOutButtonDisabled]}
            onPress={() => void handleSignOut()}
            disabled={signingOut}
            accessibilityRole="button"
          >
            <Ionicons name="log-out-outline" size={18} color="#B42318" />
            <Text style={styles.signOutText}>{signingOut ? 'Signing out…' : t('Logout')}</Text>
          </TouchableOpacity>
        </>
      ) : null}

      <View style={styles.footer}>
        <Text style={styles.footerBrand}>SL STAY</Text>
        <Text style={styles.footerCaption}>Stay local. Feel at home.</Text>
      </View>
    </ScrollView>
    <Modal
      visible={editingProfile}
      transparent
      animationType="slide"
      onRequestClose={() => setEditingProfile(false)}
    >
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <TouchableOpacity
          style={styles.modalScrim}
          activeOpacity={1}
          onPress={() => setEditingProfile(false)}
          accessibilityRole="button"
          accessibilityLabel={t('Close profile editor')}
        />
        <ScrollView
          style={styles.editorCard}
          contentContainerStyle={styles.editorContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.editorHeader}>
            <Text style={styles.editorTitle}>{t('Edit profile')}</Text>
            <TouchableOpacity
              onPress={() => setEditingProfile(false)}
              accessibilityRole="button"
              accessibilityLabel={t('Close profile editor')}
              hitSlop={10}
              style={styles.editorClose}
            >
              <Ionicons name="close" size={22} color="#344054" />
            </TouchableOpacity>
          </View>
          <Text style={styles.editorLabel}>{t('Full name')}</Text>
          <TextInput value={fullNameDraft} onChangeText={setFullNameDraft} style={styles.editorInput} autoCapitalize="words" />
          <Text style={styles.editorLabel}>{t('Phone number')}</Text>
          <TextInput value={phoneDraft} onChangeText={setPhoneDraft} style={styles.editorInput} keyboardType="phone-pad" />
          <Text style={styles.editorLabel}>{t('Country')}</Text>
          <TextInput value={countryDraft} onChangeText={setCountryDraft} style={styles.editorInput} autoCapitalize="words" />
          <Text style={styles.editorLabel}>{t('Postal code')}</Text>
          <TextInput value={postalCodeDraft} onChangeText={setPostalCodeDraft} style={styles.editorInput} autoCapitalize="characters" />
          {profileError ? <Text accessibilityRole="alert" style={styles.profileMessageError}>{profileError}</Text> : null}
          <View style={styles.editorActions}>
            <TouchableOpacity style={styles.editorCancel} onPress={() => setEditingProfile(false)} disabled={savingProfile}>
              <Text style={styles.editorCancelText}>{t('Cancel')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.editorSave} onPress={() => void saveProfile()} disabled={savingProfile}>
              {savingProfile ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
              <Text style={styles.editorSaveText}>{t('Save changes')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
    </View>
  );
}

type MenuRow = {
  title: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  href?: '/(tabs)/favorites' | '/(tabs)/bookings' | '/notifications';
  detail?: string;
  onPress?: () => void;
};

function MenuSection({ title, rows }: { title: string; rows: MenuRow[] }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionHeading}>{title}</Text>
      <View style={styles.menuCard}>
        {rows.map((row, index) => {
          const content = (
            <>
              <View style={styles.rowIcon}><Ionicons name={row.icon} size={18} color="#374151" /></View>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{row.title}</Text>
                {row.detail ? <Text style={styles.rowDetail}>{row.detail}</Text> : null}
              </View>
              <Ionicons name="chevron-forward" size={17} color="#9BA9B1" />
            </>
          );
          const rowStyle = StyleSheet.flatten([
            styles.menuRow,
            index < rows.length - 1 ? styles.menuRowDivider : null,
          ]);

          if (row.href) {
            return (
              <Link key={row.title} href={row.href} asChild>
                <TouchableOpacity style={rowStyle} activeOpacity={0.75}>{content}</TouchableOpacity>
              </Link>
            );
          }

          return (
            <TouchableOpacity key={row.title} style={rowStyle} onPress={row.onPress} disabled={!row.onPress} activeOpacity={0.75}>
              {content}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingBottom: 28,
    backgroundColor: '#F5F6F7',
  },
  hero: {
    paddingTop: 17,
    paddingHorizontal: 19,
    paddingBottom: 20,
    backgroundColor: '#111827',
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  desktopHidden: {
    display: 'none',
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandMark: {
    width: 31,
    height: 31,
    borderRadius: 10,
    backgroundColor: '#4B5563',
    justifyContent: 'center',
    alignItems: 'center',
  },
  brandName: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 1,
  },
  brandAccent: {
    color: '#F2B544',
  },
  heroIconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: '#64748B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountSummary: {
    marginTop: 20,
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    position: 'relative',
    width: 47,
    height: 47,
    borderRadius: 24,
    backgroundColor: '#F2B544',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFE3A5',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 24,
  },
  avatarCamera: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#111827',
    borderRadius: 10,
    backgroundColor: '#4B5563',
  },
  avatarText: {
    color: '#1F2937',
    fontSize: 16,
    fontWeight: '800',
  },
  accountDetails: {
    flex: 1,
    marginLeft: 12,
  },
  greeting: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
  },
  memberLabel: {
    marginTop: 3,
    color: '#E5E7EB',
    fontSize: 12,
  },
  emailCard: {
    marginTop: 13,
    marginHorizontal: 17,
    paddingHorizontal: 14,
    minHeight: 45,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  email: {
    flex: 1,
    color: '#536674',
    fontSize: 13,
  },
  profileDetailsCard: {
    marginTop: 9,
    marginHorizontal: 17,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    gap: 9,
  },
  profileDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  profileDetailText: {
    flex: 1,
    color: '#536674',
    fontSize: 12,
  },
  screen: {
    flex: 1,
  },
  profileMessageError: {
    marginHorizontal: 18,
    marginTop: 10,
    color: '#B42318',
    fontSize: 12,
  },
  profileMessageSuccess: {
    marginHorizontal: 18,
    marginTop: 10,
    color: '#067647',
    fontSize: 12,
  },
  section: {
    marginTop: 20,
  },
  sectionHeading: {
    marginHorizontal: 20,
    marginBottom: 8,
    color: '#374151',
    fontSize: 12,
    fontWeight: '800',
  },
  menuCard: {
    marginHorizontal: 16,
    paddingHorizontal: 13,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
  },
  menuRow: {
    minHeight: 55,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  menuRowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E8ECEE',
  },
  rowIcon: {
    width: 31,
    height: 31,
    borderRadius: 10,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    color: '#374151',
    fontSize: 13,
    fontWeight: '600',
  },
  rowDetail: {
    marginTop: 2,
    color: '#7E8C95',
    fontSize: 11,
  },
  signOutButton: {
    marginHorizontal: 16,
    marginTop: 18,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#F0D6D3',
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  signOutText: {
    color: '#B42318',
    fontSize: 13,
    fontWeight: '700',
  },
  signOutError: {
    marginHorizontal: 20,
    marginTop: 12,
    color: '#B42318',
    fontSize: 12,
    textAlign: 'center',
  },
  signOutButtonDisabled: {
    opacity: 0.6,
  },
  footer: {
    marginTop: 24,
    alignItems: 'center',
  },
  footerBrand: {
    color: '#4B5563',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  footerCaption: {
    marginTop: 4,
    color: '#86939B',
    fontSize: 11,
  },
  modalBackdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    backgroundColor: 'rgba(16, 24, 40, 0.48)',
  },
  modalScrim: {
    ...StyleSheet.absoluteFillObject,
  },
  editorCard: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '90%',
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
  },
  editorContent: {
    padding: 20,
    gap: 9,
  },
  editorHeader: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  editorTitle: {
    color: '#17212C',
    fontSize: 19,
    fontWeight: '800',
  },
  editorClose: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: '#F2F4F7',
  },
  editorLabel: {
    marginTop: 4,
    color: '#344054',
    fontSize: 12,
    fontWeight: '700',
  },
  editorInput: {
    minHeight: 46,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 10,
    color: '#17212C',
    backgroundColor: '#FFFFFF',
    fontSize: 14,
  },
  editorActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
  },
  editorCancel: {
    minHeight: 42,
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  editorCancelText: {
    color: '#475467',
    fontSize: 13,
    fontWeight: '700',
  },
  editorSave: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: '#4B5563',
  },
  editorSaveText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
});
