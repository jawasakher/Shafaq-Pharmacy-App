import { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { assignConsultation, consultationStatusLabels, listEligiblePharmacists, listPharmacyConsultations, type ConsultationSummary } from '@/services/consultations';

export default function PharmacistConsultationsScreen() {
  const [consultations, setConsultations] = useState<ConsultationSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<{id: string; name: string | null}[]>([]);
  const [loading, setLoading] = useState(true);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const candidateRequest = useRef<AbortController | null>(null);
  const active = useRef(false);
  const assigning = useRef(false);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController(); active.current = true;
    setLoading(true); setError(''); setConsultations([]); setSelected(null); setCandidates([]);
    listPharmacyConsultations(controller.signal).then(result => {
      if (!controller.signal.aborted) setConsultations(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('تعذر تحميل الاستشارات تحقق من الاتصال وصلاحيات الحساب');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { active.current = false; controller.abort(); candidateRequest.current?.abort(); setConsultations([]); setCandidates([]); setSelected(null); };
  }, [version]));
  const select = async (item: ConsultationSummary) => {
    if (busy) return;
    if (item.canRead) { router.push({ pathname: '/consultation-chat', params: { id: item.id } }); return; }
    if (!item.assignmentMode || item.status !== 'REQUESTED') return;
    candidateRequest.current?.abort(); setSelected(item.id); setCandidates([]); setError('');
    if (item.assignmentMode !== 'OWNER') { setCandidateLoading(false); return; }
    const controller = new AbortController(); candidateRequest.current = controller; setCandidateLoading(true);
    try { const result = await listEligiblePharmacists(item.id, controller.signal); if (!controller.signal.aborted) setCandidates(result); }
    catch { if (!controller.signal.aborted) setError('تعذر تحميل الصيادلة المؤهلين'); }
    finally { if (!controller.signal.aborted) setCandidateLoading(false); }
  };
  const assign = async (item: ConsultationSummary, target?: string) => {
    if (assigning.current) return;
    assigning.current = true; setBusy(true); setError('');
    try {
      await assignConsultation(item.id, target);
      if (!active.current) return;
      setSelected(null); setCandidates([]);
      if (item.assignmentMode === 'SELF') router.push({ pathname: '/consultation-chat', params: { id: item.id } });
      else setVersion(value => value + 1);
    } catch { if (active.current) setError('تعذر تعيين الاستشارة ربما سبق تعيينها حدّث القائمة وحاول مجدداً'); }
    finally { assigning.current = false; if (active.current) setBusy(false); }
  };
  const selectedItem = consultations.find(item => item.id === selected);
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => setVersion(v => v + 1)} />}>
          <ThemedText style={styles.title}>استشارات العملاء</ThemedText>
          <ThemedText style={styles.subtitle}>تابع الاستشارات المعينة أو اختر طلباً جديداً من قائمة الانتظار</ThemedText>
          <View style={styles.card}><ThemedText style={styles.subtitle}>الاستشارات النشطة: {consultations.filter(c => !['COMPLETED', 'CANCELLED', 'EXPIRED'].includes(c.status)).length}</ThemedText></View>
          {error ? <ThemedText style={styles.error} accessibilityRole="alert">{error}</ThemedText> : null}
          {loading ? <ThemedText style={styles.subtitle}>جارٍ تحميل الاستشارات</ThemedText> : !consultations.length && !error ? <ThemedText style={styles.subtitle}>لا توجد استشارات متاحة</ThemedText> : null}
          {consultations.map(item => <Pressable key={item.id} style={[styles.card, selected === item.id && styles.selected]} onPress={() => void select(item)} disabled={busy || (!item.canRead && !item.assignmentMode)}>
            <ThemedText style={styles.itemTitle}>{consultationStatusLabels[item.status]}</ThemedText>
            <ThemedText style={styles.subtitle}>{item.pharmacy?.name || 'طلب استشارة غير معين'} · {new Date(item.createdAt).toLocaleDateString('ar')}</ThemedText>
            {item.canRead && <ThemedText style={styles.link}>فتح الاستشارة ←</ThemedText>}
            {item.assignmentMode && <ThemedText style={styles.link}>{item.assignmentMode === 'SELF' ? 'استلام الطلب' : 'تعيين صيدلي'}</ThemedText>}
            {!item.canRead && !item.assignmentMode && item.pharmacist?.name && <ThemedText style={styles.subtitle}>الصيدلي المعين: {item.pharmacist.name}</ThemedText>}
          </Pressable>)}
          {selectedItem?.assignmentMode && <View style={styles.card}>
            <ThemedText style={styles.itemTitle}>تعيين الاستشارة</ThemedText>
            <ThemedText style={styles.subtitle}>لا يظهر محتوى الاستشارة إلا للصيدلي المعين والعميل</ThemedText>
            {selectedItem.assignmentMode === 'SELF' ? <Pressable style={styles.button} disabled={busy} onPress={() => void assign(selectedItem)}><ThemedText style={styles.buttonText}>{busy ? 'جارٍ التعيين' : 'تعيين الاستشارة لي'}</ThemedText></Pressable> : candidateLoading ? <ThemedText style={styles.subtitle}>جارٍ تحميل الصيادلة</ThemedText> : candidates.length ? candidates.map((candidate, index) => <Pressable key={candidate.id} style={styles.button} disabled={busy} onPress={() => void assign(selectedItem, candidate.id)}><ThemedText style={styles.buttonText}>{candidate.name || `صيدلي معتمد ${index + 1}`}</ThemedText></Pressable>) : <ThemedText style={styles.subtitle}>لا يوجد صيدلي مؤهل متاح</ThemedText>}
          </View>}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F1FBFD' }, safeArea: { flex: 1 }, content: { padding: 20, gap: 12 },
  title: { color: '#5F929C', fontWeight: '800', textAlign: 'right', fontSize: 24 },
  subtitle: { color: '#628B94', textAlign: 'right', fontSize: 14, lineHeight: 23 },
  card: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D7F3F7', borderRadius: 20, padding: 16, gap: 8 },
  selected: { borderColor: '#45B8CC', backgroundColor: '#E1F7FA' }, itemTitle: { color: '#487982', fontWeight: '800', textAlign: 'right', fontSize: 17 },
  error: { color: '#A94040', textAlign: 'right' }, link: { fontWeight: '700', color: '#399DAE', textAlign: 'right' },
  button: { backgroundColor: '#45B8CC', borderRadius: 12, alignItems: 'center', padding: 12 }, buttonText: { color: '#FFFFFF', fontWeight: '800' },
});
