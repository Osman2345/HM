import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLanguage } from '@/i18n/LanguageProvider';
import type { UserLanguage } from '@/i18n/translations';

const languages: UserLanguage[] = ['en', 'fr', 'es'];

export default function LanguageSelector() {
  const { language, setLanguage } = useLanguage();

  return (
    <View accessibilityLabel="Choose language" style={styles.container}>
      {languages.map((option, index) => (
        <View key={option} style={styles.optionWrap}>
          {index > 0 ? <Text style={styles.separator}>|</Text> : null}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ selected: language === option }}
            onPress={() => setLanguage(option)}
            style={styles.option}
          >
            <Text style={[styles.label, language === option && styles.selected]}>{option.toUpperCase()}</Text>
          </TouchableOpacity>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 16, backgroundColor: '#FFFFFF' },
  optionWrap: { flexDirection: 'row', alignItems: 'center' },
  option: { paddingHorizontal: 6, paddingVertical: 4 },
  label: { color: '#64748B', fontSize: 12, fontWeight: '700' },
  selected: { color: '#17212C' },
  separator: { color: '#CBD5E1', fontSize: 12 },
});
