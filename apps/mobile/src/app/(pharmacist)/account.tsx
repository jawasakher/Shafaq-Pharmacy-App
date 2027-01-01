import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { logout } from '@/lib/auth';
import { apiRequest } from '@/services/api-client';

type Membership = { id: string; role: 'OWNER' | 'PHARMACIST'; pharmacy: { id: string; name: string; approvalStatus: string; operationalStatus: 'OPEN' | 'CLOSED' } };
const approval: Record<string, string> = { APPROVED: 'معتمدة', PENDING_APPROVAL: 'بانتظار الاعتماد', REJECTED: 'غير معتمدة', SUSPENDED: 'موقوفة' };

export default function PharmacistAccountScreen() {
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest<{ success: boolean; data: Membership[] }>('/pharmacies/my-memberships');
      setMemberships(result.data);
    } catch { setMemberships([]); setError('تعذر تحميل بيانات الصيدليات'); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const change = async (member: Membership) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    const action = member.pharmacy.operationalStatus === 'OPEN' ? 'close' : 'open';
    try {
      await apiRequest(`/pharmacies/${member.pharmacy.id}/${action}`, { method: 'POST' });
      await load();
    } catch { setError('تعذر تغيير حالة الصيدلية تحقّقي من الحالة والصلاحيات'); }
    finally { pending.current = false; setBusy(false); }
  };
  return <ThemedView style={styles.container}>
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
        <ThemedText style={styles.title}>حساب الصيدلية</ThemedText>
        <ThemedText style={styles.body}>إدارة عضويتك وحالة الصيدليات</ThemedText>
        {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}
        {!loading && !error && !memberships.length && <ThemedText style={styles.body}>لا توجد عضويات نشطة</ThemedText>}
        {memberships.map(member => <ShafaqCard key={member.id} variant="elevated" style={styles.card}>
          <ThemedText style={styles.heading}>{member.pharmacy.name}</ThemedText>
          <ThemedText style={styles.body}>{member.role === 'OWNER' ? 'مالك الصيدلية' : 'صيدلي'} • {approval[member.pharmacy.approvalStatus] ?? 'غير معروفة'}</ThemedText>
          <ThemedText style={styles.body}>{member.pharmacy.operationalStatus === 'OPEN' ? 'مفتوحة لاستقبال الطلبات' : 'مغلقة أمام الطلبات الجديدة'}</ThemedText>
          {member.role === 'OWNER' && member.pharmacy.approvalStatus === 'APPROVED' && <PrimaryButton title={member.pharmacy.operationalStatus === 'OPEN' ? 'إيقاف استقبال الطلبات' : 'فتح الصيدلية لاستقبال الطلبات'} disabled={busy || loading || Boolean(error)} onPress={() => void change(member)}/>}
        </ShafaqCard>)}
        <PrimaryButton title="التحقق المهني وترخيص الصيدلية" onPress={()=>router.push('/(pharmacist)/professional-verification')}/>
        <PrimaryButton title="تسجيل الخروج" disabled={busy} onPress={async () => { await logout(); router.replace('/'); }}/>
      </ScrollView>
    </SafeAreaView>
  </ThemedView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F1FBFD' },
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: '800', color: '#16485C', textAlign: 'right' },
  heading: { fontSize: 17, fontWeight: '700', color: '#16485C', textAlign: 'right' },
  body: { color: '#527F8C', fontSize: 14, textAlign: 'right' },
  card: { gap: 10 },
  error: { color: '#B91C1C', textAlign: 'right' },
});
