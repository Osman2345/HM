import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { WalletSummaryRow, WithdrawalProvider } from '@/types/database';
import { buildBackendUrl } from '@/lib/backend';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/auth.store';

type DialogMode = 'method' | 'withdrawal' | null;

const formatMoney = (value: number) => `Le ${Number(value || 0).toLocaleString('en-SL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const providerName = (provider: WithdrawalProvider) => provider === 'orange_money' ? 'Orange Money' : 'AfriMoney';
const normalizePhoneNumber = (value: string) => {
  let digits = value.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.length === 9 && digits.startsWith('0')) digits = `232${digits.slice(1)}`;
  else if (!digits.startsWith('232') && digits.length >= 8 && digits.length <= 10) digits = `232${digits}`;
  return `+${digits}`;
};

export default function WalletControls() {
  const role = useAuthStore((state) => state.role);
  const [wallet, setWallet] = useState<WalletSummaryRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogMode>(null);
  const [provider, setProvider] = useState<WithdrawalProvider>('orange_money');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');

  const loadWallet = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        setError('Sign in again to view your balance.');
        setLoading(false);
        return null;
      }
      const response = await fetch(buildBackendUrl('/api/wallet/summary'), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const payload = await response.json() as {
        ok?: boolean;
        wallet?: WalletSummaryRow;
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.wallet) {
        throw new Error(payload.error || 'Unable to load your balance.');
      }
      const current = payload.wallet;
      setWallet(current);
      if (current.provider) setProvider(current.provider);
      if (current.phone_number) setPhone(current.phone_number);
      setLoading(false);
      return current;
    } catch (caughtError) {
      const { data, error: walletError } = await supabase.rpc('get_my_wallet_summary');
      if (!walletError && data?.[0]) {
        const rpcWallet = data[0] as WalletSummaryRow;
        const earned = Number(rpcWallet.earned_balance || 0);
        const withdrawn = Number(rpcWallet.withdrawn_total || 0);
        const rpcAvailable = Number(rpcWallet.available_balance || 0);
        const available = role === 'admin'
          ? Math.max(0, earned - withdrawn)
          : withdrawn === 0
            ? Math.max(0, earned)
            : Math.max(0, rpcAvailable);
        const current: WalletSummaryRow = {
          ...rpcWallet,
          earned_balance: earned,
          available_balance: available,
          withdrawn_total: withdrawn,
        };
        setWallet(current);
        if (current.provider) setProvider(current.provider);
        if (current.phone_number) setPhone(current.phone_number);
        setError(null);
        setLoading(false);
        return current;
      }
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load your balance.');
      setLoading(false);
      return null;
    }
  }, [role]);

  useFocusEffect(useCallback(() => {
    void loadWallet();
  }, [loadWallet]));

  useEffect(() => {
    const interval = setInterval(() => {
      void loadWallet();
    }, 5000);
    return () => clearInterval(interval);
  }, [loadWallet]);

  const saveMethod = async () => {
    const normalizedPhone = normalizePhoneNumber(phone);
    if (!normalizedPhone || normalizedPhone.length < 9 || normalizedPhone.length > 16) {
      setError('Enter the mobile money number for withdrawals.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const { error: saveError } = await supabase.rpc('save_withdrawal_method', {
      p_provider: provider,
      p_phone_number: normalizedPhone,
    });
    if (saveError) {
      setError(saveError.message);
    } else {
      setDialog(null);
      setNotice('Withdrawal method saved.');
      await loadWallet();
    }
    setBusy(false);
  };

  const requestWithdrawal = async () => {
    const rawValue = Number(amount);
    const value = Number.isFinite(rawValue) ? Math.round(rawValue * 100) / 100 : 0;
    if (!Number.isFinite(rawValue) || rawValue !== value || value <= 0) {
      setError('Enter a withdrawal amount greater than zero.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error('Sign in again before withdrawing.');
      const response = await fetch(buildBackendUrl('/api/withdrawals/execute'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ amount: value }),
      });
      const responseText = await response.text();
      let payload: { ok?: boolean; status?: string; error?: string } = {};
      try {
        payload = responseText ? JSON.parse(responseText) as typeof payload : {};
      } catch {
        throw new Error(
          response.status === 404
            ? 'The withdrawal endpoint is not available on the current backend. Deploy the latest server and try again.'
            : 'The withdrawal server returned an invalid response.',
        );
      }
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Unable to withdraw.');
      }
      setDialog(null);
      setAmount('');
      setNotice(
        payload.status === 'paid'
          ? `Withdrawal of ${formatMoney(value)} sent successfully.`
          : `Withdrawal of ${formatMoney(value)} submitted successfully and is processing.`,
      );
      setWallet((current) => current ? {
        ...current,
        available_balance: Math.max(0, Number(current.available_balance) - value),
        withdrawn_total: Number(current.withdrawn_total) + value,
      } : current);
      await loadWallet();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to withdraw.');
    } finally {
      setBusy(false);
    }
  };

  const openMethodDialog = () => {
    setError(null);
    setNotice(null);
    setDialog('method');
  };

  const openWithdrawalDialog = async () => {
    setError(null);
    setNotice(null);
    const current = await loadWallet();
    setAmount(Number(current?.available_balance ?? 0) > 0 ? String(current?.available_balance ?? '') : '');
    setDialog('withdrawal');
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.walletIcon}><Ionicons name="wallet-outline" size={20} color="#4B5563" /></View>
        <View style={styles.walletHeading}>
          <Text style={styles.eyebrow}>AVAILABLE BALANCE</Text>
          {loading ? <ActivityIndicator size="small" color="#4B5563" /> : <Text style={styles.balance}>{formatMoney(wallet?.available_balance ?? 0)}</Text>}
        </View>
        <TouchableOpacity accessibilityRole="button" style={styles.refreshButton} onPress={() => void loadWallet()} disabled={loading}>
          <Ionicons name="refresh-outline" size={17} color="#4B5563" />
        </TouchableOpacity>
      </View>

      <View style={styles.summaryRow}>
        <Text style={styles.summaryText}>Earned {formatMoney(wallet?.earned_balance ?? 0)}</Text>
        <Text style={styles.summaryText}>Withdrawn {formatMoney(wallet?.withdrawn_total ?? 0)}</Text>
      </View>
      <View style={styles.methodRow}>
        <Ionicons name="phone-portrait-outline" size={15} color="#64748B" />
        <Text style={styles.methodText} numberOfLines={1}>
          {wallet?.provider && wallet.phone_number
            ? `${providerName(wallet.provider)} · ${wallet.phone_number}`
            : 'No withdrawal method added'}
        </Text>
      </View>

      <View style={styles.actions}>
        <TouchableOpacity accessibilityRole="button" style={styles.methodButton} onPress={openMethodDialog}>
          <Ionicons name="add-circle-outline" size={16} color="#4B5563" />
          <Text style={styles.methodButtonText}>{wallet?.provider ? 'Update withdrawal method' : 'Add withdrawal method'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.withdrawButton, (!wallet?.provider || Number(wallet.available_balance) <= 0) && styles.buttonDisabled]}
          onPress={openWithdrawalDialog}
          disabled={!wallet?.provider || Number(wallet.available_balance) <= 0 || busy}
        >
          <Ionicons name="arrow-up-circle-outline" size={16} color="#FFFFFF" />
          <Text style={styles.withdrawButtonText}>Withdraw</Text>
        </TouchableOpacity>
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      <Text style={styles.helper}>Transfers are submitted directly to your saved mobile-money account.</Text>

      <Modal visible={dialog !== null} transparent animationType="fade" onRequestClose={() => {
        if (!busy) setDialog(null);
      }}>
        <View style={styles.modalBackdrop}>
          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
            <View style={styles.modalCard}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>{dialog === 'method' ? 'Withdrawal method' : 'Withdraw money'}</Text>
                <TouchableOpacity accessibilityRole="button" onPress={() => !busy && setDialog(null)} disabled={busy}>
                  <Ionicons name="close" size={22} color="#64748B" />
                </TouchableOpacity>
              </View>
              {dialog === 'method' ? (
                <>
                  <Text style={styles.label}>Mobile money provider</Text>
                  <View style={styles.providerOptions}>
                    {(['orange_money', 'afri_money'] as const).map((item) => (
                      <TouchableOpacity
                        key={item}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: provider === item }}
                        style={[styles.providerOption, provider === item && styles.providerSelected]}
                        onPress={() => setProvider(item)}
                        disabled={busy}
                      >
                        <Text style={[styles.providerText, provider === item && styles.providerTextSelected]}>{providerName(item)}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={styles.label}>Mobile money number</Text>
                  <TextInput
                    value={phone}
                    onChangeText={setPhone}
                    keyboardType="phone-pad"
                    placeholder="e.g. +232 76 123456"
                    accessibilityLabel="Mobile money withdrawal number"
                    style={styles.input}
                    editable={!busy}
                  />
                  <Text style={styles.modalHint}>Only you and administrators can view this saved method.</Text>
                </>
              ) : (
                <>
                  <Text style={styles.label}>Amount in Sierra Leonean leones (SLE)</Text>
                  <TextInput
                    value={amount}
                    onChangeText={setAmount}
                    keyboardType="decimal-pad"
                    accessibilityLabel="Withdrawal amount in leones"
                    style={styles.input}
                    editable={!busy}
                  />
                  <Text style={styles.modalHint}>Available: {formatMoney(wallet?.available_balance ?? 0)} · Sending to {providerName(wallet?.provider ?? provider)} {wallet?.phone_number ?? phone}</Text>
                </>
              )}
              {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
              <TouchableOpacity
                accessibilityRole="button"
                disabled={busy}
                style={[styles.modalPrimary, busy && styles.buttonDisabled]}
                onPress={() => void (dialog === 'method' ? saveMethod() : requestWithdrawal())}
              >
                {busy ? <ActivityIndicator color="#FFFFFF" /> : null}
                <Text style={styles.withdrawButtonText}>{busy ? 'Processing…' : dialog === 'method' ? 'Save method' : 'Withdraw now'}</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12, borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 9, backgroundColor: '#FFFFFF' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  walletIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#F3F4F6' },
  walletHeading: { flex: 1, gap: 3 },
  eyebrow: { color: '#64748B', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  balance: { color: '#1F2937', fontSize: 22, fontWeight: '900' },
  refreshButton: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 7 },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  summaryText: { color: '#64748B', fontSize: 11, fontWeight: '600' },
  methodRow: { minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: 7 },
  methodText: { flex: 1, color: '#64748B', fontSize: 11 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  methodButton: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 6 },
  methodButtonText: { color: '#4B5563', fontSize: 11, fontWeight: '800' },
  withdrawButton: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 6, backgroundColor: '#4B5563' },
  withdrawButtonText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  buttonDisabled: { opacity: 0.55 },
  helper: { color: '#9CA3AF', fontSize: 10, lineHeight: 15 },
  error: { color: '#B42318', fontSize: 11 },
  notice: { color: '#027A48', fontSize: 11, fontWeight: '700' },
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: 18, backgroundColor: 'rgba(17, 35, 44, 0.48)' },
  modalScroll: { flexGrow: 1, justifyContent: 'center' },
  modalCard: { width: '100%', maxWidth: 480, alignSelf: 'center', gap: 11, padding: 18, borderRadius: 10, backgroundColor: '#FFFFFF' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  modalTitle: { color: '#1F2937', fontSize: 17, fontWeight: '800' },
  label: { color: '#344054', fontSize: 11, fontWeight: '700' },
  providerOptions: { flexDirection: 'row', gap: 8 },
  providerOption: { minHeight: 40, flex: 1, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 6 },
  providerSelected: { borderColor: '#4B5563', backgroundColor: '#F3F4F6' },
  providerText: { color: '#64748B', fontSize: 11, fontWeight: '700' },
  providerTextSelected: { color: '#4B5563' },
  input: { minHeight: 42, paddingHorizontal: 10, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, color: '#1F2937', fontSize: 13 },
  modalHint: { color: '#64748B', fontSize: 10, lineHeight: 15 },
  modalPrimary: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, marginTop: 6, borderRadius: 6, backgroundColor: '#4B5563' },
});