import { Alert, Platform } from 'react-native';

export const confirmDestructiveAction = (
  title: string,
  message: string,
  actionLabel: string,
  onConfirm: () => void,
) => {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.confirm(`${title}\n\n${message}`)) {
      onConfirm();
    }
    return;
  }

  Alert.alert(
    title,
    message,
    [
      { text: 'Keep items', style: 'cancel' },
      { text: actionLabel, style: 'destructive', onPress: onConfirm },
    ],
    { cancelable: true },
  );
};
