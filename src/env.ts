export const appConfig = {
  appName: 'Hotel Management',
  backendUrl: process.env.EXPO_PUBLIC_BACKEND_URL || 'https://sl-stays-backend.onrender.com',
} as const;
