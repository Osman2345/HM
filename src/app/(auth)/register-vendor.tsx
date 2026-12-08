import { Ionicons } from '@expo/vector-icons';
import { Link, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import CountryPhoneFields from '@/components/auth/CountryPhoneFields';
import MobileAuthHeader from '@/components/auth/MobileAuthHeader';
import { buildBackendUrl } from '@/lib/backend';
import { validatePasswordStrength } from '@/lib/password-policy';
import { type PhoneCountry } from '@/lib/phone-countries';
import { useAuthStore } from '@/store/auth.store';

const vendorTermsVersion = 'sl-stay-vendor-terms-2026-12';
const paymentPolicyVersion = 'sl-stay-payment-policy-2026-11';

export default function RegisterVendorScreen() {
  const router = useRouter();
  const signUp = useAuthStore((state) => state.signUp);
  const [businessName, setBusinessName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState<PhoneCountry>({ name: 'Sierra Leone', dialCode: '+232' });
  const [phoneCountry, setPhoneCountry] = useState<PhoneCountry>({ name: 'Sierra Leone', dialCode: '+232' });
  const [phoneNumber, setPhoneNumber] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [hasViewedTermsDoc, setHasViewedTermsDoc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);

    if (
      !businessName.trim()
      || !fullName.trim()
      || !email.trim()
      || !phoneNumber
      || !postalCode.trim()
      || !password
      || !confirmPassword
    ) {
      setError('Please complete all fields.');
      return;
    }
    const fullPhoneNumber = `${phoneCountry.dialCode}${phoneNumber}`;
    if (!/^\+[1-9]\d{7,14}$/.test(fullPhoneNumber)) {
      setError('Enter a valid phone number with 8 to 15 digits, including the country calling code.');
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 -]{0,19}$/.test(postalCode.trim())) {
      setError('Enter a valid postal or ZIP code using up to 20 letters, numbers, spaces, or hyphens.');
      return;
    }
    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      setError(`Your password is not strong enough. ${passwordError}`);
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    if (!acceptedTerms || !hasViewedTermsDoc) {
      setError('Read the Terms and Policies and confirm your agreement before continuing.');
      return;
    }

    setBusy(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const verification = await signUp(normalizedEmail, password, fullName.trim(), 'vendor', {
        businessName: businessName.trim(),
        phone: fullPhoneNumber,
        country: country.name,
        postalCode: postalCode.trim(),
        termsVersion: vendorTermsVersion,
        paymentPolicyVersion,
      });

      router.replace({
        pathname: '/(auth)/verify-email',
        params: {
          email: normalizedEmail,
          userId: verification.userId,
          otpLength: String(verification.otpLength),
          expiresInSeconds: String(verification.expiresInSeconds),
          vendor: 'true',
        },
      });
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to register your vendor account');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <MobileAuthHeader />
      <ScrollView
        contentContainerStyle={[styles.container, styles.webContainer]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandMark}><Ionicons name="bed" size={22} color="#FFFFFF" /></View>
        <Text style={styles.eyebrow}>SL STAY PARTNERS</Text>
        <Text style={styles.title}>Create your vendor account</Text>

        <Text style={styles.label}>Business name</Text>
        <TextInput
          value={businessName}
          onChangeText={setBusinessName}
          placeholder="e.g. Ocean View Guest House"
          placeholderTextColor="#94A3B8"
          style={styles.input}
          autoCapitalize="words"
        />
        <Text style={styles.label}>Primary contact name</Text>
        <TextInput
          value={fullName}
          onChangeText={setFullName}
          placeholder="Your full name"
          placeholderTextColor="#94A3B8"
          style={styles.input}
          autoCapitalize="words"
        />
        <CountryPhoneFields
          country={country}
          phoneCountry={phoneCountry}
          phoneNumber={phoneNumber}
          onCountryChange={setCountry}
          onPhoneCountryChange={setPhoneCountry}
          onPhoneNumberChange={setPhoneNumber}
        />
        <Text style={styles.label}>Postal / ZIP code</Text>
        <TextInput
          value={postalCode}
          onChangeText={setPostalCode}
          placeholder="Postal or ZIP code"
          placeholderTextColor="#94A3B8"
          style={styles.input}
          autoCapitalize="characters"
          maxLength={20}
        />
        <Text style={styles.label}>Business email</Text>
        <TextInput
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          placeholder="you@yourbusiness.com"
          placeholderTextColor="#94A3B8"
          style={styles.input}
        />
        <Text style={styles.label}>Password</Text>
        <TextInput
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
          placeholder="At least 8 characters, including a symbol"
          placeholderTextColor="#94A3B8"
          style={styles.input}
        />
        <Text style={styles.label}>Confirm password</Text>
        <TextInput
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          secureTextEntry
          autoComplete="new-password"
          placeholder="Re-enter your password"
          placeholderTextColor="#94A3B8"
          style={styles.input}
        />
        <Text style={styles.passwordHint}>Use uppercase and lowercase letters, a number, and a symbol.</Text>

        <a
          href={buildBackendUrl('/docs/vendor-terms-and-policies.pdf')}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => setHasViewedTermsDoc(true)}
          style={{ color: '#4B5563', fontWeight: 800, marginTop: 14, marginBottom: 8 }}
        >
          Terms and Policies
        </a>

        <TouchableOpacity
          style={[styles.agreementRow, !hasViewedTermsDoc && styles.agreementDisabled]}
          onPress={() => hasViewedTermsDoc && setAcceptedTerms((current) => !current)}
          disabled={!hasViewedTermsDoc}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: acceptedTerms, disabled: !hasViewedTermsDoc }}
          accessibilityLabel="I have read and agree to the SL Stay Terms and Policies"
        >
          <View style={[styles.checkbox, acceptedTerms ? styles.checkboxSelected : null]}>
            {acceptedTerms ? <Ionicons name="checkmark" size={15} color="#FFFFFF" /> : null}
          </View>
          <Text style={styles.agreementText}>I have read and agree to the SL Stay Terms and Policies, and confirm that my business information is accurate.</Text>
        </TouchableOpacity>

        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.primaryButton, busy ? styles.disabledButton : null]}
          onPress={() => void submit()}
          disabled={busy}
        >
          <Text style={styles.primaryButtonText}>{busy ? 'Creating account…' : 'Agree & continue'}</Text>
        </TouchableOpacity>

        <Link href="/login?audience=vendor" asChild>
          <TouchableOpacity style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Back to partner sign in</Text>
          </TouchableOpacity>
        </Link>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F5F7F8',
  },
  container: {
    flexGrow: 1,
    padding: 22,
    paddingBottom: 36,
    backgroundColor: '#F5F7F8',
  },
  webContainer: {
    width: '100%',
    maxWidth: 880,
    alignSelf: 'center',
    marginVertical: 28,
    borderWidth: 1,
    borderColor: '#E4EAEB',
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    boxShadow: '0px 8px 26px rgba(25, 56, 73, 0.08)',
  },
  brandMark: {
    width: 42,
    height: 42,
    borderRadius: 13,
    marginBottom: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#4B5563',
  },
  eyebrow: {
    color: '#4B5563',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  title: {
    marginTop: 7,
    color: '#1F2937',
    fontSize: 27,
    lineHeight: 33,
    fontWeight: '800',
  },
  label: {
    marginBottom: 6,
    color: '#2F4655',
    fontSize: 12,
    fontWeight: '700',
  },
  input: {
    minHeight: 47,
    marginBottom: 13,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: '#DEE6E8',
    borderRadius: 11,
    color: '#1F2937',
    backgroundColor: '#FFFFFF',
    fontSize: 14,
  },
  helper: {
    marginTop: 5,
    marginBottom: 10,
    color: '#64748B',
    fontSize: 12,
    lineHeight: 18,
  },
  passwordHint: {
    marginTop: -6,
    marginBottom: 12,
    color: '#64748B',
    fontSize: 12,
  },
  agreementRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  agreementDisabled: {
    opacity: 0.55,
  },
  checkbox: {
    width: 22,
    height: 22,
    marginTop: 1,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#91A4AD',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  checkboxSelected: {
    borderColor: '#4B5563',
    backgroundColor: '#4B5563',
  },
  agreementText: {
    flex: 1,
    color: '#374151',
    fontSize: 12,
    lineHeight: 18,
  },
  error: {
    marginTop: 10,
    color: '#B42318',
    fontSize: 12,
    lineHeight: 17,
  },
  primaryButton: {
    minHeight: 49,
    marginTop: 17,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#4B5563',
  },
  disabledButton: {
    opacity: 0.7,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  secondaryButton: {
    minHeight: 46,
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#D6E0E2',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  secondaryButtonText: {
    color: '#374151',
    fontSize: 13,
    fontWeight: '700',
  },
});
