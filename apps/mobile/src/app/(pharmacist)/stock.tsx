import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { APP_ENVIRONMENT } from '@/services/api';
import { ApiError, apiRequest } from '@/services/api-client';
import { listStock, saveStock } from '@/services/catalog';
import { availabilityLabels, parseStockUpdate, productLabel, type Availability, type StockProduct, type CatalogPage } from '@/services/catalog-contract';

type Membership = { id: string; role: 'OWNER' | 'PHARMACIST'; pharmacy: { id: string; name: string; approvalStatus: string } };
const options: { value: Availability; label: string }[] = [
  { value: 'AVAILABLE', label: 'متاح' }, { value: 'OUT_OF_STOCK', label: 'غير متاح' }, { value: 'UNKNOWN', label: 'غير مؤكد' },
];
function StockCard({ item, disabled, save }: { item: StockProduct; disabled: boolean; save: (item: StockProduct, availability: Availability, quantity: string) => void }) {
  const [availability, setAvailability] = useState<Availability>(!item.stale && options.some(option => option.value === item.availability) ? item.availability : 'UNKNOWN');
  const [quantity, setQuantity] = useState(item.stale || item.availability === 'UNKNOWN' ? '' : item.quantity?.toString() ?? '');
  return <ShafaqCard variant="elevated" style={styles.card}>
    <ThemedText style={styles.heading}>{productLabel(item)}</ThemedText>
    <ThemedText style={styles.body}>{item.stale ? availabilityLabels.UNKNOWN : availabilityLabels[item.availability] ?? availabilityLabels.UNKNOWN}</ThemedText>
    <ThemedText style={styles.body}>{item.updatedAt ? `آخر إفادة ${new Date(item.updatedAt).toLocaleString('ar')}` : 'لم تسجل إفادة بعد'}</ThemedText>
    <View style={styles.options}>{options.map(option => <Pressable key={option.value} disabled={disabled} accessibilityRole="radio" accessibilityState={{ checked: option.value === availability }}
      onPress={() => { setAvailability(option.value); setQuantity(option.value === 'OUT_OF_STOCK' ? '0' : ''); }}
      style={[styles.option, availability === option.value && styles.selected]}><ThemedText style={styles.body}>{option.label}</ThemedText></Pressable>)}</View>
    <TextInput accessibilityLabel={`الكمية ${item.tradeName}`} value={quantity} onChangeText={setQuantity} placeholder="الكمية اختيارية" keyboardType="number-pad" maxLength={10} editable={!disabled && availability === 'AVAILABLE'} style={styles.input} textAlign="right"/>
    <PrimaryButton title="حفظ إفادة التوفر" disabled={disabled} onPress={() => save(item, availability, quantity)}/>
  </ShafaqCard>;
}
export default function PharmacyStockScreen() {
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [pharmacy, setPharmacy] = useState<Membership['pharmacy']>();
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState<CatalogPage<StockProduct>>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const busy = useRef(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (id: string, q = '', pageNumber = 1, message = '') => {
    const current = ++generation.current;
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setPage(undefined); setActiveQuery(q); setError(''); setNotice(message);
    try {
      const data = await listStock(id, q, pageNumber, controller.signal);
      if (current === generation.current) setPage(data);
    } catch {
      if (current === generation.current && !controller.signal.aborted) setError('تعذر تحميل كتالوج الصيدلية تحققي من الاتصال والصلاحيات');
    } finally { if (current === generation.current) setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => {
    if (APP_ENVIRONMENT !== 'test') return;
    const current = ++generation.current;
    setMemberships([]); setPharmacy(undefined); setPage(undefined); setQuery(''); setError(''); setNotice(''); setLoading(true);
    void apiRequest<{ success: boolean; data: Membership[] }>('/pharmacies/my-memberships').then(result => {
      if (current !== generation.current) return;
      if (!result.success) throw new Error('Membership unavailable');
      setMemberships(result.data.filter(member => member.pharmacy.approvalStatus === 'APPROVED'));
    }).catch(() => { if (current === generation.current) setError('تعذر تحميل الصيدليات التي يمكنك إدارتها'); }).finally(() => { if (current === generation.current) setLoading(false); });
    return () => { generation.current++; request.current?.abort(); };
  }, []));
  const choosePharmacy = (selected: Membership['pharmacy']) => {
    if (busy.current) return;
    setPharmacy(selected); setQuery(''); void load(selected.id);
  };
  const update = async (item: StockProduct, availability: Availability, rawQuantity: string) => {
    if (!pharmacy || busy.current || loading || !page) return;
    let body: ReturnType<typeof parseStockUpdate>;
    try { body = parseStockUpdate(availability, rawQuantity, item.version); }
    catch { setError('تحققي من الكمية والحالة المدخلة يجب أن تكون الكمية عدداً صحيحاً غير سالب ومتوافقة مع حالة التوفر'); return; }
    busy.current = true; setSaving(true); setError(''); setNotice('');
    const id = pharmacy.id;
    const requestGeneration = generation.current;
    try {
      await saveStock(id, item.id, body);
      if (requestGeneration === generation.current) await load(id, activeQuery, page.page, 'تم حفظ إفادة التوفر');
    } catch (cause) {
      if (requestGeneration === generation.current) {
        await load(id, activeQuery, page.page, cause instanceof ApiError && cause.status === 409
          ? 'تغير المخزون منذ تحميله عرضنا آخر بيانات متاحة راجعيها قبل الحفظ مجدداً'
          : 'لم نتأكد من حفظ الإفادة تحققنا من الحالة الحالية قبل إعادة المحاولة');
      }
    } finally { busy.current = false; setSaving(false); }
  };
  if (APP_ENVIRONMENT !== 'test') return <ThemedView style={styles.container}><SafeAreaView style={styles.content}><ThemedText style={styles.title}>مخزون الصيدلية</ThemedText><ThemedText style={styles.body}>المخزون التجريبي غير متاح خارج بيئة الاختبار بانتظار اعتماد الكتالوج الرسمي</ThemedText></SafeAreaView></ThemedView>;
  return <ThemedView style={styles.container}><SafeAreaView style={styles.container}><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <ThemedText style={styles.title}>مخزون الصيدلية</ThemedText>
    {APP_ENVIRONMENT === 'test' && <ThemedText style={styles.body}>بيئة اختبار بمنتجات وكميات اصطناعية فقط</ThemedText>}
    <ThemedText style={styles.body}>إفادات توفر المنتجات المعتمدة فقط وليست حجوزات أو ضماناً للصرف</ThemedText>
    {!!error && <ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText>}
    {!!notice && <ThemedText accessibilityRole="alert" style={styles.body}>{notice}</ThemedText>}
    {!loading && !error && memberships.length === 0 && <ThemedText style={styles.body}>لا توجد صيدلية معتمدة ضمن عضوياتك</ThemedText>}
    {memberships.map(member => <Pressable accessibilityRole="button" key={member.id} disabled={saving} onPress={() => choosePharmacy(member.pharmacy)} style={[styles.option, pharmacy?.id === member.pharmacy.id && styles.selected]}><ThemedText style={styles.body}>{member.pharmacy.name}</ThemedText></Pressable>)}
    {pharmacy && <>
      <ThemedText style={styles.heading}>{pharmacy.name}</ThemedText>
      <TextInput accessibilityLabel="بحث المخزون" placeholder="اسم المنتج أو الباركود" value={query} onChangeText={setQuery} editable={!saving} maxLength={160} style={styles.input} textAlign="right" returnKeyType="search" onSubmitEditing={() => { if (!saving) void load(pharmacy.id, query); }}/>
      <PrimaryButton title="بحث وتحديث المخزون" disabled={saving} onPress={() => void load(pharmacy.id, query)}/>
      {loading && <ThemedText style={styles.body}>جارٍ تحميل الإفادات…</ThemedText>}
      {page && !page.items.length && <ThemedText style={styles.body}>لا توجد منتجات معتمدة مطابقة</ThemedText>}
      {page?.items.map(item => <StockCard key={`${pharmacy.id}:${item.id}:${item.version}`} item={item} disabled={saving || loading} save={(product, availability, quantity) => void update(product, availability, quantity)}/>)}
      {page && page.page > 1 && <PrimaryButton title="الصفحة السابقة" disabled={saving || loading} onPress={() => void load(pharmacy.id, activeQuery, page.page - 1)}/>}
      {page && page.page * page.limit < page.total && <PrimaryButton title="الصفحة التالية" disabled={saving || loading} onPress={() => void load(pharmacy.id, activeQuery, page.page + 1)}/>}
    </>}
  </ScrollView></SafeAreaView></ThemedView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F1FBFD' },
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: '800', color: '#16485C', textAlign: 'right' },
  heading: { fontSize: 17, fontWeight: '700', color: '#16485C', textAlign: 'right' },
  body: { color: '#527F8C', fontSize: 14, textAlign: 'right' },
  error: { color: '#B91C1C', textAlign: 'right' },
  input: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#BDE8EF', borderRadius: 12, color: '#16485C', padding: 12 },
  options: { flexDirection: 'row-reverse', gap: 6, flexWrap: 'wrap' },
  option: { padding: 10, borderRadius: 12, borderWidth: 1, borderColor: '#BDE8EF', backgroundColor: '#FFFFFF' },
  selected: { borderColor: '#19A9CC', backgroundColor: '#D7F3F7' },
  card: { gap: 10 },
});
