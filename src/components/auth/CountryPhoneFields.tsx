import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { phoneCountries, type PhoneCountry } from '@/lib/phone-countries';

interface CountryPhoneFieldsProps {
  country: PhoneCountry;
  phoneCountry: PhoneCountry;
  phoneNumber: string;
  onCountryChange: (country: PhoneCountry) => void;
  onPhoneCountryChange: (country: PhoneCountry) => void;
  onPhoneNumberChange: (phoneNumber: string) => void;
}

export default function CountryPhoneFields({
  country,
  phoneCountry,
  phoneNumber,
  onCountryChange,
  onPhoneCountryChange,
  onPhoneNumberChange,
}: CountryPhoneFieldsProps) {
  const [picker, setPicker] = useState<'country' | 'phone' | null>(null);
  const [search, setSearch] = useState('');
  const filteredCountries = phoneCountries.filter((option) => (
    option.name.toLowerCase().includes(search.trim().toLowerCase())
    || option.dialCode.includes(search.trim())
  ));

  const openPicker = (type: 'country' | 'phone') => {
    setSearch('');
    setPicker(type);
  };

  const selectCountry = (selected: PhoneCountry) => {
    if (picker === 'country') {
      onCountryChange(selected);
      onPhoneCountryChange(selected);
    } else {
      onPhoneCountryChange(selected);
    }
    setPicker(null);
  };

  return (
    <>
      <Text style={styles.label}>Country</Text>
      <Pressable
        style={styles.selector}
        onPress={() => openPicker('country')}
        accessibilityRole="button"
        accessibilityLabel={`Country: ${country.name}. Choose a country.`}
      >
        <Ionicons name="location-outline" size={17} color="#64748B" />
        <Text style={styles.selectorText}>{country.name}</Text>
        <Ionicons name="chevron-down" size={17} color="#64748B" />
      </Pressable>
      <Text style={styles.label}>Phone number</Text>
      <View style={styles.phoneInput}>
        <Pressable
          style={styles.dialCodeSelector}
          onPress={() => openPicker('phone')}
          accessibilityRole="button"
          accessibilityLabel={`Calling code ${phoneCountry.dialCode}. Choose a calling code.`}
        >
          <Text style={styles.dialCodeText}>{phoneCountry.dialCode}</Text>
          <Ionicons name="chevron-down" size={15} color="#64748B" />
        </Pressable>
        <TextInput
          value={phoneNumber}
          onChangeText={(value) => onPhoneNumberChange(value.replace(/\D/g, '').slice(0, 14))}
          placeholder="Phone number"
          placeholderTextColor="#94A3B8"
          style={styles.phoneNumberInput}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          maxLength={14}
        />
      </View>
      <Text style={styles.helper}>Select a calling code, then enter the remaining digits of your number.</Text>
      <Modal
        visible={picker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPicker(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.pickerCard}>
            <View style={styles.pickerHeader}>
              <View>
                <Text style={styles.pickerTitle}>
                  {picker === 'phone' ? 'Choose calling code' : 'Choose country'}
                </Text>
                <Text style={styles.pickerSubtitle}>Search and select an option</Text>
              </View>
              <Pressable onPress={() => setPicker(null)} accessibilityLabel="Close country picker">
                <Ionicons name="close" size={23} color="#64748B" />
              </Pressable>
            </View>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={picker === 'phone' ? 'Search country or code' : 'Search countries'}
              placeholderTextColor="#94A3B8"
              style={styles.searchInput}
              autoCorrect={false}
              autoCapitalize="none"
            />
            <FlatList
              style={styles.countryList}
              data={filteredCountries}
              keyExtractor={(item) => `${item.name}-${item.dialCode}`}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={16}
              renderItem={({ item }) => {
                const selected = picker === 'phone'
                  ? phoneCountry.name === item.name
                  : country.name === item.name;
                return (
                  <Pressable style={styles.countryOption} onPress={() => selectCountry(item)}>
                    <Text style={styles.countryOptionName}>{item.name}</Text>
                    <Text style={styles.countryOptionCode}>{item.dialCode}</Text>
                    {selected ? <Ionicons name="checkmark" size={18} color="#4B5563" /> : null}
                  </Pressable>
                );
              }}
              ListEmptyComponent={<Text style={styles.noCountryResults}>No matching country found.</Text>}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  label: {
    marginBottom: 6,
    color: '#2F4655',
    fontSize: 12,
    fontWeight: '700',
  },
  selector: {
    minHeight: 47,
    marginBottom: 13,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: '#DEE6E8',
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
  },
  selectorText: {
    flex: 1,
    color: '#1F2937',
    fontSize: 14,
  },
  phoneInput: {
    minHeight: 47,
    marginBottom: 5,
    borderWidth: 1,
    borderColor: '#DEE6E8',
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  dialCodeSelector: {
    minHeight: 45,
    paddingHorizontal: 13,
    borderRightWidth: 1,
    borderRightColor: '#DEE6E8',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  dialCodeText: {
    color: '#1F2937',
    fontSize: 14,
    fontWeight: '700',
  },
  phoneNumberInput: {
    flex: 1,
    minHeight: 45,
    paddingHorizontal: 12,
    color: '#1F2937',
    backgroundColor: 'transparent',
    fontSize: 14,
  },
  helper: {
    marginTop: 1,
    marginBottom: 13,
    color: '#64748B',
    fontSize: 12,
    lineHeight: 18,
  },
  modalBackdrop: {
    flex: 1,
    padding: 20,
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
  },
  pickerCard: {
    width: '100%',
    maxWidth: 480,
    height: '80%',
    maxHeight: '80%',
    padding: 18,
    alignSelf: 'center',
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    boxShadow: '0px 12px 32px rgba(15, 23, 42, 0.18)',
  },
  countryList: {
    flex: 1,
  },
  pickerHeader: {
    marginBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pickerTitle: {
    color: '#1F2937',
    fontSize: 18,
    fontWeight: '800',
  },
  pickerSubtitle: {
    marginTop: 3,
    color: '#64748B',
    fontSize: 12,
  },
  searchInput: {
    minHeight: 44,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#DEE6E8',
    borderRadius: 10,
    color: '#1F2937',
    fontSize: 14,
  },
  countryOption: {
    minHeight: 46,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E8EDEF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  countryOptionName: {
    flex: 1,
    color: '#334155',
    fontSize: 14,
  },
  countryOptionCode: {
    color: '#64748B',
    fontSize: 13,
    fontWeight: '700',
  },
  noCountryResults: {
    paddingVertical: 20,
    color: '#64748B',
    textAlign: 'center',
    fontSize: 13,
  },
});
