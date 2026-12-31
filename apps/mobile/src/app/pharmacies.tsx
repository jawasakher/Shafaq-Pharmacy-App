import { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import {
    Pressable,
    ScrollView,
    StyleSheet,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

import { useOrderDraft, type OrderPharmacy } from '@/lib/order-draft';
import { apiRequest } from '@/services/api-client';

export default function PharmaciesScreen() {
    const [pharmacies, setPharmacies] = useState<OrderPharmacy[]>();
    const [error, setError] = useState(false);
    const [reload, setReload] = useState(0);
    const { setPharmacy } = useOrderDraft();

    useEffect(() => {
        let active = true;
        apiRequest<OrderPharmacy[]>('/pharmacies').then(
            (data) => { if (active) setPharmacies(data); },
            () => { if (active) setError(true); },
        );
        return () => { active = false; };
    }, [reload]);

    const params = useLocalSearchParams<{
        latitude?: string;
        longitude?: string;
    }>();

    const latitude = params.latitude;
    const longitude = params.longitude;

    const hasLocation =
        Boolean(latitude) && Boolean(longitude);

    const handleSelectPharmacy = (pharmacy: OrderPharmacy) => {
        if (pharmacy.operationalStatus !== 'OPEN') {
            return;
        }

        setPharmacy(pharmacy);
        router.push({
            pathname: '/pharmacy-details',
            params: {
                pharmacyId: pharmacy.id,
                latitude: latitude ?? '',
                longitude: longitude ?? '',
            },
        });
    };

    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={styles.content}
                >
                    <View style={styles.header}>
                        <ThemedText style={styles.eyebrow}>
                            الخطوة التالية
                        </ThemedText>

                        <ThemedText style={styles.title}>
                            اختر الصيدلية
                        </ThemedText>

                        <ThemedText style={styles.subtitle}>
                            الصيدليات المتاحة بالقرب من موقعك
                        </ThemedText>
                    </View>

                    <View style={styles.locationCard}>
                        <View style={styles.locationIcon}>
                            <ThemedText style={styles.locationIconText}>
                                ⌖
                            </ThemedText>
                        </View>

                        <View style={styles.locationContent}>
                            <ThemedText style={styles.locationLabel}>
                                موقع التوصيل
                            </ThemedText>

                            <ThemedText style={styles.locationValue}>
                                {hasLocation
                                    ? 'تم تحديد موقعك الحالي'
                                    : 'لم يتم تحديد الموقع'}
                            </ThemedText>
                        </View>
                    </View>

                    <View style={styles.sectionHeader}>
                        <ThemedText style={styles.sectionTitle}>
                            الصيدليات المتاحة
                        </ThemedText>

                        <ThemedText style={styles.count}>
                            {pharmacies?.length ?? 0} صيدليات
                        </ThemedText>
                    </View>

                    <View style={styles.list}>
                        {error ? (
                            <Pressable onPress={() => {
                                setError(false);
                                setReload((attempt) => attempt + 1);
                            }}>
                                <ThemedText>تعذر تحميل الصيدليات. اضغط لإعادة المحاولة.</ThemedText>
                            </Pressable>
                        ) : !pharmacies ? (
                            <ThemedText>جارٍ تحميل الصيدليات…</ThemedText>
                        ) : pharmacies.length === 0 ? (
                            <ThemedText>لا توجد صيدليات متاحة حالياً.</ThemedText>
                        ) : null}
                        {pharmacies?.map((pharmacy) => (
                            <View
                                key={pharmacy.id}
                                style={[
                                    styles.pharmacyCard,
                                    pharmacy.operationalStatus !== 'OPEN' &&
                                    styles.closedCard,
                                ]}
                            >
                                <View style={styles.cardTop}>
                                    <View style={styles.pharmacyIcon}>
                                        <ThemedText style={styles.pharmacyIconText}>
                                            +
                                        </ThemedText>
                                    </View>

                                    <View style={styles.pharmacyInfo}>
                                        <ThemedText style={styles.pharmacyName}>
                                            {pharmacy.name}
                                        </ThemedText>

                                        <View style={styles.ratingRow}>
                                            <ThemedText style={styles.rating}>
                                                —
                                            </ThemedText>

                                            <ThemedText style={styles.star}>
                                                ★
                                            </ThemedText>
                                        </View>
                                    </View>

                                    <View
                                        style={[
                                            styles.statusBadge,
                                            pharmacy.operationalStatus !== 'OPEN' &&
                                            styles.closedBadge,
                                        ]}
                                    >
                                        <View
                                            style={[
                                                styles.statusDot,
                                                pharmacy.operationalStatus !== 'OPEN' &&
                                                styles.closedDot,
                                            ]}
                                        />

                                        <ThemedText
                                            style={[
                                                styles.statusText,
                                                pharmacy.operationalStatus !== 'OPEN' &&
                                                styles.closedText,
                                            ]}
                                        >
                                            {pharmacy.operationalStatus === 'OPEN'
                                                ? 'مفتوحة'
                                                : 'مغلقة'}
                                        </ThemedText>
                                    </View>
                                </View>

                                <View style={styles.divider} />

                                <View style={styles.detailsRow}>
                                    <View style={styles.detailItem}>
                                        <ThemedText style={styles.detailIcon}>
                                            ⌖
                                        </ThemedText>

                                        <ThemedText style={styles.detailText}>
                                            {pharmacy.address}
                                        </ThemedText>
                                    </View>

                                    <View style={styles.detailItem}>
                                        <ThemedText style={styles.detailIcon}>
                                            ◷
                                        </ThemedText>

                                        <ThemedText style={styles.detailText}>
                                            يُحدد بعد المراجعة
                                        </ThemedText>
                                    </View>
                                </View>

                                <Pressable
                                    disabled={pharmacy.operationalStatus !== 'OPEN'}
                                    onPress={() =>
                                        handleSelectPharmacy(pharmacy)
                                    }
                                    style={({ pressed }) => [
                                        styles.selectButton,
                                        pharmacy.operationalStatus !== 'OPEN' &&
                                        styles.disabledButton,
                                        pressed && styles.pressed,
                                    ]}
                                >
                                    <ThemedText
                                        style={[
                                            styles.selectButtonText,
                                            pharmacy.operationalStatus !== 'OPEN' &&
                                            styles.disabledButtonText,
                                        ]}
                                    >
                                        {pharmacy.operationalStatus === 'OPEN'
                                            ? 'اختيار الصيدلية'
                                            : 'غير متاحة حاليًا'}
                                    </ThemedText>

                                    {pharmacy.operationalStatus === 'OPEN' && (
                                        <ThemedText style={styles.arrow}>
                                            ←
                                        </ThemedText>
                                    )}
                                </Pressable>
                            </View>
                        ))}
                    </View>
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
        marginBottom: 22,
    },

    eyebrow: {
        fontSize: 13,
        color: '#78AEB8',
        textAlign: 'right',
        marginBottom: 7,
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

    locationCard: {
        minHeight: 76,
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderRadius: 21,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    locationIcon: {
        width: 46,
        height: 46,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
        marginLeft: 12,
    },

    locationIconText: {
        fontSize: 25,
        color: '#45B8CC',
    },

    locationContent: {
        flex: 1,
        alignItems: 'flex-end',
    },

    locationLabel: {
        fontSize: 12,
        color: '#83AAB2',
        textAlign: 'right',
    },

    locationValue: {
        marginTop: 3,
        fontSize: 14,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    sectionHeader: {
        marginTop: 27,
        marginBottom: 12,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
    },

    sectionTitle: {
        fontSize: 19,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    count: {
        fontSize: 12,
        color: '#83AAB2',
    },

    list: {
        gap: 12,
    },

    pharmacyCard: {
        padding: 16,
        borderRadius: 23,
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    closedCard: {
        opacity: 0.72,
    },

    cardTop: {
        minHeight: 58,
        flexDirection: 'row-reverse',
        alignItems: 'center',
    },

    pharmacyIcon: {
        width: 54,
        height: 54,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
        marginLeft: 12,
    },

    pharmacyIconText: {
        fontSize: 27,
        color: '#45B8CC',
    },

    pharmacyInfo: {
        flex: 1,
        alignItems: 'flex-end',
    },

    pharmacyName: {
        fontSize: 16,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    ratingRow: {
        marginTop: 5,
        flexDirection: 'row',
        alignItems: 'center',
    },

    rating: {
        fontSize: 12,
        fontWeight: '800',
        color: '#6899A3',
    },

    star: {
        marginLeft: 4,
        fontSize: 13,
        color: '#45B8CC',
    },

    statusBadge: {
        paddingHorizontal: 9,
        paddingVertical: 6,
        borderRadius: 11,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    closedBadge: {
        backgroundColor: '#F1FBFD',
        borderColor: '#D7EDEF',
    },

    statusDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        backgroundColor: '#45B8CC',
        marginLeft: 5,
    },

    closedDot: {
        backgroundColor: '#9DBBC0',
    },

    statusText: {
        fontSize: 11,
        fontWeight: '800',
        color: '#45B8CC',
    },

    closedText: {
        color: '#83AAB2',
    },

    divider: {
        height: 1,
        marginVertical: 14,
        backgroundColor: '#E1F4F7',
    },

    detailsRow: {
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
    },

    detailItem: {
        flexDirection: 'row-reverse',
        alignItems: 'center',
    },

    detailIcon: {
        fontSize: 16,
        color: '#45B8CC',
        marginLeft: 5,
    },

    detailText: {
        fontSize: 12,
        color: '#83AAB2',
    },

    selectButton: {
        minHeight: 50,
        marginTop: 15,
        paddingHorizontal: 15,
        borderRadius: 16,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#45B8CC',
        borderWidth: 1,
        borderColor: '#63C7D6',
    },

    disabledButton: {
        backgroundColor: '#E8F5F7',
        borderColor: '#D3ECEF',
    },

    selectButtonText: {
        color: '#FFFFFF',
        fontSize: 14,
        fontWeight: '800',
    },

    disabledButtonText: {
        color: '#83AAB2',
    },

    arrow: {
        color: '#FFFFFF',
        fontSize: 21,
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
