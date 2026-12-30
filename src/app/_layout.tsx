import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '@/store/auth.store';
import { LanguageProvider } from '@/i18n/LanguageProvider';

export default function RootLayout() {
  const initialize = useAuthStore((state: { initialize: () => Promise<void> }) => state.initialize);
  const session = useAuthStore((state: { session: unknown }) => state.session);
  const pathname = usePathname();
  const currentWebUrlRef = useRef('');

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }

    currentWebUrlRef.current = window.location.href;
  }, [pathname, session]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !session) {
      return;
    }

    const handlePopState = () => {
      const currentUrl = currentWebUrlRef.current || window.location.href;
      window.location.replace(currentUrl);
    };

    const currentUrl = currentWebUrlRef.current || window.location.href;
    window.history.pushState({ slStayAuthGuard: true }, '', currentUrl);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [session]);

  return (
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <SafeAreaView style={styles.safeArea} edges={Platform.OS === 'web' ? [] : ['top']}>
          <StatusBar style="dark" />
          <LanguageProvider>
            <Stack screenOptions={{ headerShown: false }} />
          </LanguageProvider>
        </SafeAreaView>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
});
