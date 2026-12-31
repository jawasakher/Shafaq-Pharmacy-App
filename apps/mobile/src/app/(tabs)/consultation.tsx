import { router, useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { listCustomerConsultations, consultationStatusLabels, type ConsultationSummary } from '@/services/consultations'
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { ThemedText } from '@/components/themed-text'
import { ThemedView } from '@/components/themed-view'

export default function ConsultationScreen() {
    const [consultations, setConsultations] = useState<ConsultationSummary[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState(false)
    const [refreshVersion, setRefreshVersion] = useState(0)
    useFocusEffect(useCallback(() => {
        const controller = new AbortController()
        setConsultations([])
        setLoading(true)
        setError(false)
        listCustomerConsultations(controller.signal).then(result => {
            if (!controller.signal.aborted) setConsultations(result)
        }).catch(() => {
            if (!controller.signal.aborted) setError(true)
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false)
        })
        return () => { controller.abort(); setConsultations([]) }
    }, [refreshVersion]))
    const hasActive = consultations.some(item => ['REQUESTED', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER'].includes(item.status))
    const handleStartConsultation = () => {
        router.push('/consultation-form')
    }

    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <ScrollView
                    contentContainerStyle={styles.content}
                    showsVerticalScrollIndicator={false}
                    refreshControl={<RefreshControl refreshing={loading} onRefresh={() => setRefreshVersion(v => v + 1)} />}
                >

                    <View style={styles.header}>
                        <ThemedText style={styles.eyebrow}>
                            استشارة صيدلانية
                        </ThemedText>

                        <ThemedText style={styles.title}>
                            اسأل صيدليًا
                        </ThemedText>

                        <ThemedText style={styles.subtitle}>
                            تحدث مع صيدلي لمساعدتك في فهم الأعراض والأدوية بطريقة آمنة
                        </ThemedText>
                    </View>

                    <View style={styles.heroCard}>

                        <View style={styles.iconContainer}>
                            <ThemedText style={styles.icon}>
                                ?
                            </ThemedText>
                        </View>

                        <ThemedText style={styles.heroTitle}>
                            تحتاج إلى استشارة؟
                        </ThemedText>

                        <ThemedText style={styles.heroText}>
                            أخبرنا عن حالتك وسيتم توجيهك إلى صيدلي مناسب لبدء الاستشارة
                        </ThemedText>

                        <Pressable
                            onPress={handleStartConsultation}
                            disabled={loading || error || hasActive}
                            hitSlop={8}
                            style={({ pressed }) => [
                                styles.primaryButton,
                                pressed && styles.pressed,
                                (loading || error || hasActive) && { opacity: 0.55 },
                            ]}
                        >
                            <ThemedText style={styles.primaryButtonText}>
                                {hasActive ? 'لديك استشارة نشطة' : 'بدء استشارة جديدة'}
                            </ThemedText>

                            <ThemedText style={styles.arrow}>
                                ←
                            </ThemedText>
                        </Pressable>

                    </View>

                    <View style={styles.sectionHeader}>
                        <ThemedText style={styles.sectionTitle}>
                            استشاراتي
                        </ThemedText>
                    </View>

                    {loading ? <ThemedText style={styles.emptyText}>جارٍ تحميل استشاراتك</ThemedText> : error ? (
                        <Pressable style={styles.emptyCard} onPress={() => setRefreshVersion(v => v + 1)}>
                            <ThemedText style={styles.emptyTitle}>تعذر تحميل الاستشارات</ThemedText>
                            <ThemedText style={styles.emptyText}>اضغط لإعادة المحاولة</ThemedText>
                        </Pressable>
                    ) : consultations.length ? consultations.map(item => (
                        <Pressable key={item.id} style={[styles.emptyCard, { marginBottom: 10, alignItems: 'flex-end' }]} onPress={() => router.push({ pathname: '/consultation-chat', params: { id: item.id } })}>
                            <ThemedText style={styles.emptyTitle}>{consultationStatusLabels[item.status]}</ThemedText>
                            <ThemedText style={styles.emptyText}>{item.pharmacist?.name || 'استشارة صيدلانية'} · {new Date(item.createdAt).toLocaleDateString('ar')}</ThemedText>
                        </Pressable>
                    )) : (
                        <View style={styles.emptyCard}>
                            <ThemedText style={styles.emptyTitle}>لا توجد استشارات سابقة</ThemedText>
                            <ThemedText style={styles.emptyText}>ستظهر استشاراتك السابقة هنا</ThemedText>
                        </View>
                    )}

                    <View style={styles.noteCard}>
                        <ThemedText style={styles.noteTitle}>
                            خصوصية الاستشارة
                        </ThemedText>

                        <ThemedText style={styles.noteText}>
                            محادثتك مع الصيدلي خاصة ولا يمكن للإدارة الاطلاع على محتواها
                        </ThemedText>
                    </View>

                </ScrollView>
            </SafeAreaView>
        </ThemedView>
    )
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
        paddingTop: 28,
        paddingBottom: 30,
    },

    header: {
        alignItems: 'flex-end',
    },

    eyebrow: {
        fontSize: 13,
        color: '#78AEB8',
        textAlign: 'right',
        marginBottom: 8,
    },

    title: {
        fontSize: 28,
        lineHeight: 37,
        fontWeight: '800',
        color: '#5F929C',
        textAlign: 'right',
    },

    subtitle: {
        marginTop: 9,
        fontSize: 14,
        lineHeight: 23,
        color: '#83AAB2',
        textAlign: 'right',
    },

    heroCard: {
        marginTop: 28,
        padding: 24,
        borderRadius: 28,
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    iconContainer: {
        width: 70,
        height: 70,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
    },

    icon: {
        fontSize: 38,
        fontWeight: '800',
        color: '#45B8CC',
    },

    heroTitle: {
        marginTop: 18,
        fontSize: 20,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'center',
    },

    heroText: {
        marginTop: 9,
        fontSize: 13,
        lineHeight: 22,
        color: '#83AAB2',
        textAlign: 'center',
    },

    primaryButton: {
        width: '100%',
        minHeight: 56,
        marginTop: 22,
        borderRadius: 18,
        paddingHorizontal: 17,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#45B8CC',
        borderWidth: 1,
        borderColor: '#63C7D6',
    },

    primaryButtonText: {
        color: '#FFFFFF',
        fontSize: 15,
        fontWeight: '800',
    },

    arrow: {
        color: '#FFFFFF',
        fontSize: 22,
    },

    sectionHeader: {
        marginTop: 30,
        marginBottom: 12,
        alignItems: 'flex-end',
    },

    sectionTitle: {
        fontSize: 17,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    emptyCard: {
        padding: 28,
        borderRadius: 24,
        alignItems: 'center',
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    emptyIcon: {
        width: 58,
        height: 58,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
    },

    emptyIconText: {
        fontSize: 28,
        fontWeight: '800',
        color: '#45B8CC',
    },

    emptyTitle: {
        marginTop: 14,
        fontSize: 16,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'center',
    },

    emptyText: {
        marginTop: 6,
        fontSize: 13,
        color: '#83AAB2',
        textAlign: 'center',
    },

    noteCard: {
        marginTop: 18,
        padding: 18,
        borderRadius: 20,
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    noteTitle: {
        fontSize: 14,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    noteText: {
        marginTop: 7,
        fontSize: 12,
        lineHeight: 20,
        color: '#83AAB2',
        textAlign: 'right',
    },

    pressed: {
        opacity: 0.78,
        transform: [
            {
                scale: 0.985,
            },
        ],
    },
})