import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { apiRequest } from '@/services/api-client';

type Transfer = { id: string; orderId: string; status: string; expiredAt: string | null };
type Queue = { id: string; orderId: string; status: string; order: { id: string; status: string; items: { id: string; medicineName: string; quantity: number }[] }; expiredAt?: string };
type Result<T> = { success: boolean; data: { items: T[] } };
const labels: Record<string, string> = { OFFERED: 'بانتظار القبول', ACTIVE: 'نشط', REJECTED: 'مرفوض', EXPIRED: 'انتهت المهلة', CANCELLED: 'ملغى', TRANSFERRED: 'تم التحويل', COMPLETED: 'مكتمل' };

export default function PharmacistTransfersScreen() {
  const [offers, setOffers] = useState<Queue[]>([]);
  const [reviewing, setReviewing] = useState<Queue[]>([]);
  const [history, setHistory] = useState<Transfer[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [incoming, active, past] = await Promise.all([
        apiRequest<Result<Queue>>('/pharmacy/assignments/offers'),
        apiRequest<Result<Queue>>('/pharmacy/assignments/reviewing'),
        apiRequest<Result<Transfer>>('/pharmacy/assignments/transfer-history'),
      ]);
      setOffers(incoming.data.items.filter(row => row.order.status === 'PHARMACY_REVIEWING' && row.expiredAt));
      setReviewing(active.data.items);
      setHistory(past.data.items);
    } catch { setOffers([]); setReviewing([]); setHistory([]); setError('تعذر تحميل بيانات التحويل'); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const action = async (path: string, message: string, transfer = false) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await apiRequest<{ status?: string }>(path, { method: 'POST', body: '{}' });
      setNotice(transfer && result.status === 'NO_PHARMACY_AVAILABLE' ? 'لا توجد صيدلية مؤهلة لاستلام الطلب' : message);
      await load();
    } catch { setError('تعذر تنفيذ العملية تحقّقي من حالة الطلب ثم أعيدي المحاولة'); }
    finally { pending.current = false; setBusy(false); }
  };
  return <ThemedView style={styles.container}>
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
        <ThemedText style={styles.title}>تحويلات الطلبات</ThemedText>
        <ThemedText style={styles.body}>نظام التحويل بين الصيدليات المؤهلة</ThemedText>
        {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}
        {!!notice && <ThemedText style={styles.notice}>{notice}</ThemedText>}
        <ThemedText style={styles.heading}>عروض التحويل الواردة</ThemedText>
        {!loading && !offers.length && <ThemedText style={styles.body}>لا توجد عروض تحويل حالياً</ThemedText>}
        {offers.map(offer => <ShafaqCard key={offer.id} variant="elevated" style={styles.card}>
          <ThemedText style={styles.heading}>طلب #{offer.orderId.slice(0,8)}</ThemedText>
          {offer.order.items.map(item => <ThemedText style={styles.body} key={item.id}>{item.medicineName} × {item.quantity}</ThemedText>)}
          {!!offer.expiredAt && <ThemedText style={styles.body}>تنتهي المهلة {new Date(offer.expiredAt).toLocaleString('ar-SY')}</ThemedText>}
          <PrimaryButton title="قبول التحويل" disabled={busy || loading} onPress={() => void action(`/pharmacy/assignments/${offer.id}/accept`, 'تم قبول التحويل')}/>
          <PrimaryButton title="رفض التحويل" disabled={busy || loading} onPress={() => void action(`/pharmacy/assignments/${offer.id}/reject`, 'تم رفض التحويل')}/>
        </ShafaqCard>)}
        <ThemedText style={styles.heading}>تحويل طلب قيد المراجعة</ThemedText>
        {reviewing.map(row => <ShafaqCard key={row.id} variant="elevated" style={styles.card}>
          <ThemedText style={styles.heading}>طلب #{row.orderId.slice(0,8)}</ThemedText>
          {row.order.items.map(item => <ThemedText style={styles.body} key={item.id}>{item.medicineName} × {item.quantity}</ThemedText>)}
          <PrimaryButton title="طلب التحويل" disabled={busy || loading} onPress={() => void action(`/orders/${row.orderId}/transfer`, 'تم تقديم عرض التحويل للصيدلية التالية', true)}/>
        </ShafaqCard>)}
        <ThemedText style={styles.heading}>سجل التحويلات</ThemedText>
        {!loading && !history.length && <ThemedText style={styles.body}>لا يوجد سجل بعد</ThemedText>}
        {history.map(row => <ShafaqCard key={row.id} variant="tinted" style={styles.card}>
          <ThemedText style={styles.body}>طلب #{row.orderId.slice(0,8)}</ThemedText>
          <ThemedText style={styles.heading}>{labels[row.status] ?? 'غير معروفة'}</ThemedText>
        </ShafaqCard>)}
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
  notice: { color: '#047857', textAlign: 'right' },
});
