import { useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { uploadPrescriptionForOrder } from '@/services/prescriptions';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

import { useOrderDraft } from '@/lib/order-draft';
import { buildOrderItems } from '@/services/catalog-contract';
import { ApiError, apiRequest } from '@/services/api-client';

export default function OrderReviewScreen() {
    const { pharmacyId } = useLocalSearchParams<{
        pharmacyId?: string;
        latitude?: string;
        longitude?: string;
    }>();
    const { medicines, catalogSelections, pharmacy, prescriptionAsset, submission, reserveSubmission, deliveryAddress: address, setDeliveryAddress: setAddress, isRestoring, restoreFailed, prescriptionExpected, location, resolveSubmission, persistenceError } = useOrderDraft();
    const latitude = location?.latitude; const longitude = location?.longitude;
    const [error, setError] = useState('');
    const [sending, setSending] = useState(false);
    const inFlight = useRef(false);
    const selectedPharmacyId = pharmacyId ?? pharmacy?.id;
    const hasDraft = Boolean(!isRestoring && !restoreFailed && pharmacy && pharmacy.id === selectedPharmacyId && medicines.length && latitude && longitude);

    const handleConfirmOrder = async () => {
        if (inFlight.current || !hasDraft || !address.trim()) return;
        if (prescriptionExpected && !prescriptionAsset) {
            setError('أعيدي تحديد صورة الوصفة الأصلية قبل متابعة الطلب');
            return;
        }
        inFlight.current = true;
        setSending(true);
        setError('');

        try {
            const payload = JSON.stringify({
                pharmacyId: selectedPharmacyId,
                deliveryAddress: address.trim(),
                deliveryLatitude: latitude,
                deliveryLongitude: longitude,
                items: buildOrderItems(medicines, catalogSelections),
                requiresPrescription: Boolean(prescriptionExpected || prescriptionAsset),
            });
            // Keep the key for an identical uncertain submission across retries. The
            // server binds it to both the authenticated customer and exact payload.
            const payloadHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, payload);
            const previous = submission;
            if (previous && previous.payloadHash !== payloadHash) {
                setError('هناك طلب سابق غير مؤكد راجعي طلباتي أولاً ولا تبدئي طلباً جديداً قبل التحقق');
                inFlight.current = false;
                setSending(false);
                return;
            }
            const reservation = await reserveSubmission({ key: Crypto.randomUUID(), payloadHash });
            const key = reservation.key;
            const order = await apiRequest<{ id: string }>('/orders', {
                method: 'POST',
                headers: { 'Idempotency-Key': key },
                body: payload,
            });
            if (!order.id) throw new Error('Missing order ID');
            if (prescriptionAsset) await uploadPrescriptionForOrder(order.id, prescriptionAsset);
            await resolveSubmission(key, true);
            router.replace({ pathname: '/order-confirmation', params: { orderId: order.id } });
        } catch {
            inFlight.current = false;
            setSending(false);
            setError('تعذر إكمال الطلب. أعيدي المحاولة بنفس التفاصيل حتى لا يتكرر الطلب');
        }
    };

    const reconcile = async (abandon = false) => {
        const active = submission;
        if (!active || sending || inFlight.current) return;
        inFlight.current = true;
        setSending(true); setError('');
        try {
            if (abandon) {
                // A server-side tombstone reserves the key if no order exists.
                // This is not a cancellation of an existing order.
                const result = await apiRequest<{outcome:'SUBMITTED'|'ABANDONED';orderId?:string}>('/orders/submission-abandon', {method:'POST',headers:{'Idempotency-Key':active.key}});
                if (result.outcome === 'SUBMITTED' && result.orderId) {
                    await resolveSubmission(active.key, true);
                            router.replace({pathname:'/order-tracking',params:{orderId:result.orderId}});
                } else if (result.outcome === 'ABANDONED') {
                    await resolveSubmission(active.key, false);
                            setError('تم التأكد من عدم إرسال الطلب السابق يمكنك الآن تعديل المسودة وإعادة الإرسال');
                } else throw new Error('استجابة غير متوقعة');
            } else {
                const order = await apiRequest<{id:string}>('/orders/submission-status',{method:'POST',headers:{'Idempotency-Key':active.key}});
                if (!order.id) throw new Error('Missing order ID');
                await resolveSubmission(active.key, true);
                    router.replace({pathname:'/order-tracking',params:{orderId:order.id}});
            }
        } catch (error) {
            setError(!abandon && error instanceof ApiError && error.status === 404
                ? 'لم يظهر طلب محفوظ بعد يمكنك إعادة المحاولة أو إنهاء المحاولة السابقة بأمان قبل تعديل المسودة'
                : 'لم نتمكن من تأكيد الطلب السابق حافظي على نفس المسودة وأعيدي المحاولة');
        } finally { inFlight.current = false; setSending(false); }
    };

    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <ScrollView
                    contentContainerStyle={styles.content}
                    showsVerticalScrollIndicator={false}
                >
                    <View style={styles.header}>
                        <Pressable
                            onPress={() => router.back()}
                            hitSlop={10}
                            style={styles.backButton}
                        >
                            <ThemedText style={styles.backArrow}>
                                →
                            </ThemedText>
                        </Pressable>

                        <View style={styles.headerText}>
                            <ThemedText style={styles.eyebrow}>
                                الخطوة الأخيرة قبل الإرسال
                            </ThemedText>

                            <ThemedText style={styles.title}>
                                مراجعة طلبك
                            </ThemedText>

                            <ThemedText style={styles.subtitle}>
                                تأكد من تفاصيل طلبك قبل إرساله إلى الصيدلية
                            </ThemedText>
                        </View>
                    </View>

                    <View style={styles.section}>
                        <ThemedText style={styles.sectionTitle}>
                            الصيدلية المختارة
                        </ThemedText>

                        <View style={styles.pharmacyCard}>
                            <View style={styles.pharmacyIcon}>
                                <ThemedText style={styles.iconText}>
                                    +
                                </ThemedText>
                            </View>

                            <View style={styles.pharmacyInfo}>
                                <ThemedText style={styles.pharmacyName}>
                                    {pharmacy?.name ?? "لم تُحدد الصيدلية"}
                                </ThemedText>

                                <ThemedText style={styles.pharmacyMeta}>
                                    {pharmacy?.address}
                                </ThemedText>

                                <ThemedText style={styles.pharmacyTime}>
                                    يُحدد وقت التوصيل بعد مراجعة الطلب
                                </ThemedText>
                            </View>
                        </View>
                    </View>

                    <View style={styles.section}>
                        <ThemedText style={styles.sectionTitle}>
                            الأدوية المطلوبة
                        </ThemedText>

                        <View style={styles.card}>
                            {medicines.map((name, index) => (
                                <View key={index} style={styles.medicineRow}>
                                    <View style={styles.quantity}>
                                        <ThemedText style={styles.quantityText}>× 1</ThemedText>
                                    </View>
                                    <ThemedText style={styles.medicineName}>{name}</ThemedText>
                                </View>
                            ))}
                        </View>
                    </View>

                    <View style={styles.section}>
                        <ThemedText style={styles.sectionTitle}>
                            موقع التوصيل
                        </ThemedText>

                        <View style={styles.locationCard}>
                            <View style={styles.locationIcon}>
                                <ThemedText style={styles.locationIconText}>
                                    ⌖
                                </ThemedText>
                            </View>

                            <View style={styles.locationInfo}>
                                <ThemedText style={styles.locationTitle}>
                                    موقعك الحالي
                                </ThemedText>

                                <ThemedText style={styles.locationText}>
                                    سيتم استخدام موقعك المحدد لإتمام التوصيل
                                </ThemedText>
                            </View>
                        </View>
                    </View>

                    <TextInput
                        accessibilityLabel="عنوان التوصيل"
                        placeholder="عنوان التوصيل بالتفصيل"
                        value={address}
                        onChangeText={setAddress}
                        editable={!sending}
                        style={styles.addressInput}
                    />
                    {!hasDraft && <ThemedText>ارجع إلى خطوات الطلب لإكمال البيانات</ThemedText>}
                    {restoreFailed && <ThemedText>تعذر استعادة المسودة بأمان راجعي قائمة الطلبات قبل المتابعة</ThemedText>}
                    {persistenceError && <ThemedText>تعذر حفظ المسودة بشكل آمن لن يتم الإرسال قبل حفظها</ThemedText>}
                    {submission && <>
                        <Pressable onPress={() => void reconcile()} disabled={sending}><ThemedText>التحقق من إرسال الطلب السابق</ThemedText></Pressable>
                        <Pressable onPress={() => void reconcile(true)} disabled={sending}><ThemedText>إنهاء المحاولة السابقة بأمان إذا لم ترسل</ThemedText></Pressable>
                    </>}
                    {prescriptionExpected && !prescriptionAsset && <Pressable onPress={() => router.push('/prescription')}><ThemedText>إعادة اختيار صورة الوصفة</ThemedText></Pressable>}
                    {!!error && <ThemedText accessibilityRole="alert">{error}</ThemedText>}

                    <View style={styles.notice}>
                        <ThemedText style={styles.noticeTitle}>
                            ملاحظة مهمة
                        </ThemedText>

                        <ThemedText style={styles.noticeText}>
                            سيتم أولا إرسال طلبك إلى الصيدلية
                            للتحقق من توفرالأدوية وتحديد السعر قبل إتمام الدفع
                        </ThemedText>
                    </View>

                    <Pressable
                        onPress={handleConfirmOrder}
                        disabled={sending || !hasDraft || !address.trim()}
                        style={({ pressed }) => [
                            styles.button,
                            (pressed || sending || !hasDraft || !address.trim()) && styles.pressed,
                        ]}
                    >
                        <ThemedText style={styles.buttonText}>
                            {sending ? 'جارٍ إرسال الطلب…' : 'تأكيد وإرسال الطلب'}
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
    addressInput: {
        backgroundColor: '#FFFFFF',
        color: '#152C42',
        borderRadius: 12,
        padding: 14,
        textAlign: 'right',
    },
    container: {
        flex: 1,
        backgroundColor: '#F1FBFD',
    },

    safeArea: {
        flex: 1,
    },

    content: {
        paddingHorizontal: 20,
        paddingBottom: 35,
    },

    header: {
        minHeight: 100,
        flexDirection: 'row-reverse',
        alignItems: 'flex-start',
    },

    headerText: {
        flex: 1,
        alignItems: 'flex-end',
        marginRight: 14,
    },

    backButton: {
        width: 42,
        height: 42,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    backArrow: {
        fontSize: 24,
        color: '#45B8CC',
    },

    eyebrow: {
        fontSize: 13,
        color: '#78AEB8',
        marginBottom: 7,
        textAlign: 'right',
    },

    title: {
        fontSize: 27,
        lineHeight: 35,
        fontWeight: '800',
        color: '#5F929C',
        textAlign: 'right',
    },

    subtitle: {
        marginTop: 7,
        fontSize: 13,
        lineHeight: 21,
        color: '#83AAB2',
        textAlign: 'right',
    },

    section: {
        marginTop: 22,
    },

    sectionTitle: {
        fontSize: 17,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
        marginBottom: 10,
    },

    pharmacyCard: {
        padding: 16,
        borderRadius: 22,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    pharmacyIcon: {
        width: 58,
        height: 58,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
    },

    iconText: {
        fontSize: 30,
        fontWeight: '700',
        color: '#45B8CC',
    },

    pharmacyInfo: {
        flex: 1,
        marginRight: 13,
        alignItems: 'flex-end',
    },

    pharmacyName: {
        fontSize: 17,
        fontWeight: '800',
        color: '#5F929C',
        textAlign: 'right',
    },

    pharmacyMeta: {
        marginTop: 5,
        fontSize: 12,
        color: '#58A6B3',
        textAlign: 'right',
    },

    pharmacyTime: {
        marginTop: 4,
        fontSize: 12,
        color: '#83AAB2',
        textAlign: 'right',
    },

    card: {
        padding: 17,
        borderRadius: 21,
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    medicineRow: {
        minHeight: 40,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
    },

    medicineName: {
        fontSize: 15,
        fontWeight: '700',
        color: '#6899A3',
        textAlign: 'right',
    },

    quantity: {
        minWidth: 48,
        paddingVertical: 7,
        paddingHorizontal: 9,
        borderRadius: 12,
        alignItems: 'center',
        backgroundColor: '#D7F3F7',
    },

    quantityText: {
        fontSize: 12,
        fontWeight: '800',
        color: '#45A6B5',
    },

    divider: {
        height: 1,
        marginVertical: 10,
        backgroundColor: '#E2F4F7',
    },

    statusCard: {
        padding: 16,
        borderRadius: 21,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    checkCircle: {
        width: 45,
        height: 45,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
    },

    check: {
        fontSize: 22,
        fontWeight: '800',
        color: '#45A6B5',
    },

    statusInfo: {
        flex: 1,
        marginRight: 12,
        alignItems: 'flex-end',
    },

    statusTitle: {
        fontSize: 14,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    statusText: {
        marginTop: 4,
        fontSize: 12,
        lineHeight: 19,
        color: '#83AAB2',
        textAlign: 'right',
    },

    locationCard: {
        padding: 16,
        borderRadius: 21,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    locationIcon: {
        width: 45,
        height: 45,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
    },

    locationIconText: {
        fontSize: 25,
        color: '#45B8CC',
    },

    locationInfo: {
        flex: 1,
        marginRight: 12,
        alignItems: 'flex-end',
    },

    locationTitle: {
        fontSize: 14,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    locationText: {
        marginTop: 4,
        fontSize: 12,
        lineHeight: 19,
        color: '#83AAB2',
        textAlign: 'right',
    },

    notice: {
        marginTop: 22,
        padding: 16,
        borderRadius: 19,
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    noticeTitle: {
        fontSize: 14,
        fontWeight: '800',
        color: '#58A6B3',
        textAlign: 'right',
    },

    noticeText: {
        marginTop: 6,
        fontSize: 12,
        lineHeight: 20,
        color: '#719EA7',
        textAlign: 'right',
    },

    button: {
        minHeight: 58,
        marginTop: 26,
        paddingHorizontal: 18,
        borderRadius: 19,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#45B8CC',
        borderWidth: 1,
        borderColor: '#63C7D6',
    },

    buttonText: {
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
        transform: [
            {
                scale: 0.985,
            },
        ],
    },
});