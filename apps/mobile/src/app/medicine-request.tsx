import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { APP_ENVIRONMENT } from '@/services/api';
import { listCatalogProducts } from '@/services/catalog';
import { availabilityLabels, productLabel, selectedCatalogProduct, type CatalogProduct, type CatalogPage } from '@/services/catalog-contract';
import {
    Pressable,
    ScrollView,
    StyleSheet,
    TextInput,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { useOrderDraft } from '@/lib/order-draft';
import { ThemedView } from '@/components/themed-view';

export default function MedicineRequestScreen() {
    const [medicine, setMedicine] = useState('');
    const draft = useOrderDraft();
    const { medicines } = draft;
    const [results, setResults] = useState<CatalogPage<CatalogProduct> | null>(null);
    const [searchError, setSearchError] = useState('');
    const [searching, setSearching] = useState(false);
    const [query, setQuery] = useState('');
    const request = useRef<AbortController | null>(null);
    const generation = useRef(0);
    const locked = Boolean(draft.submission || draft.isRestoring || draft.restoreFailed);
    useEffect(() => () => { generation.current++; request.current?.abort(); }, []);
    const search = async (value = medicine, page = 1) => {
        if (locked || APP_ENVIRONMENT !== 'test') return;
        const current = ++generation.current;
        request.current?.abort();
        const controller = new AbortController(); request.current = controller;
        const trimmed = value.trim();
        setQuery(trimmed); setSearching(true); setSearchError(''); setResults(null);
        try {
            const response = await listCatalogProducts(trimmed, page, draft.pharmacy?.id, controller.signal);
            if (current === generation.current) setResults(response);
        } catch {
            if (current === generation.current && !controller.signal.aborted) setSearchError('تعذر الوصول إلى الكتالوج يمكنك كتابة طلب يدوي لمراجعته من الصيدلي');
        } finally { if (current === generation.current) setSearching(false); }
    };
    const changeSearch = (value: string) => {
        generation.current++; request.current?.abort(); setSearching(false); setResults(null); setSearchError(''); setMedicine(value);
    };
    const chooseProduct = (product: CatalogProduct) => {
        if (locked) return;
        const selected = selectedCatalogProduct(product);
        draft.addMedicine(selected.name, selected);
        changeSearch('');
    };

    const addMedicine = () => {
        const value = medicine.trim();

        if (!value || locked) {
            return;
        }

        draft.addMedicine(value);
        changeSearch('');
    };

    const handleContinue = () => {
        if (!medicines.length) return;
        if (locked) return;
        router.push('/prescription');
    };

    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={styles.content}
                >
                    <View style={styles.header}>
                        <ThemedText style={styles.eyebrow}>
                            طلب دواء
                        </ThemedText>

                        <ThemedText style={styles.title}>
                            ما الأدوية التي تحتاجها؟
                        </ThemedText>

                        <ThemedText style={styles.subtitle}>
                            {APP_ENVIRONMENT === 'test' ? 'ابحث في الكتالوج أو اكتب طلباً يدوياً يراجعه الصيدلي' : 'اكتب طلباً يدوياً يراجعه الصيدلي'}
                        </ThemedText>
                    </View>

                    {draft.submission && <Pressable accessibilityRole="button"
                        onPress={() => router.push({ pathname: '/order-review', params: draft.pharmacy ? { pharmacyId: draft.pharmacy.id } : {} })}
                        style={styles.inputCard}>
                        <ThemedText style={styles.inputLabel}>هناك محاولة إرسال سابقة غير مؤكدة</ThemedText>
                        <ThemedText>التحقق من الطلب السابق أو إنهاء المحاولة بأمان</ThemedText>
                    </Pressable>}

                    <View style={styles.inputCard}>
                        {APP_ENVIRONMENT === 'test' ? <ThemedText style={styles.resultText}>بيئة اختبار بمنتجات اصطناعية لا تمثل أدوية أو مخزوناً حقيقياً</ThemedText> : <ThemedText style={styles.resultText}>الكتالوج قيد التحقق الرسمي يمكنك كتابة طلب يدوي</ThemedText>}
                        <ThemedText style={styles.inputLabel}>
                            اسم الدواء
                        </ThemedText>

                        <TextInput
                            value={medicine}
                            onChangeText={changeSearch}
                            editable={!locked}
                            maxLength={160}
                            placeholder="اكتب اسم الدواء"
                            placeholderTextColor="#9BBBC1"
                            style={styles.input}
                            textAlign="right"
                            returnKeyType={APP_ENVIRONMENT === 'test' ? 'search' : 'done'}
                            onSubmitEditing={() => APP_ENVIRONMENT === 'test' ? void search() : addMedicine()}
                        />

                        {APP_ENVIRONMENT === 'test' && <Pressable
                            onPress={() => void search()}
                            disabled={locked || searching}
                            style={styles.addButton}
                        ><ThemedText style={styles.addButtonText}>{searching ? 'جارٍ البحث…' : 'بحث في الكتالوج'}</ThemedText></Pressable>}
                        {!!searchError && <ThemedText accessibilityRole="alert" style={styles.resultText}>{searchError}</ThemedText>}
                        {results && <View style={styles.results}>
                            <ThemedText style={styles.resultText}>التوفر إفادة من الصيدلية وليس حجزاً أو ضماناً للصرف يلزم تأكيد الصيدلية وعرض السعر</ThemedText>
                            {!results.items.length && <ThemedText style={styles.resultText}>لم تظهر منتجات معتمدة مطابقة يمكنك المتابعة بطلب يدوي</ThemedText>}
                            {results.items.map(product => <Pressable key={product.id} accessibilityRole="button" disabled={locked} onPress={() => chooseProduct(product)} style={styles.resultCard}>
                                <ThemedText style={styles.inputLabel}>{productLabel(product)}</ThemedText>
                                <ThemedText style={styles.resultText}>{availabilityLabels[product.availability] ?? availabilityLabels.UNKNOWN}</ThemedText>
                                {product.availabilityUpdatedAt && <ThemedText style={styles.resultText}>آخر إفادة {new Date(product.availabilityUpdatedAt).toLocaleString('ar')}</ThemedText>}
                                <ThemedText style={styles.addButtonText}>اختيار المنتج المحدد</ThemedText>
                            </Pressable>)}
                            {results.page > 1 && <Pressable onPress={() => void search(query, results.page - 1)} style={styles.addButton}><ThemedText style={styles.addButtonText}>الصفحة السابقة</ThemedText></Pressable>}
                            {results.page * results.limit < results.total && <Pressable onPress={() => void search(query, results.page + 1)} style={styles.addButton}><ThemedText style={styles.addButtonText}>الصفحة التالية</ThemedText></Pressable>}
                        </View>}
                        <Pressable
                            onPress={addMedicine}
                            disabled={locked}
                            hitSlop={8}
                            android_ripple={{ color: '#BDE8EF' }}
                            style={({ pressed }) => [
                                styles.addButton,
                                pressed && styles.pressed,
                            ]}
                        >
                            <ThemedText style={styles.addButtonText}>
                                + إضافة طلب يدوي
                            </ThemedText>
                        </Pressable>
                    </View>

                    <View style={styles.medicinesSection}>
                        <ThemedText style={styles.sectionTitle}>
                            الأدوية المطلوبة
                        </ThemedText>

                        {medicines.length === 0 ? (
                            <View style={styles.emptyCard}>
                                <View style={styles.emptyIcon}>
                                    <ThemedText style={styles.emptyIconText}>
                                        +
                                    </ThemedText>
                                </View>

                                <ThemedText style={styles.emptyTitle}>
                                    لم تضف أي دواء بعد
                                </ThemedText>

                                <ThemedText style={styles.emptyText}>
                                    أضف الأدوية التي تريد طلبها من الصيدلية
                                </ThemedText>
                            </View>
                        ) : (
                            <View style={styles.list}>
                                {medicines.map((item, index) => (
                                    <View
                                        key={`${item}-${index}`}
                                        style={styles.medicineCard}
                                    >
                                        <View style={styles.medicineIcon}>
                                            <ThemedText
                                                style={styles.medicineIconText}
                                            >
                                                +
                                            </ThemedText>
                                        </View>

                                        <ThemedText style={styles.medicineName}>
                                            {item}
                                            {draft.catalogSelections?.[index] ? '\nمنتج محدد من الكتالوج' : '\nطلب يدوي يخضع للمراجعة'}
                                        </ThemedText>
                                        <Pressable accessibilityRole="button" accessibilityLabel="إزالة العنصر" disabled={locked} onPress={() => draft.removeMedicine(index)}><ThemedText style={styles.addButtonText}>إزالة</ThemedText></Pressable>
                                    </View>
                                ))}
                            </View>
                        )}
                    </View>

                    <Pressable
                        onPress={handleContinue}
                        style={({ pressed }) => [
                            styles.continueButton,
                            pressed && styles.pressed,
                        ]}
                    >
                        <ThemedText style={styles.continueText}>
                            متابعة
                        </ThemedText>

                        <ThemedText style={styles.arrow}>
                            ←
                        </ThemedText>
                    </Pressable>
                </ScrollView>
            </SafeAreaView>
        </ThemedView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: '#F1FBFD',
    },

    safeArea: {
        flex: 1,
    },

    content: {
        paddingHorizontal: 20,
        paddingTop: 14,
        paddingBottom: 34,
    },

    header: {
        alignItems: 'flex-end',
        marginBottom: 24,
    },

    eyebrow: {
        fontSize: 13,
        color: '#78AEB8',
        marginBottom: 7,
        textAlign: 'right',
    },

    title: {
        fontSize: 27,
        lineHeight: 36,
        fontWeight: '800',
        color: '#5F929C',
        textAlign: 'right',
    },

    subtitle: {
        marginTop: 8,
        fontSize: 14,
        lineHeight: 22,
        color: '#83AAB2',
        textAlign: 'right',
    },

    inputCard: {
        padding: 18,
        borderRadius: 24,
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    inputLabel: {
        fontSize: 14,
        fontWeight: '700',
        color: '#6899A3',
        marginBottom: 9,
        textAlign: 'right',
    },

    input: {
        minHeight: 52,
        borderRadius: 16,
        paddingHorizontal: 15,
        backgroundColor: '#F1FBFD',
        borderWidth: 1,
        borderColor: '#CFEFF4',
        color: '#5F929C',
        fontSize: 15,
    },

    addButton: {
        minHeight: 52,
        marginTop: 12,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
        elevation: 1,
    },

    addButtonText: {
        color: '#45B8CC',
        fontSize: 15,
        fontWeight: '800',
    },

    medicinesSection: {
        marginTop: 26,
    },

    sectionTitle: {
        fontSize: 19,
        fontWeight: '800',
        color: '#6899A3',
        marginBottom: 12,
        textAlign: 'right',
    },

    emptyCard: {
        minHeight: 180,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    emptyIcon: {
        width: 52,
        height: 52,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        marginBottom: 12,
    },

    emptyIconText: {
        fontSize: 27,
        color: '#45B8CC',
    },

    emptyTitle: {
        fontSize: 15,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'center',
    },

    emptyText: {
        marginTop: 6,
        fontSize: 13,
        lineHeight: 21,
        color: '#83AAB2',
        textAlign: 'center',
    },

    list: {
        gap: 10,
    },

    medicineCard: {
        minHeight: 66,
        paddingHorizontal: 15,
        borderRadius: 18,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    medicineIcon: {
        width: 40,
        height: 40,
        borderRadius: 13,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        marginLeft: 12,
    },

    medicineIconText: {
        fontSize: 22,
        color: '#45B8CC',
    },

    results: { gap: 8, marginTop: 12 },
    resultCard: { padding: 12, borderRadius: 14, borderWidth: 1, borderColor: '#BDE8EF', backgroundColor: '#F1FBFD' },
    resultText: { textAlign: 'right', color: '#527F8C', fontSize: 13, marginTop: 6, marginBottom: 6 },
    medicineName: {
        flex: 1,
        fontSize: 15,
        fontWeight: '700',
        color: '#6899A3',
        textAlign: 'right',
    },

    continueButton: {
        minHeight: 58,
        marginTop: 28,
        borderRadius: 19,
        paddingHorizontal: 18,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#45B8CC',
        borderWidth: 1,
        borderColor: '#63C7D6',
    },

    continueText: {
        color: '#FFFFFF',
        fontSize: 16,
        fontWeight: '800',
    },

    arrow: {
        color: '#FFFFFF',
        fontSize: 23,
    },

    pressed: {
        opacity: 0.78,
        transform: [{ scale: 0.985 }],
    },
});